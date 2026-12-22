import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkinStore, zonedTime } from '../checkins.mjs';
import { sanitizeCheckIns } from '../agent.mjs';
import { intentFor, reminderIntent, whenLabel } from '../public/everyday.js';

test('local times are read in the person’s own time zone', () => {
  assert.equal(new Date(zonedTime('2026-12-10T17:00', 'America/New_York')).toISOString(), '2026-12-10T22:00:00.000Z');
  assert.equal(new Date(zonedTime('2026-07-10T09:00', 'Europe/London')).toISOString(), '2026-07-10T08:00:00.000Z');
  assert.equal(zonedTime('tomorrow', 'UTC'), null);
});

test('reminders come due, snooze, finish, and never pile up twice', () => {
  let now = Date.UTC(2026, 11, 9, 15);
  const store = checkinStore(new DatabaseSync(':memory:'), () => now);
  const call = store.add('reminder', 'Call Mom', now + 3600000);
  assert.equal(store.add('reminder', 'call mom', now + 7200000).id, call.id, 'the same reminder is updated, not doubled');
  assert.equal(store.add('nonsense', 'x', now), null);
  assert.equal(store.add('reminder', 'Way back', 0).due, now - 60000, 'never far in the past');
  assert.deepEqual(store.due().map(row => row.text), ['Way back']);
  now += 3 * 3600000;
  assert.deepEqual(store.due().map(row => row.text), ['Way back', 'Call Mom']);
  store.snooze(call.id, 60);
  store.done(store.due()[0].id);
  assert.deepEqual(store.due(), []);
  assert.equal(store.upcoming()[0].text, 'Call Mom');
});

test('“remind me … at 5” is a timed reminder; a day without a time reminds at 9 am', () => {
  const now = new Date(2026, 11, 9, 15, 0);
  const mom = reminderIntent('Remind me to call Mom at 5', now);
  assert.equal(mom.text, 'Call Mom');
  assert.equal(new Date(mom.due).getHours(), 17);
  const pills = reminderIntent('remind me to take my pills in 2 hours', now);
  assert.equal(pills.due, now.getTime() + 7200000);
  assert.equal(new Date(reminderIntent('remind me to water the plants tomorrow morning', now).due).getDate(), 10);
  const thursday = intentFor('Remind me to get the budget on Thursday', now);
  assert.equal(thursday.kind, 'reminder');
  assert.equal(new Date(thursday.due).getHours(), 9);
  assert.equal(new Date(reminderIntent('remind me tomorrow to call the doctor', now).due).getDate(), 10);
  assert.equal(reminderIntent('remind me at 5 to call Mom', now).text, 'Call Mom');
  assert.equal(whenLabel(mom.due, now).startsWith('today at'), true);
  assert.deepEqual(sanitizeCheckIns([{ kind: 'reminder', text: 'x', when: 'soon' }, { kind: 'follow-up', text: 'How was it?', when: '2026-12-11T09:00' }]),
    [{ kind: 'follow-up', text: 'How was it?', when: '2026-12-11T09:00' }]);
});

test('Bob plans follow-ups from the conversation and shows them when due, per person', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-checkins-'));
  const port = 15300 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/openai-companion-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: 'test-key', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const ann = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const ben = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const post = (path, body, who = ann) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie: who, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.json());
  const get = who => fetch(origin + '/api/checkins', { headers: { cookie: who } }).then(response => response.json());

  const reply = await post('agent', { request: 'I have the dentist on Thursday at 2', timeZone: 'America/Chicago' });
  assert.deepEqual(reply.checkIns.map(row => row.kind), ['follow-up', 'reminder'], 'bad times are dropped');
  const soon = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  assert.equal(new Date(reply.checkIns[0].due).toISOString(), new Date(zonedTime(soon + 'T09:00', 'America/Chicago')).toISOString(), '9:00 in Chicago');
  const now = await get(ann);
  assert.deepEqual(now.due.map(row => row.text), ['Take the bus to the dentist']);
  assert.deepEqual(now.upcoming.map(row => row.text), ['How did your dentist visit go?']);
  assert.deepEqual((await get(ben)).due, [], 'another person never sees it');

  await post('checkins/done', { id: now.due[0].id });
  assert.deepEqual((await get(ann)).due, []);
  const added = await post('checkins/add', { kind: 'reminder', text: 'Call Mom', due: Date.now() + 3600000 });
  assert.equal(added.checkIn.text, 'Call Mom');
  assert.equal((await post('checkins/remove', { id: added.checkIn.id })).removed, true);
});
