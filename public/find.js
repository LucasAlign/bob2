// "Find my stuff": one search across the PC, Gmail, and Google Drive, shown as a few big, plain cards.
// Opening an email shows it with big buttons. Changes to email can be undone, and nothing is sent
// without the person pressing Send and confirming.

import { kindOf, parseFind, rankResults, widen } from './find-query.js';

const icons = { document: '📄', spreadsheet: '📊', photo: '🖼️', presentation: '📽️', email: '✉️', file: '📁' };
const kindNames = { document: 'Document', spreadsheet: 'Spreadsheet', photo: 'Photo', presentation: 'Slides', email: 'Email', file: 'File' };

export function when(date, now = new Date()) {
  if (!date) return '';
  const then = new Date(date);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 86400000);
  const full = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(then);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return 'on ' + full;
  if (days < 14) return 'last week, ' + full;
  if (days < 60) return Math.round(days / 7) + ' weeks ago, ' + full;
  return full + (then.getFullYear() !== new Date(now).getFullYear() ? ', ' + then.getFullYear() : '');
}

const sender = from => String(from ?? '').replace(/\s*<[^>]+>\s*$/, '').replace(/^"|"$/g, '') || from;

export function createFinder({ api, answer, status, content, make, button, say, email, demoMode, waitForWindows, openView, setFollowUp, showError }) {
  let search = 0;

  function big(label, handler, primary = false) {
    const node = button(label, handler);
    node.classList.add('big-button');
    if (primary) node.classList.add('primary');
    return node;
  }

  async function openFile(item) {
    status.textContent = 'Opening ' + item.title + '…';
    if (item.demo) {
      status.textContent = 'In demo mode Bob doesn’t open files. With your PC connected, “' + item.title + '” would open now.';
      return;
    }
    try {
      const job = await api('open-file', { id: item.job, fileId: item.id, demo: demoMode() });
      if (job.id) await waitForWindows(api, job.id);
      status.textContent = 'I opened “' + item.title + '” on your computer.';
    } catch (error) { showError(error); }
  }

  function card(item, plan) {
    const node = make('article');
    node.className = 'find-card';
    const icon = make('span', icons[item.kind] ?? icons.file);
    icon.className = 'find-icon';
    icon.setAttribute('aria-hidden', 'true');
    const body = make('div');
    const title = make('h3', item.title);
    const where = item.source === 'email' ? 'From ' + sender(item.detail) :
      item.source === 'drive' ? 'In Google Drive' : item.folder ? 'In ' + item.folder : 'On your computer';
    const meta = make('p', [kindNames[item.kind] ?? 'File', where, (item.source === 'email' ? 'received ' : 'changed ') + when(item.date)].filter(Boolean).join(' · '));
    meta.className = 'find-meta';
    body.append(title, meta);
    const preview = item.preview || item.snippet;
    if (preview) {
      const text = make('p', preview);
      text.className = 'find-preview';
      body.append(text);
    }
    const actions = make('div');
    actions.className = 'find-actions';
    if (item.source === 'email') actions.append(big('Open this email', () => openEmail(item.id, plan).catch(showError), true));
    else if (item.source === 'drive') {
      const link = make('a', 'Open in Google Drive');
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'primary big-button button-link';
      actions.append(link);
    } else actions.append(big('Open it', () => openFile(item), true));
    body.append(actions);
    node.append(icon, body);
    return node;
  }

  function refine(plan, all, shown) {
    const row = make('div');
    row.className = 'find-refine';
    if (all.length > shown) row.append(big('Show more', () => render(plan, all, all.length)));
    const wider = widen(plan);
    if (wider) row.append(big('Look further back', () => find(wider)));
    if (plan.source !== 'email') row.append(big('Only emails', () => find({ ...plan, source: 'email', kinds: [] })));
    if (plan.source !== 'files' && plan.source !== 'any') row.append(big('Search my files too', () => find({ ...plan, source: 'any' })));
    else if (plan.source === 'any') row.append(big('Only files', () => find({ ...plan, source: 'files' })));
    row.append(big('Try different words', () => {
      const input = document.getElementById('request');
      input.value = '';
      input.placeholder = 'Describe it another way, for example “the letter about the roof”';
      input.focus();
    }));
    return row;
  }

  function notes(sources) {
    const list = [];
    if (sources.pc === 'none') list.push(['Your computer isn’t connected, so I didn’t look at your files.', 'Connect my computer']);
    if (sources.pc === 'outdated') list.push(['Your computer helper is out of date, so I could only match file names.', 'Update the helper']);
    if (sources.mail === 'none') list.push(['Gmail isn’t connected, so I didn’t look at your email.', 'Connect Gmail']);
    return list.map(([text, label]) => {
      const note = make('p', text + ' ');
      note.className = 'find-note';
      const helper = label !== 'Connect Gmail';
      note.append(button(label, () => helper ? window.dispatchEvent(new Event('bob:helper')) : openView('connections')));
      return note;
    });
  }

  function render(plan, all, count = 3, sources = {}) {
    const shown = all.slice(0, count);
    const strong = all.length > 1 && all[0].score >= 3 && all[0].score >= all[1].score + 3;
    let message;
    if (!all.length) message = 'I couldn’t find any ' + plan.label + '. Want me to look another way?';
    else if (strong || all.length === 1) message = 'I think this is it:';
    else message = 'I found ' + (all.length > count ? 'several' : all.length) + ' ' + plan.label.replace(/^files or emails/, 'things') + '. Is it one of these?';
    const cards = make('div');
    cards.className = 'find-results';
    cards.append(...(strong && count === 3 ? all.slice(0, 1) : shown).map(item => card(item, plan)));
    answer(message, cards, ...(all.length ? [make('p', 'Not it?')] : []), refine(plan, all, strong && count === 3 ? 1 : shown.length), ...notes(sources));
    if (!all.length) {
      setFollowUp(async reply => {
        const again = parseFind(reply);
        await find(again.terms.length || again.kinds.length || again.person ? again : { ...plan, terms: reply.split(/\s+/).slice(0, 4) });
      });
    }
    return message;
  }

  async function find(plan, voice = false) {
    const id = ++search;
    answer('Looking for ' + plan.label + '…');
    const sources = {};
    const items = [];
    const demo = demoMode();
    const wantFiles = plan.source !== 'email' && plan.source !== 'drive';
    const tasks = [];
    if (wantFiles) {
      tasks.push((async () => {
        try {
          const started = await api('find/files', { plan, demo });
          if (started.connected === false) { sources.pc = 'none'; return; }
          if (started.outdated) sources.pc = 'outdated';
          let files = started.files ?? [];
          let job;
          if (started.id) {
            job = started.id;
            files = (await waitForWindows(api, started.id)).files ?? [];
          }
          items.push(...files.map(file => ({ ...file, source: 'file', title: file.name, detail: file.folder, date: Date.parse(file.modified),
            job, demo: started.demo === true, trusted: !started.outdated })));
        } catch { sources.pc = 'error'; }
      })());
    }
    if (plan.source !== 'files') {
      tasks.push((async () => {
        try {
          const { sources: online } = await api('find/online', { plan: { ...plan, source: plan.source === 'any' ? 'any' : plan.source }, demo });
          if (online.mail?.connected === false) sources.mail = 'none';
          for (const row of online.mail?.items ?? []) items.push({ ...row, source: 'email', trusted: !online.mail.demo });
          for (const row of online.drive?.items ?? []) items.push({ ...row, source: 'drive', preview: row.detail, detail: '', trusted: true });
        } catch { sources.mail = 'error'; }
      })());
    }
    await Promise.all(tasks);
    if (id !== search) return;
    const ranked = rankResults(items, { ...plan, source: plan.source === 'files' ? 'any' : plan.source });
    const message = render(plan, ranked, 3, sources);
    if (voice) say(message);
  }

  async function openEmail(id, plan, voice = false) {
    answer('Opening the email…');
    const message = await api('mail/message', { id, demo: demoMode() });
    const view = make('article');
    view.className = 'email-view';
    const subject = make('h3', message.subject);
    const meta = make('p', 'From ' + message.from + ' · ' + when(message.date));
    meta.className = 'find-meta';
    const body = make('div', message.body || message.snippet || '(This email has no text.)');
    body.className = 'email-body';
    const actions = make('div');
    actions.className = 'email-actions';
    const state = { starred: message.starred, unread: message.unread, inInbox: message.inInbox };
    const undo = make('div');
    undo.className = 'email-undo';

    async function change(add, remove, done, undoLabel) {
      try {
        const result = await api('mail/modify', { id, add, remove, demo: demoMode() });
        // Moving an email in Outlook or an IMAP mailbox gives it a new id.
        if (result.id) id = result.id;
        Object.assign(state, result);
        draw();
        status.textContent = done;
        undo.replaceChildren(button('Undo', async () => {
          try {
            const back = await api('mail/modify', { id, add: remove, remove: add, demo: demoMode() });
            if (back.id) id = back.id;
            Object.assign(state, back);
            draw();
            status.textContent = undoLabel;
            undo.replaceChildren();
          } catch (error) { showError(error); }
        }));
      } catch (error) { showError(error); }
    }

    const reply = () => email({ recipient: message.address, subject: /^re:/i.test(message.subject) ? message.subject : 'Re: ' + message.subject, body: '',
      thread: { threadId: message.demo ? undefined : message.threadId, inReplyTo: message.messageId || undefined, references: message.references || undefined,
        mailbox: message.account, replyTo: message.account ? id : undefined } });
    const forward = () => email({ recipient: '', subject: 'Fwd: ' + message.subject,
      body: '\n\n---------- Forwarded message ----------\nFrom: ' + message.from + '\nSubject: ' + message.subject + '\n\n' + message.body, forward: true });
    const star = () => state.starred ? change([], ['STARRED'], 'Removed the star.', 'Star is back.') : change(['STARRED'], [], message.mailbox ? 'Starred.' : 'Starred. You’ll find it under Starred in Gmail.', 'Removed the star.');
    const read = () => state.unread ? change([], ['UNREAD'], 'Marked as read.', 'Marked as unread again.') : change(['UNREAD'], [], 'Marked as unread.', 'Marked as read again.');
    const archive = () => change([], ['INBOX'], 'Moved out of your inbox. It’s still in All Mail.', 'Moved back to your inbox.');

    function draw() {
      actions.replaceChildren(
        big('Reply', reply, true), big('Forward', forward),
        big(state.starred ? '★ Starred' : '☆ Star', star),
        big(state.unread ? 'Mark as read' : 'Mark as unread', read),
        ...(state.inInbox ? [big('Move out of inbox', archive)] : []),
      );
    }
    draw();
    const back = plan ? button('Back to results', () => find(plan)) : null;
    const gmail = make('a', 'Open in Gmail');
    gmail.href = message.url;
    gmail.target = '_blank';
    gmail.rel = 'noopener noreferrer';
    gmail.className = 'quiet button-link';
    view.append(subject, meta, body, actions, undo, ...(back ? [back] : []), ...(message.demo ? [] : [gmail]));
    answer('Here’s the email. What would you like to do?', view);
    if (voice) say('Here’s the email from ' + sender(message.from) + '. You can say reply, forward, star it, or mark it as read.');
    // Lets the person say "reply", "star it", or "mark it as read" while the email is open.
    setFollowUp(async spoken => {
      const words = spoken.toLowerCase();
      const keep = async action => { await action(); return 'keep'; };
      if (/\b(?:reply|answer|respond|write back)\b/.test(words)) { reply(); return true; }
      if (/\bforward\b/.test(words)) { forward(); return true; }
      if (/\b(?:unstar|remove (?:the )?star)\b/.test(words)) return keep(() => state.starred ? star() : null);
      if (/\b(?:star|flag|important)\b/.test(words)) return keep(() => state.starred ? null : star());
      if (/\bunread\b/.test(words)) return keep(() => state.unread ? null : read());
      if (/\bread\b/.test(words)) return keep(() => state.unread ? read() : null);
      if (/\b(?:archive|out of (?:my |the )?inbox|put it away|file it)\b/.test(words)) return keep(archive);
      return false;
    });
  }

  return { find: (request, voice) => find(parseFind(request), voice), findPlan: find, openEmail };
}

export { kindOf };
