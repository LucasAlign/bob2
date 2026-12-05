const prefix = 'bob-grant-applications-v1:';

export function grantApplications(organization, storage = localStorage) {
  try {
    const rows = JSON.parse(storage.getItem(prefix + organization));
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

export function updateApplication(organization, id, edit, storage = localStorage) {
  const rows = grantApplications(organization, storage);
  const prior = rows.find(row => row.id === id);
  const saved = { ...edit(prior), id, updated: Date.now() };
  const next = prior ? rows.map(row => row.id === id ? saved : row) : [...rows, saved];
  storage.setItem(prefix + organization, JSON.stringify(next));
  return saved;
}

export function applicationUrl(value) {
  if (!value.trim()) return '';
  try {
    const url = new URL(value.trim());
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Report a friendly message below. */ }
  throw new Error('Enter an HTTPS application link.');
}

export function attachmentList(text, previous = []) {
  const names = [...new Set(text.split('\n').map(line => line.trim()).filter(Boolean))];
  return names.map(name => ({ name, ready: previous.find(item => item.name === name)?.ready ?? false }));
}

export function savePageProgress(organization, id, page, storage = localStorage) {
  if (!/^[a-f0-9]{64}$/.test(page?.key) || typeof page.site !== 'string' || typeof page.title !== 'string' ||
      !Array.isArray(page.values) || page.values.length > 100 ||
      page.values.some(entry => !Array.isArray(entry) || !Number.isInteger(entry[0]) || entry[0] < 0 || entry[0] >= 100 ||
        typeof entry[1] !== 'string' || entry[1].length > 3000)) throw new Error('Invalid page progress.');
  return updateApplication(organization, id, prior => {
    if (!prior) throw new Error('This grant is no longer available.');
    const earlier = prior.pages?.find(row => row.key === page.key);
    const values = [...new Map([...(earlier?.values ?? []), ...page.values])];
    const checkpoint = { key: page.key, site: page.site.slice(0, 255), title: page.title.slice(0, 160), values };
    const pages = [...(prior.pages ?? []).filter(row => row.key !== page.key), checkpoint].slice(-30);
    return { ...prior, pages };
  }, storage);
}
