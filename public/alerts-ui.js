// The Sorted email screen: what needs the person, what can wait, and what they can skip, a line for each.
// "Done" only clears a line from this screen; the email itself stays where it is.

const groups = [
  ['now', 'Needs you'],
  ['later', 'Can wait'],
  ['skip', 'You can skip these'],
];

export function sortedEmail({ $, api, openEmail, openView, demo }) {
  let emails = [];
  const say = message => { $('sorted-status').textContent = message; };
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (label, className, run) => {
    const node = make('button', label, className);
    node.type = 'button';
    node.addEventListener('click', async () => {
      node.disabled = true;
      try { await run(); } catch (error) { say(error.message); } finally { node.disabled = false; }
    });
    return node;
  };
  const when = time => new Date(time).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

  function row(email) {
    const item = make('li', '', 'sorted-item');
    const from = make('p', '', 'sorted-from');
    from.append(make('strong', email.sender), ' · ' + when(email.received));
    const actions = make('div', '', 'checkin-actions');
    actions.append(button('Open', 'primary', () => openEmail(email.id)), button('Done', 'quiet', async () => {
      await api('sorted/done', { id: email.id });
      emails = emails.filter(other => other !== email);
      draw();
      say('Cleared from this list. The email is still in your inbox.');
    }));
    // One tap teaches Bob about a sender. Never offered for something that looks like a scam.
    if (!email.scam && email.address) {
      const skipping = email.level === 'skip';
      actions.append(button(skipping ? 'This sender matters' : 'Skip this sender', 'quiet', async () => {
        ({ emails } = await api('sorted/sender', { address: email.address, level: skipping ? 'now' : 'skip' }));
        draw();
        say(skipping ? 'Okay. Bob will tell you when ' + email.sender + ' writes.' : 'Okay. Bob won’t interrupt you for ' + email.sender + '.');
      }));
    }
    item.append(from, make('p', (email.scam ? '⚠️ This looks like a scam. Don’t click anything in it. ' : '') + email.summary), actions);
    return item;
  }

  function draw() {
    $('sorted-groups').replaceChildren(...groups.flatMap(([level, title]) => {
      const rows = emails.filter(email => email.level === level);
      if (!rows.length) return [];
      const list = make('ul', '', 'sorted-list');
      list.append(...rows.map(row));
      const heading = title + ' (' + rows.length + ')';
      if (level !== 'skip') return [make('h3', heading), list];
      const details = make('details', '', 'sorted-group');
      details.append(make('summary', heading), list);
      return [details];
    }));
  }

  async function show() {
    say('Sorting your new email…');
    $('sorted-refresh').disabled = true;
    try {
      ({ emails } = await api('sorted'));
      draw();
      const result = await api('sorted/refresh', { demo: demo() });
      emails = result.emails;
      draw();
      const notes = [];
      if (!result.connected) notes.push(result.outlookOnPc ? 'Bob can’t sort Outlook on your computer yet. Other email accounts work.' : 'Connect your email first, and Bob will sort it here.');
      else if (result.trouble.length) notes.push('Bob couldn’t read ' + result.trouble.join(' and ') + ' just now.');
      else if (!emails.length) notes.push('Nothing new. You’re all caught up.');
      else if (!emails.some(email => email.level === 'now')) notes.push('Nothing needs you right now.');
      if (result.connected && !result.ai) notes.push('Bob’s AI is off, so it can only pick out mass mail.');
      say(notes.join(' '));
      if (!result.connected && !result.outlookOnPc) $('sorted-groups').append(button('Open Connections', 'primary big-button', () => openView('connections')));
    } catch (error) { say(error.message); } finally { $('sorted-refresh').disabled = false; }
  }
  $('sorted-refresh').addEventListener('click', show);
  return { show };
}
