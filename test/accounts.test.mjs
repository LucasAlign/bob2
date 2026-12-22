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
  const { origin, dir } = await startBob(context, { ...google, BOB_ALLOWED_EMAILS: 'ann@example.com,bob@example.com' });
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
  assert.match(await (await fetch(origin + '/?signin=not-allowed')).text(), /invite-only/);
});

test('Bob is invite-only: nobody gets in until someone is in charge', async context => {
  const { origin, dir } = await startBob(context, google);
  assert.equal((await signIn(origin, '1', 'anyone@example.com')).headers.get('location'), '/?signin=no-admin');
  assert.equal(readdirSync(join(dir, 'users')).length, 0);
});

test('an admin invites people, makes admins, and removing someone signs them out everywhere', async context => {
  const { origin } = await startBob(context, { ...google, BOB_ALLOWED_EMAILS: 'Owner@Example.com' });
  const cookieOf = response => response.headers.get('set-cookie').split(';')[0];
  const post = (path, cookie, body = {}) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const owner = cookieOf(await signIn(origin, '1', 'owner@example.com'));
  assert.equal((await (await fetch(origin + '/api/status', { headers: { cookie: owner } })).json()).account.admin, true);
  assert.match(await (await fetch(origin + '/admin', { headers: { cookie: owner } })).text(), /Who can use Bob/);

  // Not invited yet.
  assert.equal((await signIn(origin, '2', 'sue@example.com')).headers.get('location'), '/?signin=not-allowed');
  assert.equal((await post('admin/invite', owner, { email: 'not an email' })).status, 400);
  const invited = await (await post('admin/invite', owner, { email: ' Sue@Example.com ' })).json();
  assert.deepEqual(invited.people.map(person => person.email), ['owner@example.com', 'sue@example.com']);
  assert.equal((await post('admin/invite', owner, { email: 'sue@example.com' })).status, 409);

  const sue = cookieOf(await signIn(origin, '2', 'sue@example.com'));
  const sueStatus = await (await fetch(origin + '/api/status', { headers: { cookie: sue } })).json();
  assert.equal(sueStatus.account.admin, false);
  // Regular people can't see or change the list, or open the admin page.
  assert.equal((await fetch(origin + '/api/admin/people', { headers: { cookie: sue } })).status, 403);
  assert.equal((await post('admin/invite', sue, { email: 'friend@example.com' })).status, 403);
  assert.equal((await fetch(origin + '/admin', { headers: { cookie: sue }, redirect: 'manual' })).headers.get('location'), '/');
  const sueSecond = cookieOf(await signIn(origin, '2', 'sue@example.com'));
  const { code } = await (await post('pair', sue)).json();
  const { token } = await (await fetch(origin + '/device/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'SUE-PC', version: 4 }) })).json();

  // Make Sue an admin, then she can invite.
  await post('admin/admin', owner, { email: 'sue@example.com', admin: true });
  assert.equal((await post('admin/invite', sue, { email: 'friend@example.com' })).status, 200);
  // Nobody can remove the owner from the app, or remove themselves.
  assert.equal((await post('admin/remove', sue, { email: 'owner@example.com' })).status, 400);
  assert.equal((await post('admin/admin', sue, { email: 'owner@example.com', admin: false })).status, 400);
  assert.equal((await post('admin/remove', sue, { email: 'sue@example.com' })).status, 400);

  // Removing Sue ends both of her logins and disconnects her computer right away.
  const removed = await (await post('admin/remove', owner, { email: 'sue@example.com' })).json();
  assert.deepEqual(removed.people.map(person => person.email), ['owner@example.com', 'friend@example.com']);
  assert.equal((await fetch(origin + '/api/status', { headers: { cookie: sue } })).status, 401);
  assert.equal((await fetch(origin + '/api/status', { headers: { cookie: sueSecond } })).status, 401);
  const poll = await fetch(origin + '/device/poll', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(poll.status, 401);
  assert.equal((await signIn(origin, '2', 'sue@example.com')).headers.get('location'), '/?signin=not-allowed');
  assert.equal((await fetch(origin + '/api/status', { headers: { cookie: owner } })).status, 200);
});

test('BOB_ADMIN_EMAILS names who is in charge', async context => {
  const { origin } = await startBob(context, { ...google, BOB_ADMIN_EMAILS: 'boss@example.com', BOB_ALLOWED_EMAILS: 'helper@example.com' });
  const helper = (await signIn(origin, '1', 'helper@example.com')).headers.get('set-cookie').split(';')[0];
  assert.equal((await (await fetch(origin + '/api/status', { headers: { cookie: helper } })).json()).account.admin, false);
  const boss = (await signIn(origin, '2', 'boss@example.com')).headers.get('set-cookie').split(';')[0];
  assert.equal((await (await fetch(origin + '/api/status', { headers: { cookie: boss } })).json()).account.admin, true);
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

test('an admin can make a name-and-password login for someone without a Google account', async context => {
  const { origin, dir } = await startBob(context, { ...google, BOB_ALLOWED_EMAILS: 'owner@example.com' });
  const cookieOf = response => response.headers.get('set-cookie').split(';')[0];
  const post = (path, cookie, body = {}, from = origin) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie, origin: from, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const enter = (name, password, from) => post('signin', '', { name, password }, from);
  const statusOf = cookie => fetch(origin + '/api/status', { headers: { cookie } });
  const owner = cookieOf(await signIn(origin, '1', 'owner@example.com'));

  assert.equal((await post('admin/login', '', { name: 'Eve' })).status, 401);
  assert.equal((await post('admin/login', owner, { name: 'gary@example.com' })).status, 400, 'an email is not a name');
  assert.equal((await post('admin/login', owner, { name: 'Gary', password: 'short' })).status, 400);
  const made = await (await post('admin/login', owner, { name: ' Gary ' })).json();
  assert.match(made.password, /^[a-z]+-[a-z]+-[a-z]+-\d{3}$/);
  const listed = made.people.find(person => person.email === 'gary');
  assert.equal(listed.name, 'Gary');
  assert.equal(listed.password, true, 'the list says there is a password, not what it is');
  assert.equal((await post('admin/login', owner, { name: 'GARY' })).status, 409);

  assert.equal((await enter('gary', 'wrong-password-1')).status, 401);
  assert.equal((await enter('nobody', made.password)).status, 401);
  assert.equal((await enter('owner@example.com', made.password)).status, 401, 'Google people have no password');
  assert.equal((await enter('Gary', made.password, 'https://evil.example')).status, 403);
  const entered = await enter(' GARY ', made.password + ' ');
  assert.equal(entered.status, 200);
  assert.match(entered.headers.get('set-cookie'), /HttpOnly.*Max-Age=2592000/);
  const gary = cookieOf(entered);
  const { account } = await (await statusOf(gary)).json();
  assert.deepEqual([account.name, account.login, account.email, account.admin], ['Gary', 'gary', null, false]);
  assert.equal(readdirSync(join(dir, 'users')).length, 2, 'Gary has his own database');
  assert.equal((await post('admin/login', gary, { name: 'Friend' })).status, 403);
  assert.equal((await post('admin/admin', owner, { email: 'gary', admin: true })).status, 400);

  // A new password ends the old one and every login made with it, and keeps the same database.
  const { password } = await (await post('admin/password', owner, { email: 'gary', password: 'my own pass 42' })).json();
  assert.equal(password, 'my own pass 42');
  assert.equal((await statusOf(gary)).status, 401);
  assert.equal((await enter('gary', made.password)).status, 401);
  const again = cookieOf(await enter('gary', password));
  assert.equal(again.split('.')[0], gary.split('.')[0]);

  // Guessing is cut off, even with the right password, until the wait is over or an admin helps.
  for (let i = 0; i < 10; i++) assert.equal((await enter('gary', 'guess number ' + i)).status, 401);
  assert.equal((await enter('gary', password)).status, 429);
  await post('admin/password', owner, { email: 'gary', password });
  const back = cookieOf(await enter('gary', password));

  assert.equal((await post('admin/remove', owner, { email: 'gary' })).status, 200);
  assert.equal((await statusOf(back)).status, 401);
  assert.equal((await enter('gary', password)).status, 401);
});

test('an invite list made before password logins still works', async context => {
  const { DatabaseSync } = await import('node:sqlite');
  const { accessList } = await import('../access.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'bob-access-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = new DatabaseSync(join(dir, 'access.sqlite'));
  old.exec(`CREATE TABLE people (email TEXT PRIMARY KEY, admin INTEGER NOT NULL DEFAULT 0, invited_by TEXT, invited INTEGER NOT NULL, account TEXT, last_signin INTEGER);
    INSERT INTO people VALUES ('sue@example.com', 0, 'owner@example.com', 1, NULL, NULL)`);
  old.close();
  const open = () => accessList({ dataDir: dir, DatabaseSync, env: { BOB_ADMIN_EMAILS: 'owner@example.com' } });
  open().addLogin('Mary Jo', 'salt:hash', 'owner@example.com');
  const access = open();
  assert.ok(access.allows('sue@example.com') && access.allows('mary jo'));
  assert.equal(access.passwordLogin(' MARY  jo ').name, 'Mary Jo');
  assert.equal(access.passwordLogin('sue@example.com'), null);
});
