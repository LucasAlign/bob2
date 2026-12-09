// Every person gets their own folder and their own SQLite file under data/users/<key>/.
// Nothing is shared between people: Google sign-ins, the paired computer, tasks, memory backups,
// and the agent's self-tuning all live in that person's file.
//
// Request code reads `db`, `vault`, and so on through scoped() proxies, which point at the
// database of the person the current request belongs to (tracked with AsyncLocalStorage).

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const keyPattern = /^[a-f0-9]{32}$/;

export function accountStore({ dataDir, secret, DatabaseSync, setup }) {
  const usersDir = join(dataDir, 'users');
  mkdirSync(usersDir, { recursive: true });
  const store = new AsyncLocalStorage();
  const open = new Map();
  const fileFor = key => join(usersDir, key, 'bob.sqlite');

  function load(key) {
    if (!keyPattern.test(key)) throw new Error('Invalid account.');
    if (open.has(key)) return open.get(key);
    mkdirSync(join(usersDir, key), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(fileFor(key));
    db.exec('PRAGMA journal_mode = WAL');
    const account = { key, db };
    Object.assign(account, setup(db, account));
    open.set(key, account);
    return account;
  }

  return {
    // The same Google account always maps to the same folder; the key reveals nothing about the email.
    keyFor: (kind, id) => createHmac('sha256', secret).update(kind + ':' + id).digest('hex').slice(0, 32),
    // Opens a person's database, creating it on first sign-in.
    create: load,
    // Opens only databases that already exist, so a made-up key never creates a folder.
    find: key => (keyPattern.test(key ?? '') && (open.has(key) || existsSync(fileFor(key))) ? load(key) : null),
    run: (account, fn) => store.run(account, fn),
    current: () => store.getStore() ?? null,
    all: () => [...open.values()],
    openAll() {
      for (const name of readdirSync(usersDir)) if (keyPattern.test(name) && existsSync(fileFor(name))) load(name);
    },
    scoped(name) {
      return new Proxy({}, {
        get(_, property) {
          const account = store.getStore();
          if (!account) throw new Error('No signed-in account for ' + name + '.');
          const target = account[name];
          const value = target[property];
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
  };
}
