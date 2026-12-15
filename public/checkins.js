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
