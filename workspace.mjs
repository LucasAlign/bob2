import { randomBytes, createHash } from 'node:crypto';
import { validSnapshot } from './public/workspace-data.js';

const token = () => randomBytes(24).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const error = (status, message) => Object.assign(new Error(message), { status });

export function workspaces(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, owner TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspace_members (browser TEXT PRIMARY KEY, workspace TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspace_invites (hash TEXT PRIMARY KEY, workspace TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS browser_backups (browser TEXT PRIMARY KEY, data TEXT NOT NULL, saved TEXT NOT NULL);
  `);

  function current(browser) {
    return db.prepare(`SELECT w.* FROM workspaces w JOIN workspace_members m ON w.id = m.workspace WHERE m.browser = ?`).get(browser);
  }

  const pack = (row, browser) => row ? { id: row.id, owner: row.owner === browser, revision: row.revision, data: JSON.parse(row.data) } : null;

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (problem) { db.exec('ROLLBACK'); throw problem; }
  }

  function dataFor(input) {
    if (!validSnapshot(input.data)) throw error(400, 'Bob could not read this workspace.');
    const data = JSON.stringify(input.data);
    if (Buffer.byteLength(data) > 5_000_000) throw error(413, 'The workspace is too large to link.');
    return data;
  }

  return function workspace(browser, method, input = {}) {
    const row = current(browser);
    if (method === 'status') return { workspace: pack(row, browser) };
    // Automatic per-browser backup, so work kept in browser storage survives storage being cleared.
    if (method === 'backup') {
      const data = dataFor(input);
      const saved = new Date().toISOString();
      db.prepare('INSERT INTO browser_backups VALUES (?, ?, ?) ON CONFLICT(browser) DO UPDATE SET data = excluded.data, saved = excluded.saved')
        .run(browser, data, saved);
      return { saved };
    }
    if (method === 'backup-status') {
      const backup = db.prepare('SELECT data, saved FROM browser_backups WHERE browser = ?').get(browser);
      return { backup: backup ? { saved: backup.saved, data: input.includeData ? JSON.parse(backup.data) : undefined,
        items: Object.keys(JSON.parse(backup.data)).length } : null };
    }
    if (method === 'create') {
      if (row) throw error(409, 'This browser is already linked.');
      const previous = db.prepare('SELECT id FROM workspaces WHERE owner = ?').get(browser);
      const data = dataFor(input);
      return transaction(() => {
        const id = previous?.id ?? token();
        if (previous) db.prepare('UPDATE workspaces SET data = ?, revision = revision + 1 WHERE id = ?').run(data, id);
        else db.prepare('INSERT INTO workspaces VALUES (?, ?, 1, ?)').run(id, browser, data);
        db.prepare('INSERT INTO workspace_members VALUES (?, ?)').run(browser, id);
        return { workspace: pack(current(browser), browser) };
      });
    }
    if (method === 'join') {
      if (row) throw error(409, 'Unlink this browser before joining another workspace.');
      if (typeof input.code !== 'string' || !/^[\w-]{32}$/.test(input.code)) throw error(400, 'Enter a valid invitation code.');
      return transaction(() => {
        const hash = digest(input.code);
        const invite = db.prepare('SELECT * FROM workspace_invites WHERE hash = ? AND expires > ?').get(hash, Date.now());
        if (!invite) throw error(404, 'This invitation expired or was already used.');
        db.prepare('DELETE FROM workspace_invites WHERE hash = ?').run(hash);
        db.prepare('INSERT INTO workspace_members VALUES (?, ?)').run(browser, invite.workspace);
        return { workspace: pack(current(browser), browser) };
      });
    }
    if (!row) throw error(404, 'This browser is not linked to a workspace.');
    if (method === 'save') {
      const result = db.prepare('UPDATE workspaces SET data = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(dataFor(input), row.id, Number.isSafeInteger(input.revision) ? input.revision : -1);
      if (!result.changes) throw error(409, 'Another device saved first. Check for updates and try again.');
      return { workspace: pack(current(browser), browser) };
    }
    if (method === 'invite' || method === 'revoke') {
      if (row.owner !== browser) throw error(403, 'Use the browser that created this workspace.');
      return transaction(() => {
        db.prepare('DELETE FROM workspace_invites WHERE workspace = ? OR expires <= ?').run(row.id, Date.now());
        if (method === 'revoke') {
          db.prepare('DELETE FROM workspace_members WHERE workspace = ? AND browser <> ?').run(row.id, browser);
          return { ok: true };
        }
        const code = token();
        db.prepare('INSERT INTO workspace_invites VALUES (?, ?, ?)').run(digest(code), row.id, Date.now() + 10 * 60_000);
        return { code };
      });
    }
    if (method === 'leave') {
      if (row.owner === browser) throw error(403, 'The owner can unlink the other devices.');
      db.prepare('DELETE FROM workspace_members WHERE browser = ?').run(browser);
      return { ok: true };
    }
    throw error(404, 'Unknown workspace action.');
  };
}
