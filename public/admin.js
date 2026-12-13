// The admin page: invite people, see who can sign in, and remove access. Everything here asks before
// removing someone, and Bob never emails invitations by itself.
const $ = id => document.getElementById(id);
let state = { people: [], domains: [], me: '', address: location.origin };

async function call(path, body) {
  const response = await fetch('/api/admin/' + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 || response.status === 403) { location.assign('/'); throw new Error(data.error ?? 'Please sign in again.'); }
  if (!response.ok) throw new Error(data.error ?? 'Something went wrong. Please try again.');
  return data;
}

function say(text, error = false) {
  $('message').textContent = text;
  $('message').className = error ? 'error' : '';
}

const when = time => time ? new Date(time).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : '';

function render() {
  const list = $('people');
  list.replaceChildren();
  for (const person of state.people) {
    const item = document.createElement('li');
    const who = document.createElement('div');
    who.className = 'who';
    const name = document.createElement('strong');
    name.textContent = person.email + (person.email === state.me ? ' (you)' : '');
    if (person.admin) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = 'Admin';
      name.append(badge);
    }
    const detail = document.createElement('span');
    detail.textContent = person.lastSignIn ? 'Last signed in ' + when(person.lastSignIn) : 'Invited ' + when(person.invited) + ', hasn’t signed in yet';
    who.append(name, detail);
    const actions = document.createElement('div');
    actions.className = 'actions';
    if (person.owner) {
      const note = document.createElement('span');
      note.className = 'muted';
      note.textContent = 'Set in server settings';
      actions.append(note);
    } else if (person.email !== state.me) {
      const role = document.createElement('button');
      role.type = 'button';
      role.className = 'quiet';
      role.textContent = person.admin ? 'Stop being admin' : 'Make admin';
      role.addEventListener('click', () => change(role, 'admin', { email: person.email, admin: !person.admin },
        person.admin ? person.email + ' can no longer invite people.' : person.email + ' can now invite and remove people.'));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'danger';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        if (!confirm('Remove ' + person.email + '?\n\nThey’ll be signed out right away and won’t be able to sign in again. Their saved information is kept in case you invite them back.')) return;
        change(remove, 'remove', { email: person.email }, person.email + ' can no longer use Bob.');
      });
      actions.append(role, remove);
    }
    item.append(who, actions);
    list.append(item);
  }
  $('domains').hidden = !state.domains.length;
  $('domains').textContent = state.domains.length ? 'Also, anyone with an email ending in ' + state.domains.join(' or ') + ' can sign in (set in server settings).' : '';
}

async function change(button, path, body, done) {
  button.disabled = true;
  try {
    state = await call(path, body);
    render();
    say(done);
  } catch (error) { say(error.message, true); }
  finally { button.disabled = false; }
}

$('invite-form').addEventListener('submit', async event => {
  event.preventDefault();
  const email = $('invite-email').value.trim();
  const button = event.submitter;
  button.disabled = true;
  $('next-step').hidden = true;
  try {
    state = await call('invite', { email, admin: $('invite-admin').checked });
    render();
    say(email + ' is invited.');
    $('note-text').textContent = 'Hi! I’ve set you up with Bob, my personal helper. Go to ' + state.address +
      ' and click “Sign in with Google” using ' + email + '.';
    $('next-step').hidden = false;
    $('invite-email').value = '';
    $('invite-admin').checked = false;
  } catch (error) { say(error.message, true); }
  finally { button.disabled = false; }
});

$('copy-note').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('note-text').textContent); say('Message copied. Paste it into a text or email to them.'); }
  catch { say('Select the message above and copy it.'); }
});

try { state = await call('people'); render(); }
catch (error) { say(error.message, true); }
