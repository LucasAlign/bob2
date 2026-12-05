const keys = { notes: 'bob-notes-v1', workflows: 'bob-workflows-v1' };

export function libraryRows(view) {
  try { return JSON.parse(localStorage.getItem(keys[view])) ?? []; }
  catch { return []; }
}

function button(title, run) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'quiet';
  node.textContent = title;
  node.addEventListener('click', run);
  return node;
}

export function workLibrary($, openView, startProject) {
  function edit(view, row = {}) {
    $(view + '-id').value = row.id ?? '';
    $(view + '-title').value = row.title ?? '';
    $(view + '-text').value = row.text ?? '';
    $(view + '-status').textContent = '';
  }

  function render(view) {
    $(view + '-list').replaceChildren(...libraryRows(view).map(row => {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = row.title;
      item.append(title, button('Edit', () => { edit(view, row); $(view + '-title').focus(); }));
      if (view === 'workflows') item.append(button('Run', () => startProject(row)));
      return item;
    }));
  }

  for (const view of Object.keys(keys)) {
    $(view + '-new').addEventListener('click', () => { edit(view); $(view + '-title').focus(); });
    $(view + '-form').addEventListener('submit', event => {
      event.preventDefault();
      const title = $(view + '-title').value.trim();
      const text = $(view + '-text').value.trim();
      if (!title || !text) return;
      if (view === 'workflows' && text.split('\n').filter(line => line.trim()).length > 25) {
        $(view + '-status').textContent = 'Use up to 25 steps in a workflow.';
        return;
      }
      const rows = libraryRows(view);
      const id = $(view + '-id').value || crypto.randomUUID();
      if (view === 'workflows' && rows.some(row => row.id !== id && row.title.toLowerCase() === title.toLowerCase())) {
        $(view + '-status').textContent = 'Choose a different workflow name.';
        return;
      }
      const row = { id, title, text, updated: Date.now() };
      try {
        localStorage.setItem(keys[view], JSON.stringify([row, ...rows.filter(old => old.id !== id)]));
        render(view);
        edit(view, row);
        $(view + '-status').textContent = 'Saved.';
      } catch (error) { $(view + '-status').textContent = error.message; }
    });
  }

  return {
    show(view) { if (keys[view]) render(view); },
    note(row) { openView('notes'); edit('notes', row); $('notes-title').focus(); },
    run(name) {
      openView('workflows');
      const workflow = libraryRows('workflows').find(row => row.title.toLowerCase() === name.toLowerCase());
      if (workflow) startProject(workflow);
      else $('workflows-status').textContent = 'Choose a saved workflow or create one first.';
    },
  };
}
