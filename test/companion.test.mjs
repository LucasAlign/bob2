import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { companionStore, topicFor } from '../companion.mjs';
import { sanitizeLearned } from '../agent.mjs';
import { byTopic } from '../public/topics.js';

test('memories are sorted into topics, de-duplicated, and can all be forgotten', () => {
  const store = companionStore(new DatabaseSync(':memory:'));
  const lily = store.remember('My granddaughter Lily started college', { source: 'learned' });
  assert.equal(lily.topic, 'Family & friends');
  assert.equal(store.remember('my granddaughter lily started college.').id, lily.id, 'same fact is kept once');
  assert.equal(store.remember('I take blood pressure pills every morning').topic, 'Health');
  assert.equal(store.remember('Call me Peggy', { topic: 'About me' }).topic, 'About me');
  assert.equal(store.memories().length, 3);
  const updated = store.update(lily.id, { topic: 'Plans & dates' });
  assert.equal(updated.topic, 'Plans & dates');
  store.addTurn('user', 'Hello');
  store.addTurn('assistant', 'Hi there!');
  store.addTurn('system', 'ignored');
  assert.deepEqual(store.turns().map(turn => turn.role), ['user', 'assistant']);
  store.forgetAll();
  assert.equal(store.memories().length, 0);
  assert.equal(store.turns().length, 0);
  assert.equal(topicFor('I love gardening'), 'Hobbies & interests');
  assert.deepEqual(byTopic([{ text: 'My son Tom' }, { text: 'My name is Ann' }]).map(([topic]) => topic), ['About me', 'Family & friends']);
});

test('Bob never keeps anything that looks like a secret', () => {
  const kept = sanitizeLearned([
    { text: 'My bank PIN is 1234', topic: 'Other' },
    { text: 'My card is 4111 1111 1111 1111', topic: 'Other' },
    { text: 'My password is hunter2', topic: 'Other' },
    { text: 'My dog is called Max', topic: 'Home' },
    { text: 'x', topic: 'Not a topic' },
  ]);
  assert.deepEqual(kept, [{ text: 'My dog is called Max', topic: 'Home' }, { text: 'x', topic: 'Other' }]);
});

test('the conversation and what Bob learns stay in each person’s database, across restarts', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-companion-'));
  const port = 14900 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  let server;
  const start = async () => {
    server = spawn(process.execPath, ['--import', './test/fixtures/openai-companion-mock.mjs', 'server.mjs'], {
      env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: 'test-key', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
    });
    await new Promise((resolve, reject) => {
      server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
      server.on('exit', code => reject(new Error('Server exited ' + code)));
    });
  };
  const stop = () => new Promise(resolve => { server.removeAllListeners('exit'); server.on('exit', resolve); server.kill(); });
  context.after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });
  await start();
  const ann = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const ben = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const post = (path, body, who = ann) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie: who, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.json());
  const get = who => fetch(origin + '/api/companion', { headers: { cookie: who } }).then(response => response.json());

  const reply = await post('agent', { request: 'My granddaughter Lily just started college in Boston!', history: [], facts: [] });
  assert.match(reply.reply, /Lily/);
  assert.deepEqual(reply.learned.map(row => row.text), ['My granddaughter Lily started college in Boston'], 'learned on its own, secrets dropped');
  assert.ok(reply.learned[0].id);

  await post('companion/turn', { role: 'user', text: 'My granddaughter Lily just started college in Boston!' });
  await post('companion/turn', { role: 'assistant', text: reply.reply });
  await post('memory/save', { text: 'I love crossword puzzles', source: 'intro' });

  await stop();
  await start();
  const back = await get(ann);
  assert.deepEqual(back.turns.map(turn => turn.role), ['user', 'assistant'], 'conversation survives a restart');
  assert.deepEqual(back.memories.map(row => [row.topic, row.source]).sort(), [['Family & friends', 'learned'], ['Hobbies & interests', 'intro']]);
  const other = await get(ben);
  assert.deepEqual([other.turns.length, other.memories.length], [0, 0], 'another person sees none of it');

  assert.equal((await post('memory/forget-all', {})).error, 'Confirm before Bob forgets everything.');
  assert.equal((await post('memory/forget-all', { confirm: 'forget everything' })).forgotten, true);
  const empty = await get(ann);
  assert.deepEqual([empty.turns.length, empty.memories.length], [0, 0]);
});
