import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiProvider, modelFor } from '../ai.mjs';

test('Claude is preferred when its key is set, and model overrides must match the provider', context => {
  const saved = { ...process.env };
  context.after(() => { for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'BOB_AI_PROVIDER', 'BOB_FAST_MODEL', 'BOB_STRONG_MODEL']) {
    if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  } });
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'BOB_AI_PROVIDER', 'BOB_FAST_MODEL', 'BOB_STRONG_MODEL']) delete process.env[key];
  assert.equal(aiProvider(), null);
  process.env.OPENAI_API_KEY = 'sk-test';
  assert.equal(aiProvider(), 'openai');
  assert.equal(modelFor('fast'), 'gpt-5.4-mini');
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  assert.equal(aiProvider(), 'anthropic');
  assert.equal(modelFor('fast'), 'claude-sonnet-5-5');
  assert.equal(modelFor('strong'), 'claude-opus-5-5');
  process.env.BOB_FAST_MODEL = 'gpt-5.4-nano';
  assert.equal(modelFor('fast'), 'claude-sonnet-5-5');
  process.env.BOB_FAST_MODEL = 'claude-haiku-5-5';
  assert.equal(modelFor('fast'), 'claude-haiku-5-5');
  process.env.BOB_AI_PROVIDER = 'openai';
  assert.equal(aiProvider(), 'openai');
});

test('Bob runs its agent, photos, and request reader on Claude', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-claude-'));
  const log = join(dir, 'requests.jsonl');
  const port = 12100 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/claude-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, ANTHROPIC_API_KEY: 'sk-ant-test',
      OPENAI_API_KEY: '', BOB_AI_PROVIDER: '', BOB_FAST_MODEL: '', BOB_STRONG_MODEL: '', CLAUDE_MOCK_LOG: log, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const status = await fetch(origin + '/api/status');
  const cookie = status.headers.get('set-cookie').split(';')[0];
  const state = await status.json();
  assert.equal(state.modelConfigured, true);
  assert.equal(state.modelProvider, 'Claude');
  const post = (path, body) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async response => ({ status: response.status, body: await response.json() }));
  const requests = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));

  // A simple ask goes to the fast model with fallback, cached instructions, strict tools, and automatic tool choice.
  const hello = await post('agent', { request: 'My granddaughter Lily says hi', history: [{ role: 'assistant', text: 'Hello!' }], timeZone: 'UTC' });
  assert.equal(hello.status, 200);
  assert.equal(hello.body.reply, 'Hi from claude-sonnet-5-5.');
  assert.equal(hello.body.route.model, 'claude-sonnet-5-5');
  assert.equal(hello.body.learned[0].text, 'My granddaughter is Lily');
  let [first] = requests();
  assert.match(first.url, /\/v1\/messages/);
  assert.match(first.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(first.body.fallbacks, 'default');
  assert.deepEqual(first.body.tool_choice, { type: 'auto' });
  assert.ok(first.body.tools.every(tool => tool.strict === true && tool.input_schema.additionalProperties === false));
  assert.deepEqual(first.body.system[0].cache_control, { type: 'ephemeral' });
  assert.match(first.body.system[1].text, /Current local time/);
  assert.ok(['low', 'medium'].includes(first.body.output_config.effort));
  assert.equal(first.body.messages[0].role, 'user', 'A leading assistant turn is dropped.');
  assert.equal(first.body.thinking, undefined);
  assert.equal(first.body.temperature, undefined);

  // Tool use: the assistant turn is passed back unchanged with the tool result.
  const day = await post('agent', { request: 'What is on my calendar today?', demo: true, timeZone: 'UTC' });
  assert.equal(day.body.reply, 'You have a busy day.');
  assert.equal(day.body.steps[0].tool, 'get_calendar');
  const second = requests().at(-1).body;
  assert.equal(second.messages.at(-2).role, 'assistant');
  assert.equal(second.messages.at(-2).content[1].type, 'tool_use');
  assert.equal(second.messages.at(-1).content[0].type, 'tool_result');
  assert.equal(second.messages.at(-1).content[0].tool_use_id, 'toolu_1');

  // A photo is sent as a base64 image block.
  const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const photo = await post('agent', { image: tiny, timeZone: 'UTC' });
  assert.equal(photo.body.reply, 'I can see your photo (image/png).');
  const sent = requests().at(-1).body.messages.at(-1).content;
  assert.equal(sent[0].type, 'image');
  assert.equal(sent[0].source.type, 'base64');
  assert.equal(sent[1].text, 'What can you tell me about this photo?');

  // If the fast model declines, Bob retries once on the stronger one.
  const declined = await post('agent', { request: 'please refuse this', timeZone: 'UTC' });
  assert.equal(declined.body.reply, 'Hi from claude-opus-5-5.');
  assert.equal(declined.body.escalated.from, 'claude-sonnet-5-5');

  // The quick request reader uses structured output.
  const read = await post('interpret', { request: 'hello there' });
  assert.equal(read.body.intent.kind, 'chat');
  assert.equal(read.body.intent.reply, 'Hello from Claude.');
  const reader = requests().at(-1).body;
  assert.equal(reader.output_config.format.type, 'json_schema');
  assert.equal(reader.model, 'claude-sonnet-5-5');
});
