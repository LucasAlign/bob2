// Conversation turns and personal facts that give Bob context between requests.
// Turns live in sessionStorage (one conversation per tab); facts live in localStorage
// and travel with linked workspaces.

const factKey = 'bob-facts-v1';
const turnKey = 'bob-conversation-v1';
const maxFacts = 60;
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

export function rememberFact(text, storage = localStorage) {
  const value = sentence(String(text ?? '').replace(/\s+/g, ' ').slice(0, 300));
  if (!value) return null;
  const entry = { id: crypto.randomUUID(), text: value, saved: new Date().toISOString() };
  const rows = facts(storage).filter(row => normalize(row.text) !== normalize(value));
  storage.setItem(factKey, JSON.stringify([...rows, entry].slice(-maxFacts)));
  return entry;
}

export function forgetFact(id, storage = localStorage) {
  storage.setItem(factKey, JSON.stringify(facts(storage).filter(row => row.id !== id)));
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
}

export function clearConversation(storage = sessionStorage) {
  storage.removeItem(turnKey);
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
