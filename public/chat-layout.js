// The home screen as one chat window: the conversation scrolls, the message box stays at the bottom,
// and a Recent panel on the right (a drawer on phones) keeps files, reminders, tasks, and notes close.

import { recentItems } from './recent.js';
import { libraryRows } from './work-library.js';

const icons = { document: '📄', spreadsheet: '📊', photo: '🖼️', presentation: '📽️', email: '✉️', file: '📁' };

// Keeps the app exactly the size of what is visible, so the on-screen keyboard on an iPhone pushes the
// message box up instead of covering it.
export function fitToScreen(root = document.documentElement) {
  const view = window.visualViewport;
  const fit = () => {
    const height = view ? view.height : window.innerHeight;
    root.style.setProperty('--app-height', Math.round(height) + 'px');
    root.style.setProperty('--app-top', Math.round(view ? view.offsetTop : 0) + 'px');
    document.body.classList.toggle('keyboard-open', !!view && window.innerHeight - view.height > 120);
  };
  fit();
  view?.addEventListener('resize', fit);
  view?.addEventListener('scroll', fit);
  window.addEventListener('resize', fit);
  window.addEventListener('orientationchange', fit);
}

// Follows the conversation as Bob answers, unless the person has scrolled up to read something earlier.
export function followConversation($, scroller) {
  const home = $('home');
  let following = true;
  let frame = 0;
  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
  let lastTop = scroller.scrollTop;
  let touchY = null;
  let positionedLongAnswer = false;
  let main = false;
  const hasChat = () => ['transcript', 'request-turn', 'answer', 'proposal-panel', 'checkins', 'proactive-notices'].some(id => !$(id).hidden);
  const conversing = () => !main && hasChat();

  // The conversation is home. Only a transient work screen needs a way back.
  function arrows() {
    const onHome = document.body.dataset.screen === 'home';
    $('go-back').hidden = onHome;
    $('go-back-label').textContent = 'Back';
    $('go-home').hidden = onHome;
    $('go-chat').hidden = true;
    document.body.classList.toggle('can-go-back', !$('go-back').hidden);
  }

  // Remember Bob's own scroll writes immediately; scroll events can arrive on a later
  // frame. Never ignore a manual scroll merely because a mutation queued a follow frame.
  function moveTo(top) {
    scroller.scrollTop = top;
    lastTop = scroller.scrollTop;
  }
  function readPosition() {
    if (main || document.body.dataset.screen !== 'home') return;
    const top = scroller.scrollTop;
    if (top < lastTop - .5 && !atBottom()) following = false;
    else if (top > lastTop + .5 && atBottom()) following = true;
    lastTop = top;
  }

  function settle() {
    frame = 0;
    arrows();
    home.classList.toggle('conversing', conversing());
    home.classList.toggle('at-main', main);
    if (main) { moveTo(0); return; }
    readPosition();
    if (!following || document.body.dataset.screen !== 'home') return;
    const turn = $('request-turn');
    const answer = $('answer');
    // A long answer is read from its top, with the question just above it, like a chat app does.
    if (!positionedLongAnswer && !turn.hidden && !answer.hidden && turn.offsetHeight + answer.offsetHeight + 24 > scroller.clientHeight) {
      positionedLongAnswer = true;
      moveTo(turn.offsetTop - scroller.offsetTop - 12);
      following = false;
    } else moveTo(scroller.scrollHeight);
  }
  const soon = () => { if (!frame) frame = requestAnimationFrame(settle); };

  new MutationObserver(soon).observe(home, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'open'] });
  // Scrolling up by hand stops the following; coming back to the bottom starts it again.
  scroller.addEventListener('scroll', readPosition, { passive: true });
  // Mobile momentum scroll events may lag the gesture. Stop following as soon as a
  // finger or wheel moves toward earlier messages, including very small scrolls.
  const pause = () => { if (conversing() && document.body.dataset.screen === 'home') following = false; };
  scroller.addEventListener('wheel', event => { if (event.deltaY < 0) pause(); }, { passive: true });
  scroller.addEventListener('touchstart', event => { touchY = event.touches.length === 1 ? event.touches[0].clientY : null; }, { passive: true });
  scroller.addEventListener('touchmove', event => {
    const y = event.touches.length === 1 ? event.touches[0].clientY : null;
    if (touchY !== null && y !== null && y > touchY + 1) pause();
    touchY = y;
  }, { passive: true });
  const endTouch = () => { touchY = null; };
  scroller.addEventListener('touchend', endTouch, { passive: true });
  scroller.addEventListener('touchcancel', endTouch, { passive: true });
  new ResizeObserver(soon).observe(scroller);
  soon();
  return {
    // Called when the person sends something: jump to the bottom and follow Bob's answer.
    sent() { main = false; positionedLongAnswer = false; lastTop = scroller.scrollTop; following = true; soon(); },
    // The main screen, with the chat put aside but not cleared; false brings the chat back.
    showMain(show) { main = show; lastTop = scroller.scrollTop; following = !show; settle(); },
    arrows,
  };
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function shortWhen(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(today).setHours(0, 0, 0, 0)) / 86400000);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return 'Today ' + time;
  if (days === 1) return 'Tomorrow ' + time;
  if (days === -1) return 'Yesterday';
  if (days > 1 && days < 7) return date.toLocaleDateString(undefined, { weekday: 'long' }) + ' ' + time;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// The Recent panel. `ask` puts a request in the chat, `mention` adds words to the message box,
