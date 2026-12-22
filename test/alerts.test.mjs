import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { alertStore, worthAlerting } from '../alerts.mjs';
import { unreadMail } from '../google.mjs';
import { intentFor } from '../public/everyday.js';
import { simpleSort, sortWithModel, triageStore } from '../triage.mjs';

const hour = 3600000;
const noon = Date.UTC(2026, 11, 22, 12);
const mail = (id, from, date, body = 'Hello') => ({ id, from, subject: 'Subject ' + id, date, body });
function setup(start = noon) {
  const state = { now: start, inbox: [], sent: [], accept: true, levels: {} };
  const db = new DatabaseSync(':memory:');
  const clock = () => state.now;
  const triage = triageStore(db, clock);
  const alerts = alertStore(db, clock);
  const sorter = async messages => messages.map(message => ({ level: 'later', scam: false, summary: 'About ' + message.id, ...state.levels[message.id] }));
  const send = async message => { state.sent.push(message); return state.accept; };
  const pass = async (options = {}) => {
    const trouble = await triage.run([{ source: 'box', label: 'My mail', unread: async (known, limit) => state.inbox.filter(row => !known(row.id)).slice(0, limit) }], { sorter, ...options });
    await alerts.email(triage, send);
    return trouble;
  };
  return { state, triage, alerts, send, pass };
}

test('only new email that matters is alerted, once, and the rest is only sorted', async () => {
  const { state, triage, pass } = setup();
  state.levels = { old: { level: 'now' }, urgent: { level: 'now', summary: 'Jo needs an answer by 3 pm.' }, trick: { level: 'now', scam: true } };
  state.inbox = [mail('old', 'Al <al@example.com>', noon - 5 * hour)];
  await pass();
  assert.equal(state.sent.length, 0, 'email from before Bob started is sorted without an alert');
  state.now += 60000;
  state.inbox.push(mail('urgent', '"Jo Smith" <jo@example.com>', state.now), mail('note', 'Mark <mark@example.com>', state.now), mail('trick', 'Bank <x@evil.example>', state.now));
  state.accept = false;
  await pass();
  await pass();
  assert.equal(state.sent.length, 2, 'tried again when no device took it');
  state.accept = true;
  await pass();
  await pass();
  assert.equal(state.sent.length, 3, 'and never again once one did');
  assert.deepEqual([state.sent[2].title, state.sent[2].body, state.sent[2].url], ['✉️ Jo Smith', 'Jo needs an answer by 3 pm.', '/#sorted?email=urgent']);
  const levels = Object.fromEntries(triage.list().map(row => [row.id, row.level]));
  assert.deepEqual(levels, { old: 'now', urgent: 'now', note: 'later', trick: 'skip' });
});

test('email waits overnight and comes with one morning roundup', async () => {
  const { state, alerts, pass } = setup(Date.UTC(2026, 11, 22, 15));
  await pass();
  alerts.setTimeZone('America/Chicago'); // 9 am there
  state.now = Date.UTC(2026, 11, 23, 4); // 10 pm there
  state.levels = { a: { level: 'now', summary: 'Call the school.' }, c: { level: 'skip' } };
  state.inbox = [mail('a', 'School <s@example.com>', state.now), mail('b', 'Mark <m@example.com>', state.now), mail('c', 'Shop <s@shop.example>', state.now)];
  await pass();
  assert.equal(state.sent.length, 0);
  state.now = Date.UTC(2026, 11, 23, 14, 5); // 8:05 am there
  await pass();
  await pass();
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0].title, '☀️ Your email: 1 needs you, 1 can wait, 1 to skip');
  assert.match(state.sent[0].body, /^• School: Call the school\.\n• Mark: About b$/);
});

test('the person’s switches and sender choices win over the sorting', async () => {
  const { state, triage, alerts, pass } = setup();
  await pass();
  state.now += 60000;
  triage.rule('jo@example.com', 'now');
  triage.rule('pushy@example.com', 'skip');
  state.levels = { p: { level: 'now' } };
  state.inbox = [mail('j', 'Jo <jo@example.com>', state.now), mail('p', 'Pushy <pushy@example.com>', state.now)];
  await pass();
  assert.deepEqual(state.sent.map(row => row.title), ['✉️ Jo']);
  alerts.turn('email', false);
  state.inbox.push(mail('j2', 'Jo <jo@example.com>', state.now));
  await pass();
  assert.equal(state.sent.length, 1);
  assert.equal(triage.done('j2'), true);
  assert.ok(!triage.list().some(row => row.id === 'j2'));
  triage.forget('box');
  assert.equal(triage.list().length, 0, 'a disconnected mailbox leaves nothing behind');
});

