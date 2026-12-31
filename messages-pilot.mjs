// Private, read-only Messages pilot. Only user-chosen labels and fixed signal types reach Bob;
// no raw message body, Apple credentials, phone number, chat GUID or attachment is stored here.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
const day = 86400000;
const digest = s => createHash('sha256').update(s).digest('hex');
const signals = Object.freeze({
  urgent: 'A new text may need prompt attention. Check Messages.',
  reply: 'A new text appears to ask for a response. Check Messages.',
  deadline: 'A new text may involve a deadline or appointment. Check Messages.',
});
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function messagesPilot(db, clock = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS messages_pilot_device (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), hash TEXT NOT NULL, paired INTEGER NOT NULL, seen INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages_pilot_events (
    id TEXT PRIMARY KEY, event TEXT NOT NULL UNIQUE, label TEXT NOT NULL, signal TEXT NOT NULL,
    created INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0
  );`);
  const device = () => db.prepare('SELECT * FROM messages_pilot_device WHERE singleton=1').get();
  const purge = () => db.prepare('DELETE FROM messages_pilot_events WHERE created < ?').run(clock() - 7 * day);
  return {
    cleanup: purge,
    pair(accountKey) {
      if (device()) fail(409, 'Disconnect the current Messages pilot before pairing another device.');
      const token = accountKey + '.' + randomBytes(32).toString('hex');
      db.prepare('INSERT INTO messages_pilot_device VALUES (1, ?, ?, 0)').run(digest(token), clock());
      return { token };
    },
    revoke() {
      db.exec('DELETE FROM messages_pilot_device; DELETE FROM messages_pilot_events;');
    },
    authenticated(token) { return !!device() && device().hash === digest(token); },
    heartbeat(token) {
      if (!this.authenticated(token)) fail(401, 'Messages pilot is disconnected.');
      db.prepare('UPDATE messages_pilot_device SET seen=? WHERE singleton=1').run(clock());
    },
    event(token, input) {
      if (!this.authenticated(token)) fail(401, 'Messages pilot is disconnected.');
      if (!input || typeof input !== 'object' || Object.keys(input).sort().join(',') !== 'at,id,label,signal' ||
          !/^[a-f0-9]{64}$/.test(input.id ?? '') ||
          typeof input.label !== 'string' || !input.label.trim() || input.label.length > 40 ||
          /[\u0000-\u001f\u007f<>]/.test(input.label) || (typeof input.signal !== 'string' || !Object.hasOwn(signals, input.signal)) ||
          !Number.isSafeInteger(input.at) || input.at < clock() - day || input.at > clock() + 300000) {
        fail(400, 'Invalid Messages pilot signal.');
      }
      purge();
      this.heartbeat(token);
      if (db.prepare('SELECT 1 FROM messages_pilot_events WHERE event=?').get(input.id)) return { duplicate: true };
      // Restrict the volume even if a device is noisy or compromised.
      if (db.prepare('SELECT COUNT(*) AS n FROM messages_pilot_events WHERE created >= ?').get(clock() - day).n >= 100)
        fail(429, 'Daily Messages pilot signal limit reached.');
      db.prepare('INSERT INTO messages_pilot_events (id,event,label,signal,created) VALUES (?,?,?,?,?)')
        .run(randomUUID(), input.id, input.label.trim(), input.signal, clock());
      return { accepted: true };
    },
    status() {
      purge();
      const row = device();
      return { connected: !!row, online: !!row?.seen && clock() - row.seen < 180000,
        lastSeen: row?.seen || null, notices: row ? db.prepare('SELECT id,label,signal,created FROM messages_pilot_events WHERE dismissed=0 ORDER BY created DESC LIMIT 10').all().reverse()
          .map(row => ({ id: 'messages:' + row.id, title: '💬 ' + row.label, body: signals[row.signal], created: row.created, url: '/#connections' })) : [] };
    },
    dismiss(id) {
      return db.prepare('UPDATE messages_pilot_events SET dismissed=1 WHERE id=?').run(id.replace(/^messages:/, '')).changes > 0;
    },
  };
}