// `openRecent` reopens a file or email, and `openView` opens one of Bob's other screens.
export function sidePanel({ $, api, ask, mention, openRecent, openView, quickAsks, drafts }) {
  const side = $('side');
  const toggle = $('side-toggle');
  const backdrop = $('side-backdrop');
  const wide = window.matchMedia('(min-width: 64rem)');
  const preference = 'bob-side-panel';

  let reminders = [];
  const isOpen = () => document.body.classList.contains('side-open');
  function setOpen(open, { remember = true } = {}) {
    document.body.classList.toggle('side-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    backdrop.hidden = !open || wide.matches;
    if (remember && wide.matches) localStorage.setItem(preference, open ? 'shown' : 'hidden');
    if (open) render();
    if (open && !wide.matches) $('side-close').focus();
  }
  // Conversation is the default workspace on every device. Desktop users can
  // opt into the companion panel, and their preference persists.
  const applyWidth = () => setOpen(false, { remember: false });
  applyWidth();
  wide.addEventListener('change', applyWidth);
  toggle.addEventListener('click', () => setOpen(!isOpen()));
  $('side-close').addEventListener('click', () => { setOpen(false); toggle.focus(); });
  backdrop.addEventListener('click', () => setOpen(false));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && isOpen() && !wide.matches) { setOpen(false); toggle.focus(); }
  });
  // On a phone, picking something closes the drawer so the answer is in view.
  const done = () => { if (!wide.matches) setOpen(false, { remember: false }); };

  function row({ icon, title, detail, open, openLabel, mentionText }) {
    const item = element('li', '', 'side-item');
    const main = element('button', '', 'side-row');
    main.type = 'button';
    main.append(element('span', icon, 'side-icon'));
    const words = element('span', '', 'side-words');
    words.append(element('span', title, 'side-title'));
    if (detail) words.append(element('span', detail, 'side-detail'));
    main.append(words);
    main.setAttribute('aria-label', (openLabel ?? 'Open') + ': ' + title);
    main.addEventListener('click', () => { done(); open(); });
    item.append(main);
    if (mentionText) {
      const add = element('button', 'Ask', 'side-mention');
      add.type = 'button';
      add.setAttribute('aria-label', 'Ask Bob about ' + title);
      add.title = 'Ask Bob about this';
      add.addEventListener('click', () => { done(); mention(mentionText); });
      item.append(add);
    }
    return item;
  }

  function list(id, rows, empty, more) {
    const nodes = rows.length ? rows.map(row) : [element('li', empty, 'side-empty')];
    if (more) {
      const link = element('li', '', 'side-more');
      const button = element('button', more.label, 'side-link');
      button.type = 'button';
      button.addEventListener('click', () => { done(); openView(more.view); });
      link.append(button);
      nodes.push(link);
    }
    $(id).replaceChildren(...nodes);
  }

  async function loadReminders() {
    try {
      const data = await api('checkins');
      reminders = [...(data.due ?? []), ...(data.upcoming ?? [])].filter(row => !row.paused).slice(0, 4);
    } catch { reminders = []; }
    render();
  }

  function render() {
    $('side-asks').replaceChildren(...quickAsks.map(([label, run]) => {
      const button = element('button', label, 'side-ask');
      button.type = 'button';
      button.addEventListener('click', () => { done(); run(); });
      return button;
    }));

    list('side-files', recentItems().slice(0, 6).map(item => ({
      icon: icons[item.kind] ?? icons.file,
      title: item.title,
      detail: item.source === 'email' ? (item.detail ? 'Email from ' + item.detail.replace(/\s*<[^>]+>\s*$/, '') : 'Email') :
        item.source === 'drive' ? 'Google Drive' : item.detail ? 'In ' + item.detail : 'On your computer',
      openLabel: item.source === 'email' ? 'Open email' : 'Find file',
      open: () => openRecent(item),
      mentionText: item.source === 'email' ? 'the email “' + item.title + '”' : '“' + item.title + '”',
    })), 'Files and emails you find with Bob show up here.');

    list('side-reminders', reminders.map(item => ({
      icon: item.kind === 'reminder' ? '⏰' : '💬',
      title: item.text,
      detail: shortWhen(item.due),
      openLabel: 'See reminders',
      open: () => openView('memory'),
    })), 'No reminders yet. Try “Remind me to call Jo at 5.”', { label: 'All reminders', view: 'memory' });

    let tasks = [];
    try {
      const work = JSON.parse(localStorage.getItem('bob-work-v1')) ?? {};
      tasks = (work.tasks ?? []).filter(task => task?.state !== 'Done')
        .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999')).slice(0, 4);
    } catch { tasks = []; }
    list('side-tasks', tasks.map(task => ({
      icon: task.state === 'Waiting' ? '⏳' : '☐',
      title: task.title,
      detail: [task.due && 'Due ' + task.due, task.state === 'Waiting' && 'Waiting'].filter(Boolean).join(' · '),
      openLabel: 'See tasks',
      open: () => openView('today'),
      mentionText: 'my task “' + task.title + '”',
    })), 'Nothing to do yet.', { label: 'See today', view: 'today' });

    const notes = libraryRows('notes').slice(-3).reverse().map(note => ({
      icon: '🗒️', title: note.title, detail: 'Note', openLabel: 'Open notes', open: () => openView('notes'),
      mentionText: 'my note “' + note.title + '”',
    }));
    const saved = (drafts() ?? []).slice(-3).reverse().map(task => ({
      icon: '✉️', title: task.preview?.subject || task.title, detail: 'Email draft (not sent)', openLabel: 'Open saved work',
      open: () => openView('saved'), mentionText: 'my draft “' + (task.preview?.subject || task.title) + '”',
    }));
    list('side-notes', [...saved, ...notes].slice(0, 5), 'Notes and email drafts show up here.', { label: 'All notes', view: 'notes' });
  }

  window.addEventListener('bob:recent', render);
  window.addEventListener('bob:checkins', () => setTimeout(loadReminders, 300));
  window.addEventListener('storage', render);
  window.addEventListener('focus', loadReminders);
  loadReminders();
  return { render, close: () => setOpen(false, { remember: false }), ask };
}
