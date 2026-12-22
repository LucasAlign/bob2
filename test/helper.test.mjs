import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('the one-click helper file pairs this browser without typing a code', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-helper-'));
  const port = 11700 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });

  const noSession = await fetch(origin + '/helper/BobHelper.cmd');
  assert.equal(noSession.status, 401, 'needs a Bob browser session');

  const home = await fetch(origin + '/api/status');
  const cookie = home.headers.get('set-cookie').split(';')[0];
  const crossSite = await fetch(origin + '/helper/BobHelper.cmd', { headers: { cookie, 'sec-fetch-site': 'cross-site' } });
  assert.equal(crossSite.status, 403, 'another website cannot trigger it');

  const download = await fetch(origin + '/helper/BobHelper.cmd', { headers: { cookie, 'sec-fetch-site': 'same-origin' } });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /attachment; filename="Bob helper setup.cmd"/);
  const body = await download.text();
  assert.match(body, /\r\n/, 'Windows line endings');
  assert.ok(body.includes(`-Uri '${origin}/BobCompanion.ps1'`));
  const code = body.match(/-Code '([a-f0-9]{24})' -Defaults/)?.[1];
  assert.ok(code, 'pairing code is built in');

  const before = await (await fetch(origin + '/api/status', { headers: { cookie } })).json();
  assert.equal(before.pairingPending, true);
  assert.equal(before.device, null);

  const pair = await fetch(origin + '/device/pair', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: 'KITCHEN-PC', version: 4 }),
  });
  assert.equal(pair.status, 200);
  const { token } = await pair.json();
  await fetch(origin + '/device/poll', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' });
  const after = await (await fetch(origin + '/api/status', { headers: { cookie } })).json();
  assert.deepEqual(after.device, { name: 'KITCHEN-PC', online: true, allFiles: false, canUseAllFiles: false });

  const reuse = await fetch(origin + '/device/pair', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, version: 4 }),
  });
  assert.equal(reuse.status, 403, 'the code works only once');
});

test('the companion accepts the built-in code and skips the folder question', () => {
  const script = readFileSync(new URL('../companion/BobCompanion.ps1', import.meta.url), 'utf8');
  assert.match(script, /\[string\]\$Code,/);
  assert.match(script, /\[switch\]\$Defaults/);
  assert.match(script, /if \(!\$Folder -and !\$Defaults\)/);
  assert.match(script, /if \(!\$Code\) \{ \$Code = Read-Host/);
});

test('a paired computer stays paired when Bob restarts, and Disconnect really disconnects it', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-restart-'));
  const port = 4200 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  let server;
  const start = async () => {
    server = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' },
    });
    await new Promise((resolve, reject) => {
      server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
      server.on('exit', code => reject(new Error('Server exited ' + code)));
    });
  };
  const stop = () => new Promise(resolve => { server.removeAllListeners('exit'); server.on('exit', resolve); server.kill(); });
  context.after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });
  await start();

  const cookie = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const { code } = await (await fetch(origin + '/api/pair', { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}' })).json();
  const { token } = await (await fetch(origin + '/device/pair', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'KITCHEN-PC', version: 4 }),
  })).json();
  const db = new DatabaseSync(join(dir, 'users', cookie.match(/bob=([a-f0-9]{32})\./)[1], 'bob.sqlite'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paired_devices WHERE token_hash = ?').get(token).n, 0, 'the raw token is never stored');
  db.close();

  await stop();
  await start();
  const offline = await (await fetch(origin + '/api/status', { headers: { cookie } })).json();
  assert.deepEqual(offline.device, { name: 'KITCHEN-PC', online: false, allFiles: false, canUseAllFiles: false }, 'remembered after restart');
  const poll = d => fetch(origin + '/device/poll', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' });
  assert.equal((await poll()).status, 200, 'the helper reconnects with its saved token');
  const back = await (await fetch(origin + '/api/status', { headers: { cookie } })).json();
  assert.deepEqual(back.device, { name: 'KITCHEN-PC', online: true, allFiles: false, canUseAllFiles: false });

  await fetch(origin + '/api/unpair', { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}' });
  await stop();
  await start();
  assert.equal((await poll()).status, 401, 'a disconnected helper stays disconnected after restart');
});
