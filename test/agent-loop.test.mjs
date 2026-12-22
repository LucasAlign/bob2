import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseTier, categoryFor, difficulty } from '../router.mjs';
import { runAgent, sanitizeActions } from '../agent.mjs';
import { localHeadsUp, workSnapshot } from '../public/conversation.js';

// These tests cover the OpenAI path, so a Claude key in the environment must not take over.
delete process.env.ANTHROPIC_API_KEY;

function storageWith(entries) {
  const data = new Map(Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)]));
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key),
    key: index => [...data.keys()][index] ?? null, get length() { return data.size; } };
}

test('simple requests stay quick and multi-step requests get the stronger model', () => {
  assert.equal(chooseTier({ request: 'What’s on tomorrow?' }).tier, 'fast');
  const hard = chooseTier({ request: 'Check my inbox for the budget thread, then draft a reply to Alex and schedule a call with him next week' });
  assert.equal(hard.tier, 'strong');
  assert.match(hard.reason, /several steps/);
  assert.equal(categoryFor('Move my dentist appointment'), 'calendar');
  assert.equal(categoryFor('Help me plan next week'), 'planning');
  assert.ok(difficulty('Help me prioritize my week').score >= 3);
});

test('routing tunes itself from outcomes', () => {
  const poor = Array.from({ length: 6 }, () => ({ tier: 'fast', score: 0.2 }));
  const tuned = chooseTier({ request: 'Draft an email to Sam', runs: poor, random: () => 0.5 });
  assert.equal(tuned.tier, 'strong');
  assert.match(tuned.reason, /20%/);
  assert.equal(chooseTier({ request: 'Draft an email to Sam', runs: poor, random: () => 0.05 }).tier, 'fast');
  const good = Array.from({ length: 6 }, () => ({ tier: 'fast', score: 1 }));
  assert.equal(chooseTier({ request: 'Help me plan tomorrow’s meetings', runs: good }).tier, 'fast');
  assert.equal(chooseTier({ request: 'Help me plan tomorrow’s meetings' }).tier, 'strong');
});

test('actions keep only addresses the user or a tool supplied', () => {
  const actions = sanitizeActions([
    { type: 'email', recipient: 'alex@example.com', subject: 'Budget\nnow', body: 'Hi' },
    { type: 'email', recipient: 'invented@example.com', subject: 'x', body: 'y' },
    { type: 'task', title: 'Send budget', due: 'Friday' },
    { type: 'view', view: 'settings' },
    { type: 'delete', title: 'everything' },
  ], 'Reply to Alex <alex@example.com>');
  assert.deepEqual(actions, [
    { type: 'email', recipient: 'alex@example.com', subject: 'Budget now', body: 'Hi' },
    { type: 'email', recipient: '', subject: 'x', body: 'y' },
    { type: 'task', title: 'Send budget', due: '' },
  ]);
});

function modelReply(items) { return Response.json({ status: 'completed', output: items }); }
const respond = (args, id = 'r') => ({ type: 'function_call', call_id: id, name: 'respond', arguments: JSON.stringify({
  reply: '', actions: [], suggestions: [], confidence: 'high', ...args }) });

test('changes to email and events are only proposals, for known operations and invited people the user named', () => {
  assert.deepEqual(sanitizeActions([
    { type: 'mail', op: 'delete', ids: ['m1', 'm1', ''] }, { type: 'mail', op: 'forward', ids: ['m1'] }, { type: 'mail', op: 'move', ids: ['m1'], folder: '' },
    { type: 'event', title: 'Lunch', when: 'Friday', guests: ['LILY@friends.example', 'stranger@evil.example'] },
  ], 'Invite lily@friends.example'), [
    { type: 'mail', op: 'delete', ids: ['m1'] }, { type: 'event', title: 'Lunch', when: 'Friday', guests: ['lily@friends.example'] },
  ]);
  assert.deepEqual(sanitizeActions([{ type: 'event-delete', title: 'Dentist' }], ''), [{ type: 'event-delete', title: 'Dentist' }]);
});

