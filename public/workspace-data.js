const keys = new Set(['bob-work-v1', 'bob-organizations-v1', 'bob-notes-v1', 'bob-workflows-v1', 'bob-learned-phrases-v1', 'bob-facts-v1']);
const records = (rows, check) => Array.isArray(rows) &&
  rows.every(row => row && typeof row.id === 'string' && check(row));
const title = row => typeof row.title === 'string';

export function workspaceKey(key) {
  return keys.has(key) || /^bob-grant-(?:applications|sources)-v1:[0-9a-f-]{36}$/i.test(key);
}

export function validSnapshot(data) {
  if (!data || Object.getPrototypeOf(data) !== Object.prototype) return false;
  if (Object.keys(data).length > 250) return false;
  return Object.entries(data).every(([key, value]) => {
    if (!workspaceKey(key)) return false;
    switch (key) {
      case 'bob-work-v1': return value && records(value.projects, title) && records(value.tasks, title) &&
        records(value.activity, row => typeof row.label === 'string');
      case 'bob-organizations-v1': return records(value, row => typeof row.facts?.name === 'string' && Array.isArray(row.answers));
      case 'bob-learned-phrases-v1': return Array.isArray(value) && value.every(row =>
        typeof row?.phrase === 'string' && typeof row.meaning === 'string' &&
        (row.organization == null || typeof row.organization === 'string'));
      case 'bob-facts-v1': return records(value, row => typeof row.text === 'string');
      case 'bob-notes-v1':
      case 'bob-workflows-v1': return records(value, row => title(row) && typeof row.text === 'string');
    }
    if (key.startsWith('bob-grant-applications')) return records(value, row => title(row) &&
      Array.isArray(row.attachments) && (row.link == null || row.link === '' || /^https:\/\//i.test(row.link)));
    return records(value, row => typeof row.name === 'string' && Array.isArray(row.passages) &&
      row.passages.every(passage => typeof passage?.text === 'string' && typeof passage.location === 'string'));
  });
}

export function takeSnapshot(storage = localStorage) {
  const pairs = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(workspaceKey).sort();
  return Object.fromEntries(pairs.map(key => [key, JSON.parse(storage.getItem(key))]));
}

export function restoreSnapshot(snapshot, storage = localStorage) {
  if (!validSnapshot(snapshot)) throw new Error('Bob could not read this workspace.');
  const previous = takeSnapshot(storage);
  const write = data => {
    for (const key of new Set([...Object.keys(previous), ...Object.keys(snapshot)])) storage.removeItem(key);
    for (const [key, value] of Object.entries(data)) storage.setItem(key, JSON.stringify(value));
  };
  try { write(snapshot); }
  catch (error) { write(previous); throw error; }
}

export function syncDirection({ local, remote, base, revision }) {
  if (local === remote) return 'same';
  if (!base) return local === '{}' ? 'pull' : 'conflict';
  if (local === base.local) return 'pull';
  if (revision === base.revision) return 'push';
  return 'conflict';
}
