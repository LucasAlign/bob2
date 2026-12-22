// The admin's log of what people ask Bob. Everything shown is what someone typed or said, so it only ever goes in as text.
const $ = id => document.getElementById(id);
const labels = {
  answered: ['Handled', ''],
  cant: ['Bob can’t do this yet', 'bad'],
  lost: ['Bob didn’t understand', 'bad'],
  disliked: ['They said it missed', 'bad'],
  failed: ['Something went wrong', 'bad'],
  stopped: ['Never finished', 'bad'],
  unsure: ['Bob wasn’t sure', 'maybe'],
  nothing: ['Found nothing', 'maybe'],
  setup: ['Something wasn’t connected', 'maybe'],
  working: ['Working on it', ''],
};
const page = 50;
let requests = [];
let shown = page;

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}
const when = time => new Date(time).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function renderMissing() {
  const groups = new Map();
  for (const row of requests) {
    if (!row.missing) continue;
    const key = row.missing.toLowerCase().replace(/[.!]+$/, '');
    const group = groups.get(key) ?? { name: row.missing.replace(/[.!]+$/, ''), rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const sorted = [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || b.rows[0].created - a.rows[0].created);
  $('missing').replaceChildren(...sorted.map(({ name, rows }) => {
    const item = make('li');
    item.append(make('strong', name[0].toUpperCase() + name.slice(1)),
      make('span', (rows.length === 1 ? 'Asked once' : 'Asked ' + rows.length + ' times') + ', last on ' + when(rows[0].created) + '. For example: “' + rows[0].text + '”'));
    return item;
  }));
  $('missing').hidden = !sorted.length;
  $('missing-empty').hidden = sorted.length > 0;
}

function render() {
  const rows = requests.filter(row => (!$('who').value || row.who === $('who').value) && ($('show').value === 'all' || labels[row.outcome]?.[1]));
  $('count').textContent = !requests.length ? 'Nobody has asked Bob anything since this log was turned on.' :
    !rows.length ? 'Nothing here.' : rows.length === 1 ? '1 request' : rows.length + ' requests';
  $('requests').replaceChildren(...rows.slice(0, shown).map(row => {
    const [label, tone] = labels[row.outcome] ?? labels.answered;
    const item = make('li');
    const detail = make('span', row.name + ' · ' + when(row.created) + (row.photo ? ' · with a photo' : ''), 'detail');
    item.append(make('p', row.text), make('span', label, 'badge ' + (tone || 'fine')), detail);
    return item;
  }));
  $('more').hidden = rows.length <= shown;
}

for (const id of ['show', 'who']) $(id).addEventListener('change', () => { shown = page; render(); });
$('more').addEventListener('click', () => { shown += page; render(); });

try {
  const response = await fetch('/api/admin/requests');
  if (response.status === 401 || response.status === 403) location.assign('/');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  requests = data.requests;
  const people = new Map(requests.map(row => [row.who, row.name]));
  $('who').append(...[...people].sort((a, b) => a[1].localeCompare(b[1])).map(([who, name]) => new Option(name, who)));
  $('kept').textContent = 'Requests are deleted after ' + data.keepDays + ' days. Passwords, long numbers, and email addresses are hidden when Bob spots them. ' +
    'Bob’s answers, photos, and what’s in people’s email and files aren’t in this log. Everyone is told on their home screen that you can see their requests.';
  renderMissing();
  render();
} catch (error) { $('count').textContent = error.message || 'Bob couldn’t load the log. Please try again.'; $('count').className = 'error'; }
