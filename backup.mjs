// Keeps Bob's data safe when its folder is wiped.
//
// Replit gives a published app a fresh, empty file system every time it is published, so the SQLite
// files in data/ (the invite list and each person's own database) would be lost. This module copies
// them to Replit Object Storage every few minutes and when Bob shuts down, and copies them back when
// Bob starts with an empty data folder.
//
// Layout in the bucket (the prefix defaults to "bob/"):
//   bob/latest/files/access.sqlite, bob/latest/files/users/<key>/bob.sqlite
//   bob/latest/manifest.json   written last, so a restore never mixes two snapshots
//   bob/daily/YYYY-MM-DD/...   the first snapshot of each day, kept for BOB_BACKUP_KEEP_DAYS (14)
//
// The key files (secret.key, vapid.key) are never copied: in production they come from the
// BOB_SECRET and BOB_VAPID_PRIVATE_KEY secrets, and keeping them next to the encrypted Google
// sign-ins would defeat the encryption.
//
// With BOB_SECRET set (always, in production) every database is encrypted before it leaves this
// computer, so the bucket on its own shows nobody's email summaries, memories, or tasks. Only the
// same BOB_SECRET opens it again. Snapshots from before this are still read, and age out.

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const accountPattern = /^[a-f0-9]{32}$/;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const day = time => new Date(time).toISOString().slice(0, 10);

// Layout of an encrypted file: marker, 12-byte IV, 16-byte tag, then the AES-256-GCM body. The file's name
// is authenticated too, so one person's file can't be swapped for another's.
const marker = Buffer.from('BOBSEAL1');
const backupKey = env => {
  const secret = env.BOB_SECRET?.trim();
  return secret ? Buffer.from(hkdfSync('sha256', secret, '', 'bob backup v1', 32)) : null;
};

export function sealBackup(name, bytes, env = process.env) {
  const key = backupKey(env);
  if (!key) return bytes;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(name));
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([marker, iv, cipher.getAuthTag(), body]);
}

export function openBackup(name, bytes, env = process.env) {
  if (!bytes.subarray(0, marker.length).equals(marker)) return bytes; // From before backups were encrypted.
  const key = backupKey(env);
  const start = marker.length;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(start, start + 12), { authTagLength: 16 })
      .setAAD(Buffer.from(name)).setAuthTag(bytes.subarray(start + 12, start + 28));
    return Buffer.concat([decipher.update(bytes.subarray(start + 28)), decipher.final()]);
  } catch {
    throw new Error('Snapshot file could not be unlocked: ' + name + '. It is damaged, or BOB_SECRET is not the one it was saved with.');
  }
}

// Where the snapshots go. A folder (BOB_BACKUP_DIR) for tests and local runs; Replit Object Storage
// when published on Replit (or BOB_BACKUP=replit); nothing when neither applies.
export async function backupTarget(env = process.env) {
  const mode = (env.BOB_BACKUP ?? '').trim().toLowerCase();
  if (mode === 'off') return null;
  if (env.BOB_BACKUP_DIR?.trim()) return folderTarget(env.BOB_BACKUP_DIR.trim());
  if (mode === 'replit' || (!mode && env.REPLIT_DEPLOYMENT)) return replitTarget(env.BOB_BACKUP_BUCKET?.trim() || undefined);
  if (mode) throw new Error('BOB_BACKUP must be "replit" or "off".');
  return null;
}

export function folderTarget(root) {
  mkdirSync(root, { recursive: true });
  const pathOf = name => {
    const path = join(root, ...name.split('/'));
    if (relative(root, path).startsWith('..')) throw new Error('Invalid backup name.');
    return path;
  };
  return {
    kind: 'folder',
    async put(name, bytes) {
      const path = pathOf(name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path + '.part', bytes);
      renameSync(path + '.part', path);
    },
    async get(name) {
      const path = pathOf(name);
      return existsSync(path) ? readFileSync(path) : null;
    },
    async list(prefix) {
      const names = [];
      const walk = dir => {
        if (!existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) walk(path);
          else if (!entry.name.endsWith('.part')) names.push(relative(root, path).split(sep).join('/'));
        }
      };
      walk(root);
      return names.filter(name => name.startsWith(prefix));
    },
    async remove(name) { rmSync(pathOf(name), { force: true }); },
  };
}

export async function replitTarget(bucketId) {
  const { Client } = await import('@replit/object-storage');
  const client = new Client(bucketId ? { bucketId } : undefined);
  const check = (result, what) => {
    if (!result.ok) throw new Error('Object Storage ' + what + ' failed: ' + (result.error?.message ?? result.error));
    return result.value;
  };
  // Reach the bucket now, so a missing bucket shows up at start with a clear message.
  try {
    check(await client.exists('bob/latest/manifest.json'), 'check');
  } catch (error) {
    throw new Error('Replit Object Storage is not set up for Bob. Create a bucket in the Object Storage tool, then publish again. (' + error.message + ')');
  }
  return {
    kind: 'replit',
    async put(name, bytes) { check(await client.uploadFromBytes(name, bytes), 'upload of ' + name); },
    async get(name) {
      if (!check(await client.exists(name), 'lookup of ' + name)) return null;
      const value = check(await client.downloadAsBytes(name), 'download of ' + name);
      return Array.isArray(value) ? value[0] : value;
    },
    async list(prefix) { return check(await client.list({ prefix }), 'listing').map(item => item.name); },
    async remove(name) { check(await client.delete(name, { ignoreNotFound: true }), 'delete of ' + name); },
  };
}

