// Files and emails Bob found or opened lately, kept in this browser so the Recent panel can offer them
// again with one tap. Only titles and the ids needed to reopen them are kept, never file contents.

const key = 'bob-recent-v1';
const limit = 12;

export function recentItems(storage = globalThis.localStorage) {
  try {
    const rows = JSON.parse(storage.getItem(key));
    return Array.isArray(rows) ? rows.filter(row => typeof row?.title === 'string' && row.title) : [];
  } catch { return []; }
}

// Adds an item to the top of the list (or moves it there if it is already listed).
export function rememberRecent(item, storage = globalThis.localStorage) {
  if (!item?.title) return;
  const entry = {
    source: ['email', 'drive'].includes(item.source) ? item.source : 'file',
    kind: item.kind || (item.source === 'email' ? 'email' : 'file'),
    title: String(item.title).slice(0, 200),
    id: item.source === 'email' ? item.id : undefined,
    url: item.source === 'drive' && /^https:\/\//.test(item.url ?? '') ? item.url : undefined,
    detail: String(item.source === 'email' ? item.detail ?? '' : item.folder ?? '').slice(0, 120),
    demo: item.demo === true || undefined,
    at: Date.now(),
  };
  const same = row => row.source === entry.source && (entry.id ? row.id === entry.id : row.title === entry.title);
  const rows = [entry, ...recentItems(storage).filter(row => !same(row))].slice(0, limit);
  try { storage.setItem(key, JSON.stringify(rows)); } catch { return; }
  globalThis.dispatchEvent?.(new Event('bob:recent'));
}

export function clearRecent(storage = globalThis.localStorage) {
  storage.removeItem(key);
}
