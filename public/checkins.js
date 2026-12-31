// Shows reminders and check-ins when they're due: a big card on the home screen, and a computer
// notification if the person turned those on. Follow-ups open a conversation ("How did it go?").
import { recordTurn } from './conversation.js';

const shownKey = 'bob-checkins-notified';

export function checkIns({ api, $, onReply, onChange }) {
  const box = $('checkins');
  let timer = null;

  function notified() {
    try { return new Set(JSON.parse(sessionStorage.getItem(shownKey)) ?? []); } catch { return new Set(); }
  }

  function notify(row) {
    const seen = notified();
    if (seen.has(row.id)) return;
    seen.add(row.id);
    sessionStorage.setItem(shownKey, JSON.stringify([...seen].slice(-100)));
    if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
    const note = new Notification(row.kind === 'reminder' ? '⏰ Reminder from Bob' : '💬 Bob', { body: row.text, tag: 'bob-' + row.id });
    note.onclick = () => { window.focus(); note.close(); };
  }

  function button(label, className, run) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = className;
    node.textContent = label;
    node.addEventListener('click', run);
    return node;
  }

  async function act(path, data) {
    try { await api(path, data); } catch { /* the next check catches up */ }
    await check();
    onChange?.();
  }

  function card(row) {
    const item = document.createElement('div');
    item.className = 'checkin-card ' + row.kind;
    const text = document.createElement('p');
    text.textContent = (row.kind === 'reminder' ? '⏰ ' : '💬 ') + row.text;
    const actions = document.createElement('div');
    actions.className = 'checkin-actions';
    if (row.kind === 'reminder') {
      actions.append(
        button('Done', 'primary big-button', () => act('checkins/done', { id: row.id })),
        button('In 1 hour', 'quiet big-button', () => act('checkins/snooze', { id: row.id, minutes: 60 })),
        button('Tomorrow', 'quiet big-button', () => act('checkins/snooze', { id: row.id, minutes: 24 * 60 })));
    } else {
      actions.append(
        button('Tell Bob', 'primary big-button', async () => {
          recordTurn('assistant', row.text);
          await act('checkins/done', { id: row.id });
          onReply?.(row.text);
        }),
        button('Not now', 'quiet big-button', () => act('checkins/done', { id: row.id })));
    }
    item.append(text, actions);
    return item;
  }

  async function check() {
    let data;
    try { data = await api('checkins'); } catch { return; }
    box.replaceChildren(...data.due.map(card));
    box.hidden = !data.due.length;
    data.due.forEach(notify);
    return data;
  }

  function start() {
    check();
    clearInterval(timer);
    timer = setInterval(() => check(), 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    window.addEventListener('bob:checkins', () => check());
  }

  // A friendly one-time offer to show reminders even when Bob's tab is in the background.
  async function askForNotifications() {
    if (!('Notification' in window)) return 'unsupported';
    if (Notification.permission !== 'default') return Notification.permission;
    return Notification.requestPermission();
  }

  return { start, check, askForNotifications };
}


// Account-internal proactive alerts are independent of the device's push
// permission. The server creates them; the browser never scans mail itself.
export function proactiveNotices({ api, $, openView, openEmail }) {
  const box = $('proactive-notices');
  let signature = '';
  let checking = false;
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (label, run, className = 'quiet') => {
    const node = element('button', label, className);
    node.type = 'button';
    node.addEventListener('click', async () => {
      node.disabled = true;
      try { await run(); }
      catch { node.textContent = 'Try again'; }
      finally { node.disabled = false; }
    });
    return node;
  };
  const choose = async on => {
    await api('proactive/settings', { on, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    await check();
    window.dispatchEvent(new Event('bob:proactive'));
  };
  function offer() {
    const node = element('div', '', 'checkin-card');
    const actions = element('div', '', 'checkin-actions');
    actions.append(button('Yes, keep me posted', () => choose(true), 'primary'),
      button('Not now', () => choose(false)));
    node.append(element('p', 'Want me to keep an eye on your connected email and calendar?'),
      element('p', 'I’ll sort new email and only flag what matters, give you a morning roundup, and remind you before events. Updates stay in this chat. I won’t send or change anything.', 'notice-body'), actions);
    return node;
  }
  function notice(row) {
    const node = element('div', '', 'checkin-card');
    const actions = element('div', '', 'checkin-actions');
    const destination = new URL(row.url, location.origin);
    const hash = destination.hash.slice(1);
    const [view, query] = hash.split('?');
    const email = view === 'sorted' && new URLSearchParams(query).get('email');
    if (destination.origin === location.origin && destination.pathname === '/' && ['sorted','calendar','connections'].includes(view)) {
      actions.append(button(view === 'sorted' ? 'View email' : view === 'calendar' ? 'See calendar' : row.id?.startsWith('messages:') ? 'Messages connection' : 'Reconnect', async () => {
        if (email) await openEmail(email);
        else openView(view);
      }, 'primary'));
    }
    actions.append(button('Dismiss', async () => { await api('proactive/dismiss', { id: row.id }); await check(); }));
    const when = new Date(row.created).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    node.append(element('p', when, 'notice-time'), element('p', row.title), element('p', row.body, 'notice-body'), actions);
    return node;
  }
  async function check() {
    if (checking) return;
    checking = true;
    try {
      const data = await api('proactive');
      const showOffer = data.preference === 'unset' && (data.available?.email || data.available?.calendar);
      const rows = [...(data.preference === 'on' ? data.notices ?? [] : []), ...(data.textNotices ?? [])].sort((a,b) => a.created-b.created).slice(-10);
      const next = JSON.stringify([showOffer, rows]);
      if (next === signature) return;
      signature = next;
      box.replaceChildren(...(showOffer ? [offer()] : []), ...rows.map(notice));
      box.hidden = !showOffer && !rows.length;
    } catch { /* the existing server will be checked again when Bob is open */ }
    finally { checking = false; }
  }
  function start() {
    check();
    setInterval(() => { if (!document.hidden) check(); }, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    window.addEventListener('focus', check);
    window.addEventListener('bob:proactive', check);
  }
  return { start, check };
}
