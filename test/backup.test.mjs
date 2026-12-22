// Bob's data must survive Replit wiping the data folder on every publish.
// These tests use a folder in place of Replit Object Storage (BOB_BACKUP_DIR); the code path after the
// storage call is the same. Talking to real Object Storage still needs one publish on Replit.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createECDH } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { backupTarget, databaseFiles, folderTarget, missingProductionSecrets, openBackup, restoreIfEmpty, sealBackup, snapshotter } from '../backup.mjs';
import { tokenVault } from '../token-vault.mjs';

const quiet = { error() {} };
const vapidKey = () => { const ecdh = createECDH('prime256v1'); ecdh.generateKeys(); return ecdh.getPrivateKey().toString('base64url'); };

function makeDatabase(dataDir, name, rows) {
  const path = join(dataDir, ...name.split('/'));
  mkdirSync(join(path, '..'), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS notes (text TEXT NOT NULL)');
  for (const text of rows) db.prepare('INSERT INTO notes VALUES (?)').run(text);
  return db;
}
const notes = path => {
  const db = new DatabaseSync(path);
  try { return db.prepare('SELECT text FROM notes ORDER BY rowid').all().map(row => row.text); } finally { db.close(); }
};

test('a snapshot comes back into an empty data folder, keys and all', async context => {
  const root = await mkdtemp(join(tmpdir(), 'bob-backup-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  const target = folderTarget(join(root, 'bucket'));
  const key = 'a'.repeat(32);

  const access = makeDatabase(dataDir, 'access.sqlite', ['owner']);
  const person = makeDatabase(dataDir, 'users/' + key + '/bob.sqlite', ['call Mom at 5']);
  // A Google sign-in, sealed with BOB_SECRET, must still open after the restore.
  const before = process.env.BOB_SECRET;
  process.env.BOB_SECRET = 'test secret that stays the same';
  context.after(() => { if (before === undefined) delete process.env.BOB_SECRET; else process.env.BOB_SECRET = before; });
  tokenVault(person, dataDir).sync({ id: 'me', google: { value: 'token-1', refresh: 'r', expires: Date.now() + 1e6 } });
  writeFileSync(join(dataDir, 'secret.key'), 'never copied');

  const snaps = snapshotter({ dataDir, target, DatabaseSync, log: quiet });
  const first = await snaps.run();
  assert.deepEqual([first.files, first.uploaded], [2, 2]);
  assert.equal((await snaps.run()).uploaded, 0, 'nothing changed, nothing uploaded');
  person.prepare('INSERT INTO notes VALUES (?)').run('written after the first snapshot');
  assert.equal((await snaps.run()).uploaded, 1, 'only the changed database is uploaded');
  assert.ok(!(await target.list('bob/')).some(name => name.includes('secret.key')), 'key files are never copied');
  access.close();
  person.close();

  // The publish: a brand-new, empty data folder.
  const fresh = join(root, 'fresh');
  const restored = await restoreIfEmpty({ dataDir: fresh, target });
  assert.equal(restored.restored, true);
  assert.deepEqual(databaseFiles(fresh), ['access.sqlite', 'users/' + key + '/bob.sqlite']);
  assert.deepEqual(notes(join(fresh, 'users', key, 'bob.sqlite')), ['call Mom at 5', 'written after the first snapshot']);
  const reopened = new DatabaseSync(join(fresh, 'users', key, 'bob.sqlite'));
  const session = { id: 'me' };
  tokenVault(reopened, fresh).load(session);
  assert.equal(session.google.value, 'token-1', 'the Google sign-in opens with the same BOB_SECRET');
  reopened.close();
  assert.equal(existsSync(join(fresh, '.restore')), false);

  // A folder that already has databases is left alone.
  assert.equal((await restoreIfEmpty({ dataDir: fresh, target })).restored, false);
});

test('with BOB_SECRET, nothing readable reaches the bucket, and only the same secret opens it', async context => {
  const root = await mkdtemp(join(tmpdir(), 'bob-backup-'));
  const before = process.env.BOB_SECRET;
  context.after(() => { if (before === undefined) delete process.env.BOB_SECRET; else process.env.BOB_SECRET = before; return rm(root, { recursive: true, force: true }); });
  const dataDir = join(root, 'data');
  const bucket = join(root, 'bucket');
  const target = folderTarget(bucket);
  makeDatabase(dataDir, 'access.sqlite', ['call Mom at 5']).close();
  const stored = folder => readFileSync(join(bucket, 'bob', ...folder, 'files', 'access.sqlite'));

  // A snapshot from before encryption still comes back.
  delete process.env.BOB_SECRET;
  await snapshotter({ dataDir, target, DatabaseSync, log: quiet }).run();
  assert.match(stored(['latest']).toString('latin1'), /call Mom at 5/);
  process.env.BOB_SECRET = 'the real secret';
  assert.equal((await restoreIfEmpty({ dataDir: join(root, 'old'), target })).restored, true);

  // The first run of the new version replaces the readable copies, today's daily one included.
  await snapshotter({ dataDir, target, DatabaseSync, log: quiet }).run();
  for (const folder of [['latest'], ['daily', new Date().toISOString().slice(0, 10)]]) assert.doesNotMatch(stored(folder).toString('latin1'), /call Mom|SQLite/);
  assert.equal((await restoreIfEmpty({ dataDir: join(root, 'fresh'), target })).restored, true);
  assert.deepEqual(notes(join(root, 'fresh', 'access.sqlite')), ['call Mom at 5']);

  process.env.BOB_SECRET = 'another secret';
  await assert.rejects(restoreIfEmpty({ dataDir: join(root, 'wrong'), target }), /BOB_SECRET is not the one/);
  assert.deepEqual(databaseFiles(join(root, 'wrong')), []);
  const env = { BOB_SECRET: 'x' };
  assert.throws(() => openBackup('users/b/bob.sqlite', sealBackup('users/a/bob.sqlite', Buffer.from('hi'), env), env), /could not be unlocked/, 'files can’t be swapped');
});

test('a damaged snapshot stops the restore instead of starting with half the data', async context => {
  const root = await mkdtemp(join(tmpdir(), 'bob-backup-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  const bucket = join(root, 'bucket');
  const target = folderTarget(bucket);
  makeDatabase(dataDir, 'access.sqlite', ['owner']).close();
  await snapshotter({ dataDir, target, DatabaseSync, log: quiet }).run();
  writeFileSync(join(bucket, 'bob', 'latest', 'files', 'access.sqlite'), 'not a database');
  const fresh = join(root, 'fresh');
  await assert.rejects(restoreIfEmpty({ dataDir: fresh, target }), /missing or damaged/);
  assert.deepEqual(databaseFiles(fresh), [], 'nothing half-restored');
  assert.equal((await restoreIfEmpty({ dataDir: fresh, target: folderTarget(join(root, 'empty')) })).reason, 'no snapshot yet');
});

test('daily copies are kept for 14 days', async context => {
  const root = await mkdtemp(join(tmpdir(), 'bob-backup-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  const target = folderTarget(join(root, 'bucket'));
  const db = makeDatabase(dataDir, 'access.sqlite', []);
  let time = Date.parse('2026-12-01T12:00:00Z');
  const snaps = snapshotter({ dataDir, target, DatabaseSync, now: () => time, log: quiet });
  for (let i = 0; i < 20; i++) {
    db.prepare('INSERT INTO notes VALUES (?)').run('day ' + i);
    await snaps.run();
    time += 86400000;
  }
  db.close();
  const days = [...new Set((await target.list('bob/daily/')).map(name => name.split('/')[2]))].sort();
  assert.equal(days.length, 14);
  assert.equal(days[0], '2026-12-07');
  assert.equal(days.at(-1), '2026-12-20');
});

test('published Bob needs both keys as secrets, and picks Object Storage by itself', async () => {
  assert.deepEqual(missingProductionSecrets({}), [], 'local runs can make their own keys');
  assert.deepEqual(missingProductionSecrets({ REPLIT_DEPLOYMENT: '1' }), ['BOB_SECRET', 'BOB_VAPID_PRIVATE_KEY']);
  assert.deepEqual(missingProductionSecrets({ REPLIT_DEPLOYMENT: '1', BOB_SECRET: 'x', BOB_VAPID_PRIVATE_KEY: ' ' }), ['BOB_VAPID_PRIVATE_KEY']);
  assert.equal(await backupTarget({}), null);
  assert.equal(await backupTarget({ REPLIT_DEPLOYMENT: '1', BOB_BACKUP: 'off' }), null);
  // Away from Replit there is no bucket to reach, so published Bob would stop with a clear message.
  await assert.rejects(backupTarget({ REPLIT_DEPLOYMENT: '1' }), /Create a bucket in the Object Storage tool/);
  await assert.rejects(backupTarget({ BOB_BACKUP: 'dropbox' }), /BOB_BACKUP/);
});

async function freePort() {
  const probe = netServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

test('published Bob refuses to start without its secrets', async () => {
  const child = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, REPLIT_DEPLOYMENT: '1',
    BOB_SECRET: '', BOB_VAPID_PRIVATE_KEY: '', BOB_DATA: join(tmpdir(), 'bob-never-used'), BOB_PORT: String(await freePort()) } });
  let log = '';
  child.stderr.on('data', chunk => { log += chunk; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1);
  assert.match(log, /BOB_SECRET and BOB_VAPID_PRIVATE_KEY/);
});

test('logins, memory, chat and reminders survive the data folder being wiped', { timeout: 60000 }, async context => {
  const root = await mkdtemp(join(tmpdir(), 'bob-wipe-'));
  const dataDir = join(root, 'data');
  const bucket = join(root, 'bucket');
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const env = { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dataDir,
    BOB_BACKUP_DIR: bucket, BOB_BACKUP_EVERY_MS: '300', BOB_SECRET: 'a secret kept in Replit Secrets', BOB_VAPID_PRIVATE_KEY: vapidKey(),
    OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' };
  let server;
  let log = '';
  async function start() {
    server = spawn(process.execPath, ['server.mjs'], { env });
    server.stdout.on('data', chunk => { log += chunk; });
    server.stderr.on('data', chunk => { log += chunk; });
    const end = Date.now() + 15000;
    for (;;) {
      try { if ((await fetch(origin + '/healthz')).ok) return; } catch {}
      if (Date.now() > end) throw new Error('Bob did not start.\n' + log);
      await sleep(100);
    }
  }
  async function stop(signal) {
    const exited = once(server, 'exit');
    server.kill(signal);
    await exited;
  }
  context.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) await stop('SIGKILL');
    await rm(root, { recursive: true, force: true });
  });

  await start();
  const cookie = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  async function call(path, data) {
    const response = await fetch(origin + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, 200, path + ': ' + JSON.stringify(result) + '\n' + log);
    return result;
  }
  await call('memory/save', { text: 'My sister Jo lives in Denver' });
  await call('companion/turn', { role: 'user', text: 'Hello Bob' });
  const due = Date.now() + 86400000;
  await call('checkins/add', { kind: 'reminder', text: 'Call Mom', due });

  // 1. Bob crashes with no chance to save; the timed snapshot (every 300 ms here) has it.
  await sleep(1500);
  await stop('SIGKILL');
  await rm(dataDir, { recursive: true, force: true });
  await start();
  assert.match(log, /restored 2 database\(s\)/);
  let companion = await call('companion');
  assert.deepEqual(companion.memories.map(memory => memory.text), ['My sister Jo lives in Denver']);
  assert.deepEqual(companion.turns.map(turn => turn.text), ['Hello Bob']);
  assert.deepEqual((await call('checkins')).upcoming.map(row => [row.text, row.due]), [['Call Mom', due]]);
  const status = await fetch(origin + '/api/status', { headers: { cookie } });
  assert.equal(status.headers.get('set-cookie'), null, 'the same login still works, no new guest account');

  // 2. Publishing stops Bob politely (SIGTERM): the newest change is saved on the way out.
  await call('memory/save', { text: 'I like crossword puzzles' });
  await stop('SIGTERM');
  assert.match(log, /saved 2 database\(s\) before stopping/);
  await rm(dataDir, { recursive: true, force: true });
  await start();
  companion = await call('companion');
  assert.deepEqual(companion.memories.map(memory => memory.text).sort(), ['I like crossword puzzles', 'My sister Jo lives in Denver']);
  const manifest = JSON.parse(readFileSync(join(bucket, 'bob', 'latest', 'manifest.json'), 'utf8'));
  assert.equal(manifest.files.length, 2);
});