test('a mailbox that can’t be read is reported and doesn’t stop the others', async () => {
  const { triage } = setup();
  const bad = { source: 'bad', label: 'Yahoo', unread: async () => { throw new Error('down'); } };
  const good = { source: 'good', label: 'Gmail', unread: async () => [mail('g', 'A <a@example.com>', noon)] };
  assert.deepEqual(await triage.run([bad, good], { sorter: async () => null }), ['Yahoo']);
  assert.equal(triage.list()[0].summary, 'Subject g');
});

test('calendar events are alerted once, shortly before they start', async () => {
  const { state, alerts, send } = setup();
  const events = [{ id: 'soon', title: 'Dentist', dateTime: new Date(noon + 14 * 60000).toISOString(), location: '12 Oak St' }, { id: 'far', title: 'Lunch', dateTime: new Date(noon + 50 * 60000).toISOString() }];
  await alerts.calendar(events, send);
  await alerts.calendar(events, send);
  assert.deepEqual(state.sent.map(row => [row.title, row.body, row.url]), [['📅 Dentist', 'Starts at 12:14 PM · 12 Oak St', '/#calendar']]);
});

test('all-day, free, declined, and other people’s events stay quiet', () => {
  const event = { dateTime: '2026-12-22T12:10:00Z', removable: true };
  assert.equal(worthAlerting(event), true);
  assert.equal(worthAlerting({ ...event, response: 'accepted' }), true);
  for (const change of [{ dateTime: undefined, date: '2026-12-22' }, { free: true }, { removable: false }, { response: 'declined' }]) assert.equal(worthAlerting({ ...event, ...change }), false);
});

test('without the AI, mass mail is skipped and nothing is called urgent', () => {
  assert.equal(simpleSort(mail('1', 'Shop <newsletter@shop.example>', 0)).level, 'skip');
  assert.equal(simpleSort(mail('2', 'Jo <jo@example.com>', 0, 'URGENT')).level, 'later');
});

test('the AI gets the emails as data, no tools, and a missing or odd answer falls back safely', async context => {
  const saved = [process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY];
  context.after(() => { ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'].forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; }); });
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  delete process.env.OPENAI_API_KEY;
  let body;
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
      content: [{ type: 'text', text: JSON.stringify({ emails: [{ number: 1, level: 'now', summary: 'Jo needs an answer.', scam: false }] }) }] }), { headers: { 'content-type': 'application/json' } });
  });
  const results = await sortWithModel([mail('1', 'Jo <jo@example.com>', noon), mail('2', 'Al <al@example.com>', noon)], { facts: ['My sister is Jo'] });
  assert.deepEqual(results, [{ level: 'now', summary: 'Jo needs an answer.', scam: false }, { level: 'later', summary: 'Subject 2', scam: false }]);
  assert.equal(body.tools, undefined);
  assert.match(body.system, /My sister is Jo/);
  assert.equal(body.output_config.format.type, 'json_schema');
});

test('Gmail is only read, and only what is new', async context => {
  const calls = [];
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([options.method ?? 'GET', String(url)]);
    const path = new URL(url).pathname;
    const answer = path.endsWith('/messages') ? { messages: [{ id: 'a' }, { id: 'b' }] } : { id: 'b', internalDate: '5', labelIds: ['UNREAD', 'INBOX'], payload: { headers: [{ name: 'From', value: 'Jo <jo@example.com>' }] } };
    return Response.json(answer);
  });
  const found = await unreadMail('token', id => id === 'a', 8);
  assert.deepEqual(found.map(row => row.id), ['b']);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([method]) => method === 'GET'));
});

test('people can ask for sorted email and notifications in their own words', () => {
  for (const phrase of ['Sort my email', 'What’s important in my email?', 'triage my inbox', 'please go through my emails']) assert.deepEqual(intentFor(phrase), { kind: 'view', view: 'sorted' }, phrase);
  for (const phrase of ['turn on notifications', 'Bob, turn off my alerts', 'notifications']) assert.deepEqual(intentFor(phrase), { kind: 'view', view: 'notifications' }, phrase);
  assert.equal(intentFor('What’s new in my email?').kind, 'inbox');
  assert.equal(intentFor('remind me to turn on notifications at 5').kind, 'reminder');
});
