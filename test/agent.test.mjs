import test from 'node:test';
import assert from 'node:assert/strict';
import { conversation, draftEmail, factFrom, facts, forgetFact, matchFact, recordTurn, rememberFact, userName } from '../public/conversation.js';
import { intentFor } from '../public/everyday.js';
import { interpretWithModel } from '../model.mjs';
import { validSnapshot } from '../public/workspace-data.js';

// These tests cover the OpenAI path, so a Claude key in the environment must not take over.
delete process.env.ANTHROPIC_API_KEY;

function memoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

test('recognizes facts to remember, recall, and forget without a model', () => {
  assert.deepEqual(intentFor('Remember that my sister Jo lives in Denver'), { kind: 'remember', fact: 'My sister Jo lives in Denver' });
  assert.deepEqual(intentFor('My name is Bryant.'), { kind: 'remember', fact: 'My name is Bryant' });
  assert.deepEqual(intentFor('What do you know about me?'), { kind: 'facts' });
  assert.deepEqual(intentFor('Forget that Jo lives in Denver'), { kind: 'forget-fact', words: 'Jo lives in Denver' });
  assert.equal(intentFor('Forget it').kind, 'unknown');
  assert.equal(factFrom('Remember to call Jo'), '');
  assert.equal(intentFor('Remind me to get the budget on Thursday').kind, 'productivity');
  assert.deepEqual(intentFor('What do you remember?'), { kind: 'view', view: 'memory' });
  assert.equal(intentFor('When I say check my day, I mean open my calendar').kind, 'teach');
});

test('facts are deduplicated, matched by whole words, and synced with the workspace', () => {
  const storage = memoryStorage();
  rememberFact('my sister Jo lives in Denver.', storage);
  rememberFact('My sister Jo lives in Denver', storage);
  const name = rememberFact('Call me Bry', storage);
  assert.deepEqual(facts(storage).map(row => row.text), ['My sister Jo lives in Denver', 'Call me Bry']);
  assert.equal(userName(facts(storage)), 'Bry');
  assert.equal(matchFact('jo', storage).text, 'My sister Jo lives in Denver');
  assert.equal(matchFact('den', storage), null);
  forgetFact(name.id, storage);
  assert.equal(facts(storage).length, 1);
  assert.equal(validSnapshot({ 'bob-facts-v1': facts(storage) }), true);
  assert.equal(validSnapshot({ 'bob-facts-v1': [{ id: 'x' }] }), false);
});

test('keeps the last twelve conversation turns', () => {
  const storage = memoryStorage();
  for (let i = 0; i < 15; i++) recordTurn(i % 2 ? 'assistant' : 'user', 'turn ' + i, storage);
  recordTurn('user', '   ', storage);
  const turns = conversation(storage);
  assert.equal(turns.length, 12);
  assert.deepEqual(turns[0], { role: 'assistant', text: 'turn 3' });
});

test('offline drafts read like an email', () => {
  assert.deepEqual(draftEmail({ recipient: 'alex@example.com', subject: 'friday', body: 'i can make it', name: 'Bryant' }), {
    subject: 'Friday', body: 'Hi Alex,\n\nI can make it.\n\nThanks,\nBryant',
  });
  assert.equal(draftEmail({ recipient: 'info@example.com', body: 'Hello team, see you there!' }).body, 'Hello team, see you there!\n\nThanks');
  assert.equal(draftEmail({ recipient: 'j.smith@example.com', body: "i'm running late. Thanks, Sam" }).body, "Hi,\n\nI'm running late. Thanks, Sam.\n\nThanks");
});

test('the model sees the conversation and facts and can chat or remember', async context => {
  const oldKey = process.env.OPENAI_API_KEY;
  context.after(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  });
  process.env.OPENAI_API_KEY = 'test-only';
  const replies = [
    { kind: 'event-edit', eventTitle: 'Project review', when: 'Friday at 3 pm', reply: 'Here’s the change to review.' },
    { kind: 'chat', reply: 'Jo lives in Denver.' },
    { kind: 'remember', fact: 'I prefer morning meetings', reply: 'Got it.' },
    { kind: 'chat', reply: '' },
  ];
  const requests = [];
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(JSON.parse(options.body));
    const result = { keyword: '', recent: 'none', open: false, period: 'next', subject: '', body: '', eventTitle: '', when: '', fact: '', ...replies.shift() };
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }] });
  });
  const history = [{ role: 'user', text: 'Add Project review tomorrow at 2pm' }, { role: 'assistant', text: 'Review the event before saving.' }];
  assert.deepEqual(await interpretWithModel('Move it to Friday at 3', {
    history, facts: ['My sister Jo lives in Denver'], now: Date.parse('2026-12-09T15:00:00Z'), timeZone: 'America/Chicago',
  }), { kind: 'event-edit', title: 'Project review', when: 'Friday at 3 pm', reply: 'Here’s the change to review.' });
  assert.deepEqual(requests[0].input, [
    { role: 'developer', content: 'Remembered facts about the user:\n- My sister Jo lives in Denver' },
    { role: 'user', content: 'Add Project review tomorrow at 2pm' },
    { role: 'assistant', content: 'Review the event before saving.' },
    { role: 'user', content: 'Move it to Friday at 3' },
  ]);
  assert.match(requests[0].instructions, /Wednesday, December 9, 2026 at 9:00 AM \(America\/Chicago\)/);
  assert.deepEqual(await interpretWithModel('Where does Jo live?'), { kind: 'chat', reply: 'Jo lives in Denver.' });
  assert.equal(requests[1].input, 'Where does Jo live?');
  assert.deepEqual(await interpretWithModel('I like mornings for meetings'), { kind: 'remember', fact: 'I prefer morning meetings', reply: 'Got it.' });
  assert.equal(await interpretWithModel('hmm'), null);
});
