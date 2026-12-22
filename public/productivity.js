import { organizations } from './grants.js';
import { grantApplications } from './grant-application-store.js';
import { actionsFor, localDate, matchesWork, plusDays } from './productivity-store.js';
import { libraryRows } from './work-library.js';

const dateText = day => day ? new Date(day + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function action(label, run) {
  const button = element('button', label);
  button.type = 'button';
  button.className = 'quiet';
  button.addEventListener('click', run);
  return button;
}

function item(title, detail, ...buttons) {
  const row = element('li');
  const copy = element('div');
  copy.append(element('strong', title));
  if (detail) {
    const description = element('p', detail);
    description.className = 'muted';
    copy.append(description);
  }
  row.append(copy, ...buttons);
  return row;
}

function grantRows() {
  return organizations().flatMap(profile => grantApplications(profile.id).map(row => ({
    ...row, organization: profile.id, organizationName: profile.facts.name, kind: 'grant',
  })));
}

export function productivityTools({ $, api, openView, openGrant, openNote, findFiles, savedWork, store, calendar }) {
  let period = 'today';
  let agendaRequest = 0;
  let searchRequest = 0;
  let inboxRequest = 0;
  let editing;
  let mode;
  const dialog = $('work-editor');
  const projectFilter = $('task-project-filter');
  const stateFilter = $('task-state-filter');

  function edit(kind, row = {}) {
    mode = kind;
    editing = row;
    const task = kind === 'task';
    const projects = store.read().projects;
    $('work-editor-title').textContent = (row.id ? 'Edit ' : task ? 'Add ' : 'New ') + kind;
    $('work-project-label').hidden = !task;
    $('work-next-label').hidden = task;
    $('work-project').replaceChildren(new Option('No project', ''),
      ...projects.map(project => new Option(project.title, project.id)));
    $('work-project').value = row.project ?? '';
    $('work-title').value = row.title ?? '';
    $('work-owner').value = row.owner ?? '';
    $('work-due').value = row.due ?? '';
    $('work-state').value = row.state ?? 'Open';
    $('work-notes').value = row.notes ?? '';
    $('work-next').value = row.steps ?? (row.notes && !row.id && !task ? row.notes.split('\n')
      .flatMap(line => line.match(/^\s*(?:action(?: item)?\s*:\s*|[-*•]\s+|\d+[.)]\s+)(.+)$/i)?.[1] ?? [])
      .slice(0, 25).join('\n').slice(0, 3000) : '');
    $('work-edit-status').textContent = '';
    dialog.showModal();
    $('work-title').focus();
  }

  function list(id, rows, empty) {
    $(id).replaceChildren(...(rows.length ? rows : [element('li', empty)]));
  }

  function workItem(row, today = localDate()) {
    const type = row.kind;
    const due = row.due || row.deadline;
    const state = row.state === 'Waiting' ? 'Waiting' : row.state !== 'Open' ? row.state : '';
    const detail = [type === 'grant' ? row.organizationName : type === 'project' ? 'Project' : 'Task',
      row.owner, state, row.stage,
      due && ((due < today && row.state !== 'Done' && !['Submitted', 'Closed'].includes(row.stage) ? 'Overdue ' : 'Due ') + dateText(due))]
      .filter(Boolean).join(' · ');
    const open = action(type === 'grant' ? 'Open grant' : 'Open', () => {
      if (type === 'grant') openGrant(row.organization, row.id);
      else edit(type, row);
    });
    if (type !== 'project') return item(row.title, detail, open);
    return item(row.title, detail, open, action('View tasks', () => {
      openView('projects');
      projectFilter.value = row.id;
      renderProjects();
      projectFilter.focus();
    }));
  }

  function renderProjects() {
    const state = store.read();
    const previous = projectFilter.value;
    projectFilter.replaceChildren(new Option('All projects', ''), new Option('No project', 'unassigned'),
      ...state.projects.map(project => new Option(project.title, project.id)));
    projectFilter.value = [...projectFilter.options].some(option => option.value === previous) ? previous : '';
    list('project-list', state.projects.map(project => workItem({ ...project, kind: 'project' })), 'Add a project to collect tasks and notes.');
    const tasks = state.tasks.filter(task => (!stateFilter.value || task.state === stateFilter.value) &&
      (!projectFilter.value || (task.project || 'unassigned') === projectFilter.value));
    list('task-list', tasks.map(task => workItem({ ...task, kind: 'task' })), 'No tasks match this view.');
    list('project-grants', grantRows().map(grant => workItem(grant)), 'Tracked grants appear here.');
  }

  function workActions(which = period) {
    return actionsFor(store.read(), grantRows(), localDate(which === 'week' ? plusDays(new Date(), 6) : new Date()), which === 'waiting');
  }

  function renderToday() {
    const rows = workActions();
    const waiting = period === 'waiting';
    $('today-title').textContent = waiting ? 'Waiting on someone' : period === 'week' ? 'Next 7 days' : 'Today';
    $('today-actions-title').textContent = waiting ? 'Waiting tasks' : 'Next actions';
    $('today-day').setAttribute('aria-pressed', String(period === 'today'));
    $('today-week').setAttribute('aria-pressed', String(period === 'week'));
    $('today-waiting').setAttribute('aria-pressed', String(waiting));
    $('today-calendar-section').hidden = waiting;
    $('today-drafts-section').hidden = waiting;
    $('today-waiting-section').hidden = waiting;
    list('today-actions', rows.map(row => workItem(row)), waiting ? 'No tasks are marked waiting.' : 'No open tasks or deadlines for this period.');
    if (!waiting) {
      list('today-waiting-list', workActions('waiting').map(row => workItem(row)), 'No tasks are marked waiting.');
      list('today-drafts', savedWork().slice(0, 5).map(row => item(row.title, row.status === 'saved' ? 'Saved for review' : 'Needs verification',
        action('Saved work', () => openView('saved')))), 'Drafts you save with Bob appear here.');
    }
    return rows;
  }

  async function loadAgenda() {
    const request = ++agendaRequest;
    if (period === 'waiting') return [];
    $('today-calendar-status').textContent = 'Checking your calendar…';
    $('today-calendar').replaceChildren();
    try {
      const { events, demo } = await api('brief', { timeZone: zone(), period, demo: $('demo').checked });
      if (request !== agendaRequest) return [];
      $('today-calendar-status').textContent = demo ? 'Demo calendar' : 'From your calendar';
      list('today-calendar', events.map(event => item(event.title, event.date ? dateText(event.date) + ' · All day' :
        new Date(event.dateTime).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }))),
      'No events in this period.');
      return events;
    } catch (error) {
      if (request === agendaRequest) $('today-calendar-status').textContent = error.message;
      return [];
    }
  }

  function renderActivity() {
    $('calendar-undo').hidden = !calendar.canUndoMove();
    list('work-activity', store.read().activity.map(entry => item(entry.label, new Date(entry.at).toLocaleString(),
      ...(entry.undo ? [action('Undo', () => {
        try { store.undo(entry.id); renderActivity(); $('work-activity-status').textContent = 'Change undone.'; }
        catch (error) { $('work-activity-status').textContent = error.message; }
      })] : []))), 'Saved changes will appear here.');
  }

  async function connected(query, inbox = false, provider) {
    const id = inbox ? ++inboxRequest : ++searchRequest;
    const base = inbox ? 'today-mail' : 'work-connected';
    $(inbox ? 'today-mail-section' : 'work-connected').hidden = false;
    $(base + '-status').textContent = inbox ? 'Checking your email…' : 'Searching connected apps…';
    $(base + '-results').replaceChildren();
    try {
      const { sources } = await api('connected-search', { query, inbox, provider });
      if (id !== (inbox ? inboxRequest : searchRequest)) return;
      const rows = [];
      const messages = [];
      for (const [name, source] of Object.entries(sources)) {
        const label = name === 'mail' ? 'email' : 'Google Drive';
        if (source.error) messages.push(source.error);
        else if (!source.connected) messages.push('Connect ' + label + ' search in Connections.');
        else if (!source.items.length) messages.push('No matches in ' + label + '.');
        for (const row of source.items ?? []) {
          // Yahoo, iCloud, and other mailboxes have no web address for one email, so there is no link.
          const place = row.mailbox ?? (name === 'mail' ? 'Gmail' : label);
          const open = row.url ? element('a', 'Open in ' + (row.url.startsWith('https://mail.google.com/') ? 'Gmail' : row.mailbox ? 'Outlook' : place)) : null;
          if (open) {
            open.href = row.url;
            open.target = '_blank';
            open.rel = 'noopener noreferrer';
          }
          const when = row.date ? new Date(row.date).toLocaleDateString() : '';
          const addTask = name === 'mail' ? [action('Track follow-up', () =>
            edit('task', { title: ('Follow up · ' + row.title).slice(0, 160), notes: row.url ?? '' }))] : [];
          rows.push(item(row.title, [place, row.detail, when].filter(Boolean).join(' · '), ...(open ? [open] : []), ...addTask));
        }
      }
      $(base + '-status').textContent = messages.join(' ');
      list(base + '-results', rows, 'No connected results to show.');
    } catch (error) {
      if (id === (inbox ? inboxRequest : searchRequest)) $(base + '-status').textContent = error.message;
    }
  }

  function matchingWork(provider) {
    const query = $('work-query').value.trim();
    const state = store.read();
    const rows = [
      ...state.projects.map(row => ({ ...row, kind: 'project' })),
      ...state.tasks.map(row => ({ ...row, kind: 'task' })),
      ...grantRows(),
      ...libraryRows('notes').map(row => ({ ...row, kind: 'note' })),
      ...savedWork().map(row => ({ ...row, kind: 'draft' })),
    ].filter(row => matchesWork(query, [row.title, row.text, row.notes, row.owner, row.organizationName,
      row.preview?.subject, row.preview?.body, row.questions, ...(row.attachments ?? []).map(attachment => attachment.name)]));
    $('work-search-status').textContent = query ? rows.length + ' matching items.' : 'Enter something to look for.';
    $('work-search-files').hidden = !query;
    list('work-search-results', rows.map(row => {
      if (row.kind === 'draft') return item(row.title, 'Saved draft or follow-up', action('Saved work', () => openView('saved')));
      if (row.kind === 'note') return item(row.title, 'Note', action('Open note', () => openNote(row)));
      return workItem(row);
    }), query ? 'No matching work in Bob.' : '');
    if (query) connected(query, false, provider);
  }

  function draftUpdate() {
    const state = store.read();
    const start = localDate(plusDays(new Date(), -6));
    const finished = [...state.projects, ...state.tasks].filter(row => row.state === 'Done' && localDate(new Date(row.updated)) >= start);
    const groups = [['Completed', finished], ['Coming up', workActions('week')], ['Waiting on', workActions('waiting')]]
      .map(([label, rows]) => label + '\n' + (rows.map(row => '• ' + row.title +
        (row.owner ? ' (' + row.owner + ')' : '') + (row.due ? ' · ' + dateText(row.due) : '')).join('\n') || '• None recorded'));
    $('weekly-update').hidden = false;
    $('weekly-update-text').value = 'Weekly update\n\n' + groups.join('\n\n');
    $('weekly-update-status').textContent = '';
    $('weekly-update-text').focus();
  }

  async function undoCalendar() {
    const status = $('work-activity-status');
    try { status.textContent = await calendar.undoMove(); }
    catch (error) { status.textContent = error.message; }
    renderActivity();
  }

  $('work-close').addEventListener('click', () => dialog.close());
  $('work-editor-form').addEventListener('submit', event => {
    event.preventDefault();
    const task = mode === 'task';
    const next = task ? [] : $('work-next').value.split('\n').map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
    if (next.length > 25) { $('work-edit-status').textContent = 'Add up to 25 next actions at a time.'; return; }
    try {
      store.save(task ? 'tasks' : 'projects', {
        id: editing.id, revision: editing.revision, title: $('work-title').value, state: $('work-state').value,
        owner: $('work-owner').value.trim(), due: $('work-due').value, notes: $('work-notes').value.trim(),
        ...(task ? { project: $('work-project').value } : {}),
      }, next);
      dialog.close();
      renderToday();
      renderProjects();
      if (!$('work-search').hidden) matchingWork();
    } catch (error) { $('work-edit-status').textContent = error.message; }
  });
  $('today-add').addEventListener('click', () => edit('task'));
  $('task-add').addEventListener('click', () =>
    edit('task', { project: projectFilter.value === 'unassigned' ? '' : projectFilter.value }));
  $('project-add').addEventListener('click', () => edit('project'));
  for (const select of [projectFilter, stateFilter]) select.addEventListener('change', renderProjects);
  for (const [id, which] of [['today-day', 'today'], ['today-week', 'week'], ['today-waiting', 'waiting']]) {
    $(id).addEventListener('click', () => { period = which; renderToday(); loadAgenda(); });
  }
  $('today-update').addEventListener('click', draftUpdate);
  $('today-inbox').addEventListener('click', () => connected('', true));
  $('weekly-update-copy').addEventListener('click', async () => {
    const draft = $('weekly-update-text');
    try { await navigator.clipboard.writeText(draft.value); $('weekly-update-status').textContent = 'Update copied.'; }
    catch { draft.select(); $('weekly-update-status').textContent = 'The update is selected for you to copy.'; }
  });
  $('work-search-form').addEventListener('submit', event => { event.preventDefault(); matchingWork(); });
  $('work-search-files').addEventListener('click', () => findFiles($('work-query').value.trim()));
  $('calendar-undo').addEventListener('click', undoCalendar);

  return {
    startProject(template) { openView('projects'); edit('project', { title: template.title, steps: template.text }); },
    show(view) {
      if (view === 'today') { renderToday(); return loadAgenda(); }
      if (view === 'projects') renderProjects();
      if (view === 'activity') renderActivity();
    },
    refreshDrafts() { if (!$('today').hidden) renderToday(); },
    async run(intent, speak) {
      if (intent.action === 'today') {
        period = intent.period;
        const events = await openView('today');
        const rows = workActions();
        if (speak) speak(rows.length + ' next actions. ' + rows.slice(0, 3).map(row => row.title + '.').join(' ') +
          (period === 'waiting' ? '' : ' ' + (events?.length ?? 0) + ' calendar events.'));
      } else if (intent.action === 'first') {
        const first = workActions()[0];
        if (first?.kind === 'grant') openGrant(first.organization, first.id);
        else if (first) { openView(first.kind === 'project' ? 'projects' : 'today'); edit(first.kind, first); }
        else openView('today');
      } else if (intent.action === 'weekly-update') {
        openView('today');
        draftUpdate();
      } else if (intent.action === 'search') {
        openView('work-search');
        $('work-query').value = intent.query;
        matchingWork(intent.provider);
      } else if (intent.action === 'inbox') {
        openView('today');
        await connected('', true);
      } else if (intent.action === 'calendar-undo') {
        openView('activity');
        await undoCalendar();
      } else if (intent.action === 'activity' || intent.action === 'projects') {
        openView(intent.action);
      } else {
        openView('projects');
        edit(intent.action, intent);
      }
    },
  };
}