// The database files Bob keeps: the invite list and one file per person.
export function databaseFiles(dataDir) {
  const files = [];
  if (existsSync(join(dataDir, 'access.sqlite'))) files.push('access.sqlite');
  const users = join(dataDir, 'users');
  if (existsSync(users)) {
    for (const key of readdirSync(users).sort()) {
      if (accountPattern.test(key) && existsSync(join(users, key, 'bob.sqlite'))) files.push('users/' + key + '/bob.sqlite');
    }
  }
  return files;
}

// Before Bob opens any database: if the data folder holds none and a snapshot exists, bring it back.
// Returns what happened. Throws when the storage can't be read, so Bob doesn't start empty and later
// replace a good snapshot with an empty one.
export async function restoreIfEmpty({ dataDir, target, prefix = 'bob/' }) {
  if (!target) return { restored: false, reason: 'no backup storage' };
  if (databaseFiles(dataDir).length) return { restored: false, reason: 'data folder already has databases' };
  const raw = await target.get(prefix + 'latest/manifest.json');
  if (!raw) return { restored: false, reason: 'no snapshot yet' };
  const manifest = JSON.parse(raw.toString('utf8'));
  const staging = join(dataDir, '.restore');
  rmSync(staging, { recursive: true, force: true });
  for (const file of manifest.files) {
    if (!isDatabaseName(file.name)) throw new Error('Unexpected file in snapshot: ' + file.name);
    const stored = await target.get(prefix + 'latest/files/' + file.name);
    const bytes = stored && openBackup(file.name, stored);
    if (!bytes || sha256(bytes) !== file.sha256) throw new Error('Snapshot file is missing or damaged: ' + file.name);
    const path = join(staging, ...file.name.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { mode: 0o600 });
  }
  // Every file checked out, so move them into place together.
  for (const file of manifest.files) {
    const path = join(dataDir, ...file.name.split('/'));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    renameSync(join(staging, ...file.name.split('/')), path);
  }
  rmSync(staging, { recursive: true, force: true });
  return { restored: true, files: manifest.files.length, saved: manifest.saved };
}

const isDatabaseName = name => name === 'access.sqlite' || /^users\/[a-f0-9]{32}\/bob\.sqlite$/.test(name);

// Copies every database to the target. A consistent copy of each file is made with VACUUM INTO
// (safe while Bob is writing), and only files that changed since the last snapshot are uploaded.
export function snapshotter({ dataDir, target, DatabaseSync, prefix = 'bob/', keepDays = 14, now = () => Date.now(), log = console }) {
  const uploaded = new Map();
  let running = null;
  let lastDaily = null;
  let lastResult = null;
  let lastManifest = null;

  async function snapshot() {
    const time = now();
    const work = join(dataDir, '.snapshot');
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true, mode: 0o700 });
    const files = [];
    try {
      for (const name of databaseFiles(dataDir)) {
        const copy = join(work, name.replaceAll('/', '_'));
        const db = new DatabaseSync(join(dataDir, ...name.split('/')));
        try { db.exec('VACUUM INTO ' + sqlString(copy)); } finally { db.close(); }
        const bytes = readFileSync(copy);
        files.push({ name, bytes, sha256: sha256(bytes) });
      }
      let changed = 0;
      for (const file of files) {
        if (uploaded.get(file.name) === file.sha256) continue;
        await target.put(prefix + 'latest/files/' + file.name, sealBackup(file.name, file.bytes));
        uploaded.set(file.name, file.sha256);
        changed++;
      }
      const listing = files.map(({ name, sha256, bytes }) => ({ name, sha256, bytes: bytes.length }));
      const manifest = { saved: new Date(time).toISOString(), files: listing };
      const daily = day(time);
      if (JSON.stringify(listing) !== lastManifest) {
        await target.put(prefix + 'latest/manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
        lastManifest = JSON.stringify(listing);
      }
      if (lastDaily !== daily) {
        for (const file of files) await target.put(prefix + 'daily/' + daily + '/files/' + file.name, sealBackup(file.name, file.bytes));
        await target.put(prefix + 'daily/' + daily + '/manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
        lastDaily = daily;
        await prune(time);
      }
      lastResult = { saved: manifest.saved, files: files.length, uploaded: changed };
      return lastResult;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  async function prune(time) {
    const oldest = day(time - (keepDays - 1) * 86400000);
    for (const name of await target.list(prefix + 'daily/')) {
      const date = name.slice((prefix + 'daily/').length, (prefix + 'daily/').length + 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date < oldest) await target.remove(name);
    }
  }

  return {
    // Runs one snapshot. Calls made while one is running wait for it and then run again,
    // so a shutdown snapshot always includes the latest writes.
    async run() {
      while (running) await running.catch(() => {});
      running = snapshot();
      try { return await running; } finally { running = null; }
    },
    // Snapshots on a timer. Failures are logged, and the next tick tries again.
    every(ms) {
      const timer = setInterval(() => { this.run().catch(error => log.error('Backup:', error.message)); }, ms);
      timer.unref();
      return timer;
    },
    status: () => lastResult,
  };
}

const sqlString = value => "'" + String(value).replaceAll("'", "''") + "'";

// In production the two keys must come from secrets: a key made in the data folder disappears with it.
// Without BOB_SECRET every person would come back to an empty Bob, and their Google sign-ins could not
// be unlocked. Without BOB_VAPID_PRIVATE_KEY every phone would stop getting reminders.
export function missingProductionSecrets(env = process.env) {
  if (!env.REPLIT_DEPLOYMENT && env.NODE_ENV !== 'production') return [];
  return ['BOB_SECRET', 'BOB_VAPID_PRIVATE_KEY'].filter(name => !env[name]?.trim());
}
