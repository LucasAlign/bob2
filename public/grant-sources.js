const prefix = 'bob-grant-sources-v1:';
const stop = new Set('a an the of and or you your our for with what which how when why is are was were do does did has have to in on by about any can could would please describe list explain provide include information tell discuss detail details share'.split(' '));
const tokens = value => new Set((value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  .filter(word => word.length > 2 && !stop.has(word))
  .map(word => word.length > 4 ? word.replace(/(?:ies|s)$/, ending => ending === 'ies' ? 'y' : '') : word));

export function sourcesFor(organization, storage = localStorage) {
  try {
    const rows = JSON.parse(storage.getItem(prefix + organization));
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

function saveSources(organization, rows) {
  localStorage.setItem(prefix + organization, JSON.stringify(rows));
}

export function evidenceFor(sources, question) {
  // Historical material can describe past work. Current requests need this application's figures.
  if (/\b(?:this grant|this application|proposed|requested|requesting|will you|will the|plan to|signature|tax id|ein)\b/i.test(question)) return null;
  const query = tokens(question);
  if (!query.size) return null;
  let best;
  let bestScore = 0;
  for (const source of sources) {
    for (const passage of source.passages) {
      const words = tokens(passage.text);
      const matches = [...query].filter(word => words.has(word)).length;
      if (matches < Math.min(query.size, 2) || matches / query.size < 0.5) continue;
      const score = matches / (1 + words.size / 200);
      if (score <= bestScore) continue;
      bestScore = score;
      best = { text: passage.text, source: source.name + ' · ' + passage.location };
    }
  }
  return best;
}

export function grantSources($) {
  let selected = '';
  const list = $('grant-sources-list');
  const status = $('grant-source-status');
  const form = $('grant-sources-form');
  const fileInput = $('grant-source-file');
  const button = form.querySelector('button');

  function show(organization) {
    if (selected !== organization) {
      form.reset();
      status.textContent = '';
    }
    selected = organization;
    $('grant-library').hidden = !organization;
    const rows = organization ? sourcesFor(organization) : [];
    list.replaceChildren(...rows.map(source => {
      const item = document.createElement('li');
      const label = document.createElement('p');
      label.textContent = source.name + ' · ' + source.passages.length + ' searchable excerpts';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'quiet';
      remove.textContent = 'Remove source';
      remove.setAttribute('aria-label', 'Remove source ' + source.name);
      remove.addEventListener('click', () => {
        try {
          saveSources(organization, sourcesFor(organization).filter(entry => entry.id !== source.id));
          show(organization);
          status.textContent = 'Removed ' + source.name + '.';
        } catch { status.textContent = 'Bob could not remove this source.'; }
      });
      item.append(label, remove);
      return item;
    }));
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const organization = selected;
    const file = fileInput.files[0];
    if (!organization || !file || button.disabled) return;
    button.disabled = true;
    status.textContent = 'Reading ' + file.name + '…';
    try {
      const { readGrantDocument } = await import('./grant-document.js');
      const passages = await readGrantDocument(file);
      const rows = sourcesFor(organization);
      if (rows.length >= 12) throw new Error('Remove a source before adding another. Each organization can keep 12 sources.');
      saveSources(organization, [...rows, { id: crypto.randomUUID(), name: file.name.slice(0, 200), passages }]);
      if (selected === organization) {
        form.reset();
        show(organization);
        status.textContent = 'Added ' + file.name + '.';
      }
    } catch (error) {
      if (selected === organization) status.textContent = error.name === 'QuotaExceededError' ?
        'This browser is out of storage. Remove a source and try again.' : (error.message || 'Bob could not read this file.');
    } finally { button.disabled = false; }
  });
  return show;
}