test('the agent looks around with read-only tools, then proposes actions for review', async context => {
  const oldKey = process.env.OPENAI_API_KEY;
  context.after(() => { if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey; });
  process.env.OPENAI_API_KEY = 'test-only';
  const bodies = [];
  const outputs = [
    [{ type: 'function_call', call_id: 'a', name: 'search_email', arguments: '{"query":"budget"}' },
      { type: 'function_call', call_id: 'b', name: 'get_calendar', arguments: '{"period":"week"}' }],
    [respond({ reply: 'Alex asked about the budget. You’re free Thursday afternoon.', actions: [
      { type: 'email', recipient: 'alex@example.com', subject: 'Budget', body: 'Hi Alex, ...', title: '', when: '', due: '', keyword: '', view: '', text: '' },
      { type: 'event', title: 'Budget call', when: 'Thursday at 2 pm', recipient: '', subject: '', body: '', due: '', keyword: '', view: '', text: '' },
    ], suggestions: ['Add a task to send the final numbers'] })],
  ];
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    bodies.push(JSON.parse(options.body));
    return modelReply(outputs.shift());
  });
  const calls = [];
  const result = await runAgent({
    request: 'Check the budget thread with Alex, then draft a reply and find time for a call this week',
    facts: ['My name is Bryant'], work: { tasks: [{ title: 'Budget', due: '2026-12-10', state: 'Open' }] }, timeZone: 'UTC',
    run: async (name, args) => {
      calls.push(name);
      return name === 'search_email' ? { items: [{ title: 'Budget question', detail: 'Alex <alex@example.com>' }] } : { events: [] };
    },
  });
  assert.deepEqual(calls.sort(), ['get_calendar', 'search_email']);
  assert.equal(bodies[0].model, 'gpt-5.4');
  assert.equal(bodies[0].store, false);
  assert.equal(bodies[0].tool_choice, 'required');
  assert.ok(bodies[0].tools.every(tool => ['get_calendar', 'search_email', 'read_email', 'check_inbox', 'search_computer', 'read_file', 'search_drive', 'find_meeting_times', 'respond'].includes(tool.name)));
  assert.match(bodies[0].input[0].content, /My name is Bryant/);
  assert.match(bodies[0].input[0].content, /Budget \(due 2026-12-10\)/);
  assert.equal(bodies[1].input.filter(item => item.type === 'function_call_output').length, 2);
  assert.equal(result.actions[0].recipient, 'alex@example.com');
  assert.equal(result.actions.length, 2);
  assert.deepEqual(result.steps.map(step => step.summary).sort(), ['Checked your calendar (week) – 0 found', 'Searched email for “budget” – 1 found']);
  assert.equal(result.route.tier, 'strong');
});

test('an unsure fast answer escalates to the stronger model', async context => {
  const oldKey = process.env.OPENAI_API_KEY;
  context.after(() => { if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey; });
  process.env.OPENAI_API_KEY = 'test-only';
  const models = [];
  const outputs = [[respond({ reply: 'Maybe?', confidence: 'low' })], [respond({ reply: 'Here’s a better answer.' })]];
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    models.push(JSON.parse(options.body).model);
    return modelReply(outputs.shift());
  });
  const result = await runAgent({ request: 'What is a good gift for Jo?', run: async () => ({}) });
  assert.deepEqual(models, ['gpt-5.4-mini', 'gpt-5.4']);
  assert.equal(result.reply, 'Here’s a better answer.');
  assert.equal(result.escalated.from, 'gpt-5.4-mini');
  assert.equal(result.route.tier, 'strong');
});

test('local heads-up flags overdue tasks and close grant deadlines', () => {
  const storage = storageWith({
    'bob-work-v1': { projects: [], activity: [], tasks: [
      { id: '1', title: 'Send invoice', due: '2026-12-01', state: 'Open' },
      { id: '2', title: 'Call Sam', due: '2026-12-09', state: 'Open' },
      { id: '3', title: 'Budget', state: 'Waiting', owner: 'Alex' },
      { id: '4', title: 'Old', due: '2026-11-01', state: 'Done' },
    ] },
    'bob-grant-applications-v1:00000000-0000-0000-0000-000000000000': [{ id: 'g', title: 'Arts Fund', deadline: '2026-12-12', attachments: [] }],
  });
  const now = new Date(2026, 11, 9, 9);
  assert.equal(workSnapshot(storage).tasks.length, 3);
  assert.deepEqual(localHeadsUp(storage, now), {
    lines: ['1 task overdue, starting with “Send invoice”.', '1 task due today.', '“Arts Fund” is due 2026-12-12.'],
    suggestions: ['What needs my attention today?', 'Check grant deadlines and attachments', 'Who am I waiting on?'],
  });
});
