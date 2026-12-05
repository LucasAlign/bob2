const key = 'bob-work-v1';
export const workStates = ['Open', 'Waiting', 'Done'];

export function workStore(storage = localStorage) {
  function read() {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : { projects: [], tasks: [], activity: [] };
  }

  function write(state) { storage.setItem(key, JSON.stringify(state)); }

  function record(state, label, undo) {
    state.activity.unshift({ id: crypto.randomUUID(), label, at: new Date().toISOString(), undo });
    state.activity.length = Math.min(state.activity.length, 50);
  }

  function save(collection, values, next = []) {
    const state = read();
    const title = values.title.trim().slice(0, 160);
    if (!title) throw new Error('Enter a title.');
    const index = state[collection].findIndex(row => row.id === values.id);
    if (values.id && index === -1) throw new Error('This item is no longer available.');
    const prior = state[collection][index];
    if (values.revision && values.revision !== prior?.revision) throw new Error('This item changed. Reopen it to see the latest version.');
    const row = { ...prior, ...values, title, id: prior?.id ?? crypto.randomUUID(),
      revision: crypto.randomUUID(), updated: new Date().toISOString() };
    if (index < 0) state[collection].push(row);
    else state[collection][index] = row;
    const item = collection === 'tasks' ? 'task' : 'project';
    const action = !prior ? 'Added ' + item : row.state === 'Done' && prior.state !== 'Done' ?
      'Completed ' + item : 'Updated ' + item;
    record(state, action + ' · ' + title, { collection, id: row.id, revision: row.revision, prior });
    if (collection === 'projects') for (const title of next) {
      const task = { id: crypto.randomUUID(), revision: crypto.randomUUID(), title: title.slice(0, 160), project: row.id,
        state: 'Open', owner: '', due: '', notes: '', updated: row.updated };
      state.tasks.push(task);
      record(state, 'Added task · ' + task.title, { collection: 'tasks', id: task.id, revision: task.revision });
    }
    write(state);
    return row;
  }

  function undo(activityId) {
    const state = read();
    const entry = state.activity.find(row => row.id === activityId);
    const change = entry?.undo;
    if (!change) throw new Error('This action is no longer available to undo.');
    const index = state[change.collection].findIndex(row => row.id === change.id);
    const current = state[change.collection][index];
    if (current?.revision !== change.revision) throw new Error('This item has changed since then. Review the latest change.');
    if (change.collection === 'projects' && !change.prior && state.tasks.some(task => task.project === current.id)) {
      throw new Error('Move this project’s tasks before undoing its creation.');
    }
    if (change.prior) state[change.collection][index] = change.prior;
    else state[change.collection].splice(index, 1);
    delete entry.undo;
    record(state, 'Undid · ' + entry.label);
    write(state);
  }

  return { read, save, undo, log(label) { const state = read(); record(state, label); write(state); } };
}

export function localDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function plusDays(date, days) {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

export function actionsFor(state, grants, end, waiting = false) {
  const tasks = state.tasks.filter(task => waiting ? task.state === 'Waiting' :
    task.state === 'Open' && (!task.due || task.due <= end)).map(task => ({ ...task, kind: 'task' }));
  if (waiting) return tasks.sort(byDue);
  const milestones = state.projects.filter(project => project.state !== 'Done' && project.due && project.due <= end)
    .map(project => ({ ...project, kind: 'project' }));
  const deadlines = grants.filter(grant => !['Closed', 'Submitted'].includes(grant.stage) && grant.deadline && grant.deadline <= end)
    .map(grant => ({ ...grant, due: grant.deadline, kind: 'grant' }));
  return [...tasks, ...milestones, ...deadlines].sort(byDue);
}

function byDue(a, b) {
  return (a.due || '9999').localeCompare(b.due || '9999') || a.title.localeCompare(b.title);
}

export function matchesWork(query, fields) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const text = fields.filter(Boolean).join(' ').toLowerCase();
  return words.length > 0 && words.every(word => text.includes(word));
}
