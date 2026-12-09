// Conversation turns and personal facts that give Bob context between requests.
// The server keeps the real copy in the person's own database: one ongoing conversation that Bob
// never forgets, and what it has learned about them by topic. The browser keeps a quick local copy
// (turns in sessionStorage, facts in localStorage) so everything stays fast and works offline.

const factKey = 'bob-facts-v1';
const turnKey = 'bob-conversation-v1';
const threadKey = 'bob-thread-v1';
const maxFacts = 400;
const maxTurns = 12;
const normalize = value => value.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');

function read(storage, key) {
  try {
    const rows = JSON.parse(storage.getItem(key));
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

export function facts(storage = localStorage) {
  return read(storage, factKey).filter(row => typeof row?.id === 'string' && typeof row.text === 'string');
}

// Sends a change to the person's database. Failures are quiet; the next sync catches up.
function tell(path, data) {
  if (typeof location === 'undefined') return Promise.resolve(null);
  return fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
    .then(response => response.ok ? response.json() : null).catch(() => null);
}

export function rememberFact(text, storage = localStorage, { topic, source = 'told' } = {}) {
  const value = sentence(String(text ?? '').replace(/\s+/g, ' ').slice(0, 300));
  if (!value) return null;
  const entry = { id: crypto.randomUUID(), text: value, saved: new Date().toISOString(), topic, source };
  const rows = facts(storage).filter(row => normalize(row.text) !== normalize(value));
  storage.setItem(factKey, JSON.stringify([...rows, entry].slice(-maxFacts)));
  tell('memory/save', { id: entry.id, text: value, topic, source }).then(result => {
    if (result?.memory) cacheFact(result.memory, storage, entry.id);
  });
  return entry;
}

// Adds or refreshes one fact in the local copy (for example one the server learned during a reply).
export function cacheFact(memory, storage = localStorage, replacing) {
  const entry = { id: memory.id, text: memory.text, saved: new Date(memory.created ?? Date.now()).toISOString(), topic: memory.topic, source: memory.source };
  const rows = facts(storage).filter(row => row.id !== memory.id && row.id !== replacing);
  storage.setItem(factKey, JSON.stringify([...rows, entry].slice(-maxFacts)));
  return entry;
}

export function forgetFact(id, storage = localStorage) {
  storage.setItem(factKey, JSON.stringify(facts(storage).filter(row => row.id !== id)));
  tell('memory/forget', { id });
}

export function updateFact(id, changes, storage = localStorage) {
  storage.setItem(factKey, JSON.stringify(facts(storage).map(row => row.id === id ? { ...row, ...changes } : row)));
  return tell('memory/update', { id, ...changes });
}

export async function forgetEverything(storage = localStorage, session = sessionStorage) {
  const result = await tell('memory/forget-all', { confirm: 'forget everything' });
  if (!result?.forgotten) throw new Error('Bob could not forget everything just now. Try again.');
  storage.removeItem(factKey);
  session.removeItem(turnKey);
  session.removeItem(threadKey);
}

// Loads the person's memory and conversation from their database. Facts that only exist in this
// browser (from before Bob kept them on the server) are moved up once.
export async function syncCompanion(storage = localStorage, session = sessionStorage) {
  let data;
  try {
    const response = await fetch('/api/companion');
    if (!response.ok) return false;
    data = await response.json();
  } catch { return false; }
  const known = new Set(data.memories.map(row => normalize(row.text)));
  const onlyHere = facts(storage).filter(row => !known.has(normalize(row.text)));
  const uploaded = await Promise.all(onlyHere.map(row => tell('memory/save', { id: row.id, text: row.text, topic: row.topic, source: row.source ?? 'told' })));
  const memories = [...data.memories, ...uploaded.map(result => result?.memory).filter(Boolean)];
  storage.setItem(factKey, JSON.stringify(memories.map(row => ({
    id: row.id, text: row.text, saved: new Date(row.created).toISOString(), topic: row.topic, source: row.source,
  }))));
  const turns = data.turns.map(({ role, text }) => ({ role, text }));
  session.setItem(turnKey, JSON.stringify(turns.slice(-maxTurns)));
  session.setItem(threadKey, JSON.stringify(data.turns.slice(-40)));
  return true;
}

// The longer conversation shown on the home screen, with times.
export function thread(session = sessionStorage) {
  return read(session, threadKey).filter(row => ['user', 'assistant'].includes(row?.role) && typeof row.text === 'string');
}

// Finds the saved fact that best matches what the user asked Bob to forget.
export function matchFact(request, storage = localStorage) {
  const wanted = normalize(request).replace(/^(?:that|about)\s+/, '');
  if (!wanted) return null;
  const rows = facts(storage);
  const words = wanted.split(' ');
  const has = (text, word) => new RegExp('(?:^|[^\\p{L}\\p{N}])' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^\\p{L}\\p{N}])', 'u').test(text);
  return rows.find(row => normalize(row.text) === wanted) ??
    rows.findLast(row => words.every(word => has(normalize(row.text), word))) ?? null;
}

export function userName(rows) {
  for (const row of [...rows].reverse()) {
    const name = row.text.match(/^(?:my name is|call me|i(?:'|’)m called)\s+([\p{L}' -]{1,40}?)\.?$/iu)?.[1];
    if (name) return name.trim();
  }
  return '';
}

export function conversation(storage = sessionStorage) {
  return read(storage, turnKey).filter(row => ['user', 'assistant'].includes(row?.role) && typeof row.text === 'string');
}

export function recordTurn(role, text, storage = sessionStorage) {
  const value = String(text ?? '').trim().slice(0, 1000);
  if (!value) return;
  storage.setItem(turnKey, JSON.stringify([...conversation(storage), { role, text: value }].slice(-maxTurns)));
  storage.setItem(threadKey, JSON.stringify([...thread(storage), { role, text: value, created: Date.now() }].slice(-40)));
  if (storage === globalThis.sessionStorage) tell('companion/turn', { role, text: value });
}

export function clearConversation(storage = sessionStorage) {
  storage.removeItem(turnKey);
  storage.removeItem(threadKey);
  if (storage === globalThis.sessionStorage) tell('companion/clear', {});
}

// "Remember that my sister is Jo" or "My name is Bryant" become a saved fact.
export function factFrom(request) {
  const phrase = request.trim().replace(/^(?:hey bob[, ]+)?(?:please |bob,? )?/i, '');
  if (/^remember (?:to|this answer)\b/i.test(phrase)) return '';
  const told = phrase.match(/^(?:remember|note|keep in mind)(?: that)?[:,]?\s+(.+)$/is)?.[1] ??
    phrase.match(/^((?:my name is|call me)\s+.+)$/i)?.[1];
  return told ? sentence(told.replace(/^call me\s+/i, 'Call me ')) : '';
}

function sentence(text) {
  const value = text.trim().replace(/[.!]+$/, '');
  return value ? value[0].toUpperCase() + value.slice(1) : '';
}

const generic = new Set(['info', 'hello', 'hi', 'admin', 'support', 'team', 'contact', 'sales', 'office', 'noreply',
  'no-reply', 'mail', 'help', 'billing', 'accounts', 'jobs', 'careers', 'press', 'media', 'grants', 'service']);

// Turns dictated notes such as "i can make it" into a short, readable email without a model.
export function draftEmail({ recipient = '', subject = '', body = '', name = '' }) {
  let text = body.trim().replace(/\bi\b/g, 'I').replace(/\bi'(m|ll|ve|d)\b/gi, "I'$1");
  if (!text) return { subject: sentence(subject), body: '' };
  text = text[0].toUpperCase() + text.slice(1);
  if (!/[.!?]$/.test(text)) text += '.';
  if (!/^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b/i.test(text)) {
    const local = recipient.split('@')[0]?.split(/[._-]/)[0] ?? '';
    const greet = /^[a-z]{2,20}$/i.test(local) && !generic.has(local.toLowerCase()) ?
      local[0].toUpperCase() + local.slice(1).toLowerCase() : '';
    text = (greet ? 'Hi ' + greet + ',' : 'Hi,') + '\n\n' + text;
  }
  if (!/\n\s*(?:thanks|thank you|best|cheers|regards|sincerely)\b[^\n]*(?:\n.*)?$/i.test(text)) {
    text += '\n\nThanks' + (name ? ',\n' + name : '');
  }
  return { subject: sentence(subject), body: text };
}

function parsed(storage, key, fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function grantRows(storage) {
  const rows = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith('bob-grant-applications-v1:')) continue;
    const list = parsed(storage, key, []);
    if (Array.isArray(list)) rows.push(...list.filter(row => typeof row?.title === 'string' && !['Submitted', 'Closed'].includes(row.stage)));
  }
  return rows;
}

// A compact view of saved work that Bob's agent can reason over.
export function workSnapshot(storage = localStorage) {
  const work = parsed(storage, 'bob-work-v1', {});
  const tasks = (Array.isArray(work.tasks) ? work.tasks : []).filter(task => task?.state !== 'Done')
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999')).slice(0, 40)
    .map(task => ({ title: task.title, due: task.due || '', state: task.state || 'Open', owner: task.owner || '' }));
  const projects = (Array.isArray(work.projects) ? work.projects : []).filter(row => row?.state !== 'Done').slice(-20).map(row => row.title);
  const notes = parsed(storage, 'bob-notes-v1', []);
  return {
    tasks, projects,
    notes: (Array.isArray(notes) ? notes : []).slice(-15).map(note => ({ title: note.title, text: note.text })),
    grants: grantRows(storage).slice(0, 15).map(row => ({ title: row.title, deadline: row.deadline || '' })),
  };
}

const localDay = date => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

// Looks ahead without a model: overdue and due tasks, waiting items, and close grant deadlines.
export function localHeadsUp(storage = localStorage, now = new Date()) {
  const today = localDay(now);
  const week = localDay(new Date(now.getTime() + 7 * 86400000));
  const { tasks, grants } = workSnapshot(storage);
  const overdue = tasks.filter(task => task.due && task.due < today);
  const due = tasks.filter(task => task.due === today);
  const waiting = tasks.filter(task => task.state === 'Waiting');
  const closing = grants.filter(grant => grant.deadline && grant.deadline >= today && grant.deadline <= week);
  const lines = [];
  const suggestions = [];
  const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  if (overdue.length) lines.push(count(overdue.length, 'task') + ' overdue, starting with “' + overdue[0].title + '”.');
  if (due.length) lines.push(count(due.length, 'task') + ' due today.');
  if (closing.length) lines.push('“' + closing[0].title + '” is due ' + closing[0].deadline + '.');
  if (waiting.length) lines.push('You’re waiting on ' + count(waiting.length, 'item') + '.');
  if (overdue.length || due.length) suggestions.push('What needs my attention today?');
  if (closing.length) suggestions.push('Check grant deadlines and attachments');
  if (waiting.length) suggestions.push('Who am I waiting on?');
  return { lines: lines.slice(0, 3), suggestions: suggestions.slice(0, 3) };
}
