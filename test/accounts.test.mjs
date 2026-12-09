import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function startBob(context, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-accounts-'));
  const port = 4600 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/google-signin-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ...env },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.stderr.on('data', chunk => process.stderr.write(chunk));
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  return { origin, dir };
}

const google = { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret' };

async function signIn(origin, sub, email) {
  const start = await fetch(origin + '/auth/signin', { redirect: 'manual' });
  const google = new URL(start.headers.get('location'));
  assert.equal(google.hostname, 'accounts.google.com');
  assert.equal(google.searchParams.get('scope'), 'openid email profile');
  const back = await fetch(origin + '/auth/callback?state=' + google.searchParams.get('state') + '&code=' + encodeURIComponent(`person:${sub}:${email}`), { redirect: 'manual' });
  return back;
}

test('with Google set up, people must sign in, stay signed in for 30 days, and each get their own database', async context => {
  const { origin, dir } = await startBob(context, google);
  const page = await (await fetch(origin + '/')).text();
  assert.match(page, /Sign in with Google/);
  const anonymous = await fetch(origin + '/api/status');
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).signIn, true);

  const first = await signIn(origin, '111', 'ann@example.com');
  assert.equal(first.headers.get('location'), '/');
  const cookieHeader = first.headers.get('set-cookie');
  assert.match(cookieHeader, /Max-Age=2592000/, '30 days');
  assert.match(cookieHeader, /HttpOnly/);
  const ann = cookieHeader.split(';')[0];
  const bob = (await signIn(origin, '222', 'bob@example.com')).headers.get('set-cookie').split(';')[0];

  const annStatus = await (await fetch(origin + '/api/status', { headers: { cookie: ann } })).json();
  assert.equal(annStatus.account.email, 'ann@example.com');
  const annAgain = (await signIn(origin, '111', 'ann@example.com')).headers.get('set-cookie').split(';')[0];
  assert.equal(annAgain.split('.')[0], ann.split('.')[0], 'same Google account, same database');

  const users = readdirSync(join(dir, 'users'));
  assert.equal(users.length, 2, 'one folder per person');
  for (const user of users) assert.ok(existsSync(join(dir, 'users', user, 'bob.sqlite')));
  assert.equal(existsSync(join(dir, 'bob.sqlite')), false, 'no shared database');

  // Ann's paired computer is invisible to Bob, and Ann's helper token can't be used as Bob's.
  const post = (path, cookie, body = {}) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const { code } = await (await post('pair', ann)).json();
  const { token } = await (await fetch(origin + '/device/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'ANN-PC', version: 4 }) })).json();
  assert.match(token, new RegExp('^' + ann.match(/bob=([a-f0-9]{32})/)[1] + '\\.'));
  const bobStatus = await (await fetch(origin + '/api/status', { headers: { cookie: bob } })).json();
  assert.equal(bobStatus.device, null);
  assert.equal(bobStatus.account.email, 'bob@example.com');
  const forged = bob.match(/bob=([a-f0-9]{32})/)[1] + token.slice(32);
  const stolen = await fetch(origin + '/device/poll', { method: 'POST', headers: { authorization: 'Bearer ' + forged, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(stolen.status, 401);

  // A made-up account key never creates a folder.
  await fetch(origin + '/api/status', { headers: { cookie: 'bob=' + 'a'.repeat(32) + '.' + 'b'.repeat(64) } });
  assert.equal(readdirSync(join(dir, 'users')).length, 2);

  // Signing out ends that login only.
  assert.equal((await post('signout', ann)).status, 200);
  assert.equal((await fetch(origin + '/api/status', { headers: { cookie: ann } })).status, 401);
  assert.equal((await fetch(origin + '/api/status', { headers: { cookie: annAgain } })).status, 200);
});

test('BOB_ALLOWED_EMAILS limits who can sign in', async context => {
  const { origin, dir } = await startBob(context, { ...google, BOB_ALLOWED_EMAILS: 'ann@example.com, @family.org' });
  assert.equal((await signIn(origin, '1', 'stranger@example.com')).headers.get('location'), '/?signin=not-allowed');
  assert.equal(readdirSync(join(dir, 'users')).length, 0);
  assert.equal((await signIn(origin, '2', 'ann@example.com')).headers.get('location'), '/');
  assert.equal((await signIn(origin, '3', 'kid@family.org')).headers.get('location'), '/');
  assert.match(await (await fetch(origin + '/?signin=not-allowed')).text(), /isn’t on the list/);
});

test('without Google, each browser gets its own private guest database', async context => {
  const { origin, dir } = await startBob(context);
  const one = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const two = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  assert.notEqual(one.split('.')[0], two.split('.')[0]);
  assert.equal(readdirSync(join(dir, 'users')).length, 2);
  const status = await (await fetch(origin + '/api/status', { headers: { cookie: one } })).json();
  assert.equal(status.account.guest, true);
});
