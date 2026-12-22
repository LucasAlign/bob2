import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tokenVault } from '../token-vault.mjs';

test('Google sign-ins are saved encrypted, restored, and removed on disconnect', context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-vault-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(':memory:');
  const vault = tokenVault(db, dir);
  const session = { id: 'browser-1', calendar: { value: 'access-secret', expires: Date.now() + 3600000, refresh: 'refresh-secret' } };
  vault.sync(session);
  const stored = db.prepare('SELECT data FROM google_tokens').get().data;
  assert.doesNotMatch(stored, /secret/);
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'secret.key')).mode & 0o777, 0o600);

  const restarted = { id: 'browser-1' };
  tokenVault(db, dir).load(restarted);
  assert.deepEqual(restarted.calendar, session.calendar);

  restarted.calendar = null;
  tokenVault(db, dir).sync(restarted);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM google_tokens').get().n, 0);

  const other = tokenVault(db, mkdtempSync(join(tmpdir(), 'bob-vault-other-')));
  vault.sync({ id: 'browser-2', mail: { value: 'x', expires: Date.now() + 60000 } });
  const foreign = { id: 'browser-2' };
  other.load(foreign);
  assert.equal(foreign.mail, undefined, 'a different key cannot read the token and the row is dropped');
});

test('loopback aliases redirect to the configured address, and browser backups round-trip', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-setup-'));
  const port = 15700 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });

  const alias = await fetch('http://127.0.0.1:' + port + '/#today', { redirect: 'manual' });
  assert.equal(alias.status, 307);
  assert.equal(alias.headers.get('location'), origin + '/');
  const elsewhere = await new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/', headers: { Host: 'bob.example.com' } }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, type: response.headers['content-type'], body }));
    }).on('error', reject).end();
  });
  assert.equal(elsewhere.status, 200, 'health checks at another address get a plain pointer');
  assert.match(elsewhere.type, /text\/html/);
  assert.match(elsewhere.body, new RegExp(origin));

  const home = await fetch(origin + '/api/status');
  const cookie = home.headers.get('set-cookie').split(';')[0];
  const headers = { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' };
  assert.deepEqual(await (await fetch(origin + '/api/backup', { headers })).json(), { backup: null });
  const data = { 'bob-facts-v1': [{ id: 'a', text: 'My name is Bryant' }] };
  const saved = await fetch(origin + '/api/backup', { method: 'POST', headers, body: JSON.stringify({ data }) });
  assert.equal(saved.status, 200);
  const rejected = await fetch(origin + '/api/backup', { method: 'POST', headers, body: JSON.stringify({ data: { 'bob-session-secret': 1 } }) });
  assert.equal(rejected.status, 400);
  const restored = await (await fetch(origin + '/api/backup/restore', { headers })).json();
  assert.deepEqual(restored.backup.data, data);
  assert.equal(restored.backup.items, 1);
  const icon = await fetch(origin + '/favicon.svg');
  assert.match(icon.headers.get('content-type'), /svg/);
  assert.equal(readFileSync(join(dir, 'secret.key'), 'utf8').length > 20, true);
});
