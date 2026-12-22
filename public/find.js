import { withApproval } from './approvals.js';
// "Find my stuff": one search across the PC, Gmail, and Google Drive, shown as a few big, plain cards.
// Opening an email shows it with big buttons. Changes to email can be undone, and nothing is sent
// without the person pressing Send and confirming.

import { kindOf, parseFind, rankResults, widen } from './find-query.js';
import { rememberRecent } from './recent.js';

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

export function createFinder({ api, filesAccess, answer, status, content, make, button, say, email, demoMode, waitForWindows, openView, setFollowUp, showError }) {
  let search = 0;
  let lastShown = null;
  let lastSummary;

  // "Open it", "the second one", "that email": opens one of the results that are on screen right now.
  async function pick(phrase, voice = false) {
    if (!lastShown?.node.isConnected || !lastShown.items.length) return false;
    // "Move it to Taxes", "delete the second one".
    const change = phrase.trim().replace(/[.!?]+$/, '').match(/^(?:please )?(?:(move|put) (.+?)(?: (?:in|into|to) (?:my |the )?(.+?)(?: folder)?)?|(?:delete|throw away|get rid of|recycle) (.+))$/i);
    if (change) {
      const chosen = pickIndex(change[2] ?? change[4], lastShown.items);
      const target = chosen === null ? null : lastShown.items[chosen];
      if (!target?.change) return false;
      try {
        if (!change[1]) await target.change.remove();
        else if (!change[3]) await target.change.move();
        else if (await filesAllowed(target)) await target.change.moveTo(change[3]);
      } catch (error) { showError(error); }
      return true;
    }
    const index = pickIndex(phrase, lastShown.items);
    if (index === null) return false;
    const item = lastShown.items[index];
    if (!item) {
      status.textContent = 'I only see ' + lastShown.items.length + (lastShown.items.length === 1 ? ' result' : ' results') + ' here. Which one did you mean?';
      return true;
    }
    if (item.source === 'email') { rememberRecent(item); await openEmail(item.id, lastShown.plan, voice).catch(showError); }
    else if (item.source === 'drive') {
      rememberRecent(item);
      status.textContent = 'Press “Open in Google Drive” on “' + item.title + '” to open it.';
      if (voice) say(status.textContent);
    } else await openFile(item);
    return true;
  }

  function big(label, handler, primary = false) {
    const node = button(label, handler);
    node.classList.add('big-button');
    if (primary) node.classList.add('primary');
    return node;
  }

  async function openFile(item) {
    rememberRecent(item);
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

  // Reads, moves, and deletes need the person's Yes on the computer. Asks for it there if it's missing.
  async function filesAllowed(item) {
    if (item?.demo) { status.textContent = 'In demo mode Bob doesn’t change or read files. With your PC connected, it would work now.'; return false; }
    return filesAccess ? filesAccess.ensure(message => { status.textContent = message; }) : true;
  }

  // `folder` is one from the list ({ ref }) or a name the person said ({ name }).
  async function changeFiles(op, ids, folder) {
    if (!await filesAllowed()) return null;
    const what = items => items.length === 1 ? '“' + items[0].name + '”' : items.length + ' files';
    if (op === 'delete') {
      const result = await withApproval(api, await api('file/delete', { ids, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
      return result && { message: result.problem || 'Moved ' + what(result.items) + ' to the Recycle Bin on your computer.', items: result.items };
    }
    const result = await api('file/move', { ids, ...(folder.ref ? { folder: folder.ref } : { folderName: folder.name }) });
    const moved = result.items.map(file => file.id);
    return { message: result.problem || 'Moved ' + what(result.items) + ' to ' + result.items[0].folder + '.', items: result.items, undo: () => api('file/undo', { ids: moved }) };
  }

  async function readHere(item, plan) {
    if (!await filesAllowed(item)) return;
    answer('Reading “' + item.title + '”…');
    const file = await api('file/read', { id: item.id });
    const view = make('article');
    view.className = 'email-view';
    const meta = make('p', 'In ' + file.folder + ' · changed ' + when(file.modified));
    meta.className = 'find-meta';
    const words = make('div', file.text);
    words.className = 'email-body';
    view.append(make('h3', file.name), meta, words, ...(file.cut ? [make('p', 'This is the beginning. Open the file to see the rest.')] : []));
    const row = make('div');
    row.className = 'email-actions';
    row.append(big('Open it on my computer', () => openFile(item), true), ...(plan ? [button('Back to results', () => find(plan))] : []));
    view.append(row);
    answer('Here’s what it says.', view);
  }

  // Move and Delete for one result. What happened, with Undo, shows under its buttons.
  function fileButtons(item, plan, nowIn) {
    const area = make('div');
    area.className = 'email-undo';
    const guard = work => async () => { try { await work(); } catch (error) { showError(error); } };
    const buttons = make('div');
    buttons.className = 'find-actions';
    const note = (message, undo) => {
      status.textContent = message;
      area.replaceChildren(make('p', message), ...(undo ? [button('Undo', guard(async () => {
        const { items } = await undo();
        nowIn(items[0].folder);
        area.replaceChildren(make('p', 'Okay, it’s back in ' + items[0].folder + '.'));
        status.textContent = 'Okay, I put it back.';
      }))] : []));
    };
    const moved = done => {
      if (!done) return;
      nowIn(done.items[0].folder);
      note(done.message, done.undo);
    };
    const move = guard(async () => {
      if (!await filesAllowed(item)) return;
      status.textContent = 'Getting your folders…';
      const { folders } = await api('file/folders', {});
      status.textContent = 'Choose a folder.';
      const select = make('select');
      select.setAttribute('aria-label', 'Folder');
      select.append(...folders.map(folder => new Option(folder.name, folder.ref)));
      area.replaceChildren(select, big('Move it', guard(async () => {
        const done = await changeFiles('move', [item.id], { ref: select.value });
        moved(done);
      }), true), button('Cancel', () => { area.replaceChildren(); status.textContent = ''; }));
      select.focus();
    });
    const moveThere = guard(async () => {
      if (!await filesAllowed(item)) return;
      const done = await changeFiles('move', [item.id], { name: plan.moveTo });
      moved(done);
    });
    const remove = guard(async () => {
      if (!await filesAllowed(item)) return;
      const done = await changeFiles('delete', [item.id]);
      if (!done) { status.textContent = 'Okay, I left it where it is.'; return; }
      buttons.hidden = true;
      note(done.message);
    });
    item.change = { move, moveTo: name => changeFiles('move', [item.id], { name }).then(moved), remove };
    buttons.append(big('Open it', () => openFile(item), !plan?.moveTo),
      ...(plan?.moveTo ? [big('Move to ' + plan.moveTo, moveThere, true)] : []),
      big('Read it here', guard(() => readHere(item, plan))), big('Move', move), big('Delete', remove));
    return [buttons, area];
  }

  function card(item, plan) {
    const node = make('article');
    node.className = 'find-card';
    const icon = make('span', icons[item.kind] ?? icons.file);
    icon.className = 'find-icon';
    icon.setAttribute('aria-hidden', 'true');
    const body = make('div');
    const title = make('h3', item.title);
    const where = item.source === 'email' ? 'From ' + sender(item.detail) + (item.mailbox ? ' · in ' + item.mailbox : '') :
      item.source === 'drive' ? 'In Google Drive' : item.folder ? 'In ' + item.folder : 'On your computer';
    const about = where => [kindNames[item.kind] ?? 'File', where, (item.source === 'email' ? 'received ' : 'changed ') + when(item.date)].filter(Boolean).join(' · ');
    const meta = make('p', about(where));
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
    if (item.source === 'email') actions.append(big('Open this email', () => { rememberRecent(item); openEmail(item.id, plan).catch(showError); }, true));
    else if (item.source === 'drive') {
      const link = make('a', 'Open in Google Drive');
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'primary big-button button-link';
      link.addEventListener('click', () => rememberRecent(item));
      actions.append(link);
    }
    if (item.source === 'file') body.append(...fileButtons(item, plan, folder => { item.folder = folder; meta.textContent = about('In ' + folder); }));
    else body.append(actions);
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

  function notes(sources, plan) {
    const list = [];
    if (sources.pc === 'none') list.push(['Your computer isn’t connected, so I didn’t look at your files.', 'Connect my computer']);
    if (sources.pc === 'outdated') list.push(['Your computer helper is out of date, so I could only match file names.', 'Update the helper']);
    if (sources.partial) list.push(['There’s a lot on your computer, so I didn’t get through all of it. If it’s not here, it may still be there.']);
    if (sources.usual) list.push(['I only looked in Documents, Desktop, Downloads, and Pictures.', 'Look on my whole computer']);
    if (sources.mail === 'none') list.push(['Your email isn’t connected, so I didn’t look there.', 'Connect my email']);
    if (sources.mailNote) list.push([sources.mailNote]);
    return list.map(([text, label]) => {
      const note = make('p', text + ' ');
      note.className = 'find-note';
      if (!label) return note;
      if (sources.usual && label === 'Look on my whole computer') {
        note.append(button(label, async () => {
          try { if (await filesAccess.connect(message => { status.textContent = message; })) await find(plan); }
          catch (error) { showError(error); }
        }));
        return note;
      }
      const helper = label !== 'Connect my email';
      note.append(button(label, () => helper ? window.dispatchEvent(new Event('bob:helper')) : openView('connections')));
      return note;
    });
  }

  function render(plan, all, count = 3, sources = {}) {
    const shown = all.slice(0, count);
    const strong = all.length > 1 && all[0].score >= 3 && all[0].score >= all[1].score + 3;
    let message;
    if (!all.length) message = 'I couldn’t find any ' + plan.label + '. Want me to look another way?';
    else if (plan.inbox) message = 'Here are your newest emails. Press “Open this email” to read one.';
    else if (strong || all.length === 1) message = 'I think this is it:';
    else message = 'I found ' + (all.length > count ? 'several' : all.length) + ' ' + plan.label.replace(/^files or emails/, 'things') + '. Is it one of these?';
    const cards = make('div');
    cards.className = 'find-results';
    const visible = strong && count === 3 ? all.slice(0, 1) : shown;
    cards.append(...visible.map(item => card(item, plan)));
    lastShown = { items: visible, plan, node: cards };
    // A clear best match goes on the Recent panel so it is one tap away next time.
    if (visible.length === 1 && !plan.inbox) rememberRecent(visible[0]);
    // What was on screen, in words, so a follow-up like "how much was it?" has something to go on.
    lastSummary = [message, ...visible.map((item, index) => (index + 1) + '. ' + item.title + ' (' + (item.source === 'email' ? 'email from ' + item.detail : item.folder ? 'file in ' + item.folder : 'file') +
      (item.date ? ', ' + when(item.date) : '') + ')' + ((item.preview || item.snippet) ? ': ' + String(item.preview || item.snippet).slice(0, 300) : ''))].join('\n');
    answer(message, cards, ...(all.length ? [make('p', 'Not it?')] : []), refine(plan, all, strong && count === 3 ? 1 : shown.length), ...notes({ ...sources, usual: sources.usual && !strong }, plan));
    if (!all.length) {
      setFollowUp(async reply => {
        const again = parseFind(reply);
        await find(again.terms.length || again.kinds.length || again.person ? again : { ...plan, terms: reply.split(/\s+/).slice(0, 4) });
      });
    }
    return message;
  }

  async function find(plan, voice = false) {
    // Nothing to go on ("help me find something"): ask, rather than show random recent things.
    if (!plan.terms.length && !plan.kinds.length && !plan.person && !plan.since && !plan.sentByMe && plan.source === 'any') {
      const message = 'Sure. What are you looking for? Tell me anything you remember, like “the letter to the bank” or “Mark’s email about the roof.”';
      answer(message);
      setFollowUp(async reply => { await find(parseFind('find ' + reply), voice); });
      if (voice) say(message);
      return;
    }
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
          sources.usual = started.canAskWhole === true;
          if (started.whole) status.textContent = 'Looking through your whole computer. This can take up to a minute…';
          let files = started.files ?? [];
          let job;
          if (started.id) {
            job = started.id;
            const result = await waitForWindows(api, started.id, 105000);
            files = result.files ?? [];
            sources.partial = result.partial === true;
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
          else if (online.mail?.error) sources.mailNote = online.mail.error;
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

  // Star, archive, spam, move, or delete some emails. Deleting asks first and resolves null if the answer is no.
  // `folder` is a folder's name, or { id } from the folder list.
  async function changeMail(op, ids, folder) {
    const demo = demoMode();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const count = ids.length === 1 ? 'the email' : ids.length + ' emails';
    if (op === 'delete') {
      const result = await withApproval(api, await api('mail/trash', { ids, demo, timeZone: zone }));
      if (!result) return null;
      const items = result.items.map(({ id }) => ({ id, op: 'restore' }));
      return { message: result.problem || 'Moved ' + count + ' to the Trash.', items: result.items, undo: items.length ? () => api('mail/organize', { items, demo }) : null };
    }
    const where = folder?.id ? { folder: folder.id } : folder ? { folderName: folder } : {};
    const result = await api('mail/organize', { items: ids.map(id => ({ id, op, ...where })), demo });
    const items = result.items.filter(item => item.id && item.undo).map(item => ({ id: item.id, ...item.undo }));
    const done = { archive: 'Moved ' + count + ' out of your inbox.', spam: 'Reported ' + count + ' as spam.', move: 'Moved ' + count + ' to ' + (folder?.name ?? folder) + '.',
      star: 'Starred ' + count + '.', unstar: 'Removed the star.', read: 'Marked ' + count + ' as read.', unread: 'Marked ' + count + ' as unread.' }[op];
    return { message: result.problem || done, items: result.items, undo: items.length ? () => api('mail/organize', { items, demo }) : null };
  }

  async function openEmail(id, plan, voice = false) {
    answer('Opening the email…');
    const message = await api('mail/message', { id, demo: demoMode() });
    const view = make('article');
    view.className = 'email-view';
    const subject = make('h3', message.subject);
    const meta = make('p', 'From ' + message.from + ' · ' + when(message.date) + (message.mailbox ? ' · in ' + message.mailbox : ''));
    meta.className = 'find-meta';
    const people = make('p', [message.to && 'To ' + message.to, message.cc && 'Cc ' + message.cc].filter(Boolean).join(' · '));
    people.className = 'find-meta';
    const attached = make('div');
    attached.className = 'email-files';
    for (const file of message.attachments ?? []) {
      const link = make('a', '📎 ' + file.name);
      link.href = '/api/mail/attachment?id=' + encodeURIComponent(id) + '&file=' + encodeURIComponent(file.ref);
      link.setAttribute('download', file.name);
      link.className = 'quiet button-link';
      attached.append(link);
    }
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

    // Shows an email from Outlook on the person's computer there. When Bob may only read, it is the one thing to do.
    const openThere = async () => {
      status.textContent = 'Opening it on your computer…';
      try { await api('mail/open', { id }); status.textContent = 'It’s open in Outlook on your computer. You can reply there.'; }
      catch (error) { showError(error); }
    };
    const reply = (cc = []) => email({ recipient: message.address, cc, subject: /^re:/i.test(message.subject) ? message.subject : 'Re: ' + message.subject, body: '',
      thread: { threadId: message.demo ? undefined : message.threadId, inReplyTo: message.messageId || undefined, references: message.references || undefined,
        mailbox: message.account, replyTo: message.account ? id : undefined } });
    // Everyone else on the email, without the person's own address where Bob knows it.
    const others = [...new Set(((message.to ?? '') + ' ' + (message.cc ?? '')).toLowerCase().match(/[\w.!#$%&'*+/=?^{}|~-]+@[\w-]+(?:\.[\w-]+)+/g) ?? [])]
      .filter(address => address !== message.address?.toLowerCase() && address !== message.mailbox?.toLowerCase() && address !== message.me?.toLowerCase());
    const replyAll = () => reply(others);
    const inGmail = message.url ? message.url.startsWith('https://mail.google.com/') : !message.mailbox;
    const forward = () => email({ recipient: '', mailbox: message.account, subject: 'Fwd: ' + message.subject,
      body: '\n\n---------- Forwarded message ----------\nFrom: ' + message.from + '\nSubject: ' + message.subject + '\n\n' + message.body, forward: true,
      files: (message.attachments ?? []).map(file => ({ id, file: file.ref, name: file.name, size: file.size })) });
    const star = () => state.starred ? change([], ['STARRED'], 'Removed the star.', 'Star is back.') : change(['STARRED'], [], !inGmail ? 'Starred.' : 'Starred. You’ll find it under Starred in Gmail.', 'Removed the star.');
    const read = () => state.unread ? change([], ['UNREAD'], 'Marked as read.', 'Marked as unread again.') : change(['UNREAD'], [], 'Marked as unread.', 'Marked as read again.');
    // After these the email is somewhere else, so the buttons make way for Undo.
    async function away(op, folder) {
      try {
        const done = await changeMail(op, [id], folder);
        if (!done) { status.textContent = 'Okay, I left it where it is.'; return; }
        actions.hidden = true;
        attached.hidden = true;
        status.textContent = done.message;
        undo.replaceChildren(...(done.undo ? [button('Undo', async () => {
          try {
            const { items } = await done.undo();
            if (items[0]?.id) id = items[0].id;
            actions.hidden = false;
            status.textContent = 'Okay, I put it back.';
            undo.replaceChildren();
          } catch (error) { showError(error); }
        })] : []));
      } catch (error) { showError(error); }
    }
    async function chooseFolder() {
      try {
        const { folders } = await api('mail/folders', { id, demo: demoMode() });
        if (!folders.length) { status.textContent = 'That mailbox has no folders of its own yet.'; return; }
        const select = make('select');
        select.setAttribute('aria-label', 'Folder');
        select.append(...folders.map(folder => new Option(folder.name, folder.id)));
        undo.replaceChildren(select, big('Move it', () => away('move', folders.find(folder => folder.id === select.value)), true));
        select.focus();
      } catch (error) { showError(error); }
    }
    const archive = () => change([], ['INBOX'], 'Moved out of your inbox. It’s still in All Mail.', 'Moved back to your inbox.');

    function draw() {
      if (message.readOnly) { actions.replaceChildren(big('Open in Outlook to reply', openThere, true)); return; }
      actions.replaceChildren(
        big('Reply', () => reply(), true), ...(others.length ? [big('Reply to everyone', replyAll)] : []), big('Forward', forward),
        big(state.starred ? '★ Starred' : '☆ Star', star),
        big(state.unread ? 'Mark as read' : 'Mark as unread', read),
        ...(state.inInbox ? [big('Move out of inbox', archive)] : []),
        big('Move to a folder', chooseFolder), big('Spam', () => away('spam')), big('Delete', () => away('delete')),
        ...(message.onComputer ? [big('Open in Outlook', openThere)] : []),
      );
    }
    draw();
    const back = plan ? button('Back to results', () => find(plan)) : null;
    const gmail = make('a', inGmail ? 'Open in Gmail' : 'Open in Outlook');
    gmail.href = message.url;
    gmail.target = '_blank';
    gmail.rel = 'noopener noreferrer';
    gmail.className = 'quiet button-link';
    view.append(subject, meta, ...(people.textContent ? [people] : []), body, ...(attached.childElementCount ? [attached] : []), actions, undo, ...(back ? [back] : []), ...(message.demo || !message.url ? [] : [gmail]));
    answer('Here’s the email. What would you like to do?', view);
    if (voice) say('Here’s the email from ' + sender(message.from) + '. ' + (message.readOnly ? 'Say “open in Outlook” to answer it on your computer.' : 'You can say reply, forward, star it, or mark it as read.'));
    // Lets the person say "reply", "star it", or "mark it as read" while the email is open.
    setFollowUp(async spoken => {
      const words = spoken.toLowerCase();
      const keep = async action => { await action(); return 'keep'; };
      if (message.readOnly) return /\b(?:outlook|reply|answer|respond|write back|forward|star|flag|archive|mark)\b/.test(words) ? keep(openThere) : false;
      if (/\breply (?:to )?(?:all|everyone|everybody)\b/.test(words)) { replyAll(); return true; }
      if (/\b(?:reply|answer|respond|write back)\b/.test(words)) { reply(); return true; }
      if (/\bforward\b/.test(words)) { forward(); return true; }
      if (/\b(?:unstar|remove (?:the )?star)\b/.test(words)) return keep(() => state.starred ? star() : null);
      if (/\b(?:star|flag|important)\b/.test(words)) return keep(() => state.starred ? null : star());
      if (/^(?:please )?(?:delete|trash|throw (?:it|this|that) (?:away|out)|get rid of)\b/.test(words)) return keep(() => away('delete'));
      if (/\b(?:spam|junk)\b/.test(words)) return keep(() => away('spam'));
      if (/\bunread\b/.test(words)) return keep(() => state.unread ? null : read());
      if (/\bread\b/.test(words)) return keep(() => state.unread ? read() : null);
      if (/\b(?:archive|out of (?:my |the )?inbox|put it away|file it)\b/.test(words)) return keep(archive);
      return false;
    });
  }

  // "Move the roof estimate file to Taxes": finds it first, so the person can see it's the right one.
  const findToChange = ({ op, what, folder }, voice) => find({ ...parseFind('find ' + what), source: 'files', ...(op === 'move' ? { moveTo: folder } : {}) }, voice);

  return { changeFiles, findToChange, find: (request, voice) => find(parseFind(request), voice), findPlan: find, openEmail, changeMail, pick, summary: () => { const text = lastSummary; lastSummary = undefined; return text; } };
}

export { kindOf };

const ordinals = { first: 0, '1st': 0, one: 0, top: 0, second: 1, '2nd': 1, two: 1, third: 2, '3rd': 2, three: 2 };

// Which shown result a person means: 0, 1, 2, 'last', or null when the words aren't about picking one.
export function pickIndex(phrase, items = []) {
  const words = phrase.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[.!?]+$/, '')
    .replace(/^(?:(?:ok(?:ay)?|yes|yeah|yep|great|good)[,!.]?\s+)+/, '').replace(/^(?:please|can you|could you)\s+/, '').replace(/\s+please$/, '');
  const lead = "(?:open|show(?: me)?|read(?: me)?|pull up|bring up|let me see|i want|i mean|it's|that's|this is|its|thats)";
  if (new RegExp('^(?:' + lead + '\\s+)?(?:it|that|this|that one|this one|the one)(?: is it| one| is the one)?$').test(words) ||
      /^(?:that's|thats|it's|its|this is|yes) (?:it|the one|right)$/.test(words)) return 0;
  const kind = words.match(new RegExp('^(?:' + lead + '\\s+)?(?:the|that|this|my) (e-?mail|message|file|document|letter|article|photo|picture|spreadsheet)$'))?.[1];
  if (kind) {
    const wanted = /mail|message/.test(kind) ? item => item.source === 'email' : /photo|picture/.test(kind) ? item => item.kind === 'photo' :
      /spreadsheet/.test(kind) ? item => item.kind === 'spreadsheet' : item => item.source !== 'email';
    const found = items.findIndex(wanted);
    return found >= 0 ? found : null;
  }
  const nth = words.match(new RegExp('^(?:' + lead + '\\s+)?(?:the |number |#)?(first|1st|top|second|2nd|third|3rd|last|one|two|three|[123])(?: one| result| file| email| document)?$'));
  if (!nth) return null;
  if (nth[1] === 'last') return Math.max(items.length - 1, 0);
  return /^\d$/.test(nth[1]) ? Number(nth[1]) - 1 : ordinals[nth[1]];
}
