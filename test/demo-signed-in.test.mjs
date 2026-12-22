// Sample emails, events and files are for trying Bob without an account. Once someone signs in with
// Google, Bob must never answer from them, even if the page asks for demo mode, so a new person never
// mistakes Jo's and Mark's made-up emails for their own.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFind } from '../public/find-query.js';

async function startBob(context, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-demo-'));
  const port = 10500 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/google-signin-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir,
      OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', ...env },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  return origin;
}

const findMark = { plan: parseFind('find this email from Mark a month ago'), demo: true };
const post = (origin, path, cookie, body) => fetch(origin + '/api/' + path, {
  method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('someone signed in with Google never gets sample emails, even when the page asks for demo mode', async context => {
  const origin = await startBob(context, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', BOB_ALLOWED_EMAILS: 'gary@example.com' });
  const start = await fetch(origin + '/auth/signin', { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const back = await fetch(origin + '/auth/callback?state=' + state + '&code=' + encodeURIComponent('person:333:gary@example.com'), { redirect: 'manual' });
  const gary = back.headers.get('set-cookie').split(';')[0];

  const status = await (await fetch(origin + '/api/status', { headers: { cookie: gary } })).json();
  assert.equal(status.signInRequired, true);
  assert.ok(!status.googleConnected && !status.calendarConnected, 'Gary has not connected Google yet');

  const { sources } = await (await post(origin, 'find/online', gary, findMark)).json();
  assert.deepEqual(sources.mail, { connected: false }, 'no made-up mail from Mark');
});

test('without an account (local demo), the sample emails still work', async context => {
  const origin = await startBob(context);
  const guest = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const { sources } = await (await post(origin, 'find/online', guest, findMark)).json();
  assert.equal(sources.mail.demo, true);
  assert.ok(sources.mail.items.length > 0);
});

test('the page turns demo mode on only for people who are not signed in, and offers Connect Google instead', () => {
  const app = readFileSync('public/app.js', 'utf8');
  assert.match(app, /\$\('demo'\)\.checked = !state\.signInRequired && !state\.calendarConnected;/);
  assert.match(app, /needsGoogle = Boolean\(state\.signInRequired\) && !state\.googleConnected && !state\.calendarConnected/);
  const everyday = readFileSync('public/everyday.js', 'utf8');
  assert.match(everyday, /make\('a', 'Connect Google'\)/);
  assert.match(everyday, /link\.href = '\/auth\/google'/);
});
