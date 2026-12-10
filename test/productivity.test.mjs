import assert from 'node:assert/strict';
import { test } from 'node:test';
import { intentFor } from '../public/everyday.js';
import { actionsFor, matchesWork, workStore } from '../public/productivity-store.js';

test('understands productivity requests without changing calendar or grant routes', () => {
  const now = new Date(2026, 11, 3, 12);
  const work = (action, rest = {}) => ({ kind: 'productivity', action, ...rest });
  assert.deepEqual(intentFor('What needs my attention today?', now), work('today', { period: 'today' }));
  assert.deepEqual(intentFor('What’s due this week, and who am I waiting on?', now), work('today', { period: 'week' }));
  assert.deepEqual(intentFor('Who am I waiting on?', now), work('today', { period: 'waiting' }));
  assert.deepEqual(intentFor('Add a task to get the budget from Jamie on Thursday', now),
    work('task', { title: 'get the budget from Jamie', due: '2026-12-03' }));
  const thursday = intentFor('Remind me to get the budget from Jamie on Thursday', now);
  assert.equal(thursday.kind, 'reminder');
  assert.equal(new Date(thursday.due).getHours(), 9);
  assert.deepEqual(intentFor('Get my Friday update ready', now), work('weekly-update'));
  assert.deepEqual(intentFor('I’m waiting on Jamie for the budget', now),
    work('task', { title: 'the budget', owner: 'Jamie', state: 'Waiting' }));
  assert.deepEqual(intentFor('Undo that calendar move', now), work('calendar-undo'));
  assert.deepEqual(intentFor('What’s on my calendar tomorrow?', now), { kind: 'brief', period: 'tomorrow' });
  assert.deepEqual(intentFor('Help me fill out this grant', now), { kind: 'live-grant' });
});

test('Today combines deadlines and due actions and handles waiting work separately', () => {
  const state = {
    projects: [{ title: 'Launch', due: '2026-12-03', state: 'Open' }],
    tasks: [
      { title: 'Collect figures', due: '2026-12-02', state: 'Open' },
      { title: 'Call Jamie', due: '2026-12-03', state: 'Waiting' },
      { title: 'Archive draft', due: '2026-12-04', state: 'Open' },
    ],
  };
  const grants = [
    { title: 'Community grant', deadline: '2026-12-03', stage: 'Drafting' },
    { title: 'Filed grant', deadline: '2026-12-02', stage: 'Submitted' },
  ];
  assert.deepEqual(actionsFor(state, grants, '2026-12-03').map(row => row.title), ['Collect figures', 'Community grant', 'Launch']);
  assert.deepEqual(actionsFor(state, grants, '2026-12-03', true).map(row => row.title), ['Call Jamie']);
  assert.equal(matchesWork('jamie renewal', ['Follow up with Jamie', 'Spring renewal']), true);
});

test('project actions save together and undo preserves newer task edits', () => {
  let value;
  const store = workStore({ getItem: () => value, setItem: (_key, next) => { value = next; } });
  const project = store.save('projects', { title: 'Community launch', state: 'Open' }, ['Book room', 'Send invite']);
  const [task] = store.read().tasks;
  assert.equal(task.project, project.id);
  const created = store.read().activity.find(entry => entry.undo?.id === project.id);
  assert.throws(() => store.undo(created.id), /Move this project’s tasks/);
  store.save('tasks', { ...task, state: 'Waiting' });
  const waiting = store.read().activity[0];
  assert.throws(() => store.save('tasks', { ...task, state: 'Done' }), /changed/);
  store.save('tasks', { ...store.read().tasks[0], state: 'Done' });
  assert.throws(() => store.undo(waiting.id), /changed/);
  store.undo(store.read().activity[0].id);
  assert.equal(store.read().tasks[0].state, 'Waiting');
  store.undo(waiting.id);
  assert.equal(store.read().tasks[0].state, 'Open');
});
