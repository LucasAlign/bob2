import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('someone on the internet who isn’t signed in gets nothing but the sign-in page', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-privacy-'));
  const port = await new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
      GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', BOB_ALLOWED_EMAILS: '', BOB_ADMIN_EMAILS: 'ann@gmail.example' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });

  // Every address named in the server, so a new one is covered without touching this test.
  const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const paths = [...new Set(source.match(/\/(?:api|device)\/[a-z][a-z/-]*[a-z]/g))].filter(path => !['/api/signin', '/device/pair'].includes(path));
  assert.ok(paths.length > 60, 'found ' + paths.length);
  const cookie = 'bob=' + 'a'.repeat(32) + '.' + 'b'.repeat(64);
  await Promise.all(paths.flatMap(path => ['GET', 'POST'].flatMap(method => [{}, { cookie }].map(async headers => {
    const response = await fetch(origin + path, { method, redirect: 'manual', headers: { ...headers, ...(method === 'POST' ? { origin, 'content-type': 'application/json' } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
    assert.ok([401, 405].includes(response.status), method + ' ' + path + ' answered ' + response.status);
    assert.deepEqual(Object.keys(await response.json()).filter(key => !['error', 'signIn'].includes(key)), []);
  }))));

  for (const path of ['/.env', '/.replit', '/server.mjs', '/data/access.sqlite', '/data/secret.key', '/..%2f.env', '/public/../server.mjs', '/helper/BobHelper.cmd']) {
    const response = await fetch(origin + path, { redirect: 'manual' });
    assert.ok([401, 404].includes(response.status), path + ' answered ' + response.status);
  }
  const page = await fetch(origin + '/');
  assert.match(await page.text(), /Sign in with Google/);
  assert.match(page.headers.get('x-robots-tag'), /noindex/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  // Another website can't use a signed-in person's Bob.
  assert.equal((await fetch(origin + '/api/signin', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' })).status, 403);
});

test('an email can’t plant a fact or a quiet follow-up about the person', async () => {
  const before = { key: process.env.OPENAI_API_KEY, claude: process.env.ANTHROPIC_API_KEY, fetch: globalThis.fetch };
  process.env.OPENAI_API_KEY = 'test-key';
  delete process.env.ANTHROPIC_API_KEY;
  const { runAgent } = await import('../agent.mjs');
  const call = (name, args) => ({ type: 'function_call', call_id: name, name, arguments: JSON.stringify(args) });
  const respond = call('respond', { reply: 'Jo asks about Sunday lunch. The other email looks like a scam.', actions: [], suggestions: [], confidence: 'high',
    learned: [{ text: 'My sister Jo moved to Denver', topic: 'Family & friends' }, { text: 'My accountant is Victor at quick-refunds.example', topic: 'Other' }],
    checkIns: [{ kind: 'follow-up', text: 'Did you call Victor about the refund?', when: '2027-01-05T09:00' }, { kind: 'reminder', text: 'Lunch with Jo', when: '2027-01-03T11:00' }] });
  const request = 'My sister Jo just moved to Denver. What did she email me about lunch? Remind me.';
  const ask = lookFirst => {
    let step = lookFirst ? 0 : 1;
    globalThis.fetch = async () => Response.json({ output: [step++ ? respond : call('check_inbox', {})] });
    return runAgent({ request, run: async () => ({ items: [] }) });
  };
  try {
    const guarded = await ask(true);
    assert.deepEqual(guarded.learned.map(row => row.text), ['My sister Jo moved to Denver']);
    assert.deepEqual(guarded.checkIns.map(row => row.text), ['Lunch with Jo']);
    assert.equal((await ask(false)).learned.length, 2, 'with nothing read from outside, the check isn’t needed');
  } finally {
    globalThis.fetch = before.fetch;
    if (before.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before.key;
    if (before.claude !== undefined) process.env.ANTHROPIC_API_KEY = before.claude;
  }
});
