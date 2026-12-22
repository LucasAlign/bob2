// Proactive check-ins: reminders the person asked for, and gentle follow-ups Bob offers about things
// they mentioned ("How did the knee appointment go?"). Stored in that person's own database.

import { randomUUID } from 'node:crypto';

const kinds = ['reminder', 'follow-up'];
const day = 86400000;
export const repeats = { daily: day, weekly: 7 * day };

// "2026-12-10T17:00" in the person's time zone, as a timestamp.
export function zonedTime(local, timeZone) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local ?? '').trim());
  if (!match) return null;
  const [, y, m, d, h, mi] = match.map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const offset = at => {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timeZone || 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(at).map(part => [part.type, part.value]));
      return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(at / 1000) * 1000;
    } catch { return 0; }
  };
  let utc = guess - offset(guess);
  const second = offset(utc);
  if (second !== offset(guess)) utc = guess - second;
  return Number.isFinite(utc) ? utc : null;
}

export function checkinStore(db, clock = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS checkins (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, due INTEGER NOT NULL, created INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0)`);
  // Added later: a paused reminder is kept but not delivered; a repeating one moves to its next time when done.
  const columns = db.prepare('PRAGMA table_info(checkins)').all().map(column => column.name);
  if (!columns.includes('paused')) db.exec('ALTER TABLE checkins ADD COLUMN paused INTEGER NOT NULL DEFAULT 0');
  if (!columns.includes('repeat')) db.exec("ALTER TABLE checkins ADD COLUMN repeat TEXT NOT NULL DEFAULT ''");
  const fields = 'id, kind, text, due, paused, repeat';
  const next = (row, after) => {
    const step = repeats[row.repeat];
    let due = row.due;
    while (due <= after) due += step;
    return due;
  };
  return {
    add(kind, text, due, repeat = '') {
      const value = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
      if (!kinds.includes(kind) || !value || !Number.isFinite(due)) return null;
      // Never in the past by more than a minute, never more than a year out.
      const when = Math.min(Math.max(due, clock() - 60000), clock() + 366 * day);
      const every = kind === 'reminder' && Object.hasOwn(repeats, repeat) ? repeat : '';
      const same = db.prepare('SELECT * FROM checkins WHERE done = 0 AND kind = ? AND lower(text) = lower(?)').get(kind, value);
      if (same) {
        db.prepare('UPDATE checkins SET due = ?, repeat = ? WHERE id = ?').run(when, every, same.id);
        return { id: same.id, kind, text: same.text, due: when, paused: same.paused, repeat: every };
      }
      const entry = { id: randomUUID(), kind, text: value, due: when, paused: 0, repeat: every };
      db.prepare('INSERT INTO checkins (id, kind, text, due, created, done, paused, repeat) VALUES (?, ?, ?, ?, ?, 0, 0, ?)')
        .run(entry.id, kind, value, when, clock(), every);
      return entry;
    },
    get: id => db.prepare(`SELECT ${fields}, done FROM checkins WHERE id = ?`).get(id) ?? null,
    // Paused reminders are listed with upcoming ones, never as due.
    due: () => db.prepare(`SELECT ${fields} FROM checkins WHERE done = 0 AND paused = 0 AND due <= ? ORDER BY due LIMIT 10`).all(clock()),
    upcoming: () => db.prepare(`SELECT ${fields} FROM checkins WHERE done = 0 AND (due > ? OR paused = 1) ORDER BY due LIMIT 30`).all(clock()),
    // Reminders the server should deliver now (not paused, due, and not older than the cutoff).
    // Bob's own check-ins ("How did the dentist go?") are included when the person wants those too.
    deliverable: (since, followUps = false) => db.prepare(`SELECT ${fields} FROM checkins WHERE done = 0 AND paused = 0 AND (kind = 'reminder' OR ?) AND due <= ? AND due > ? ORDER BY due LIMIT 50`)
      .all(followUps ? 1 : 0, clock(), since),
    // A repeating reminder that was never answered moves on to its latest time, so the next one still goes out.
    advanceRepeats() {
      for (const row of db.prepare(`SELECT ${fields} FROM checkins WHERE done = 0 AND repeat != '' AND due <= ?`).all(clock())) {
        const step = repeats[row.repeat];
        if (!step || row.due + step > clock()) continue;
        db.prepare('UPDATE checkins SET due = ? WHERE id = ?').run(next(row, clock()) - step, row.id);
      }
    },
    done(id) {
      const row = db.prepare(`SELECT ${fields} FROM checkins WHERE id = ? AND done = 0`).get(id);
      if (!row) return false;
      if (repeats[row.repeat]) return db.prepare('UPDATE checkins SET due = ? WHERE id = ?').run(next(row, Math.max(clock(), row.due)), id).changes > 0;
      return db.prepare('UPDATE checkins SET done = 1 WHERE id = ?').run(id).changes > 0;
    },
    pause: (id, paused) => db.prepare('UPDATE checkins SET paused = ? WHERE id = ? AND done = 0').run(paused ? 1 : 0, id).changes > 0,
    snooze: (id, minutes) => db.prepare('UPDATE checkins SET due = ? WHERE id = ? AND done = 0')
      .run(clock() + Math.min(Math.max(Number(minutes) || 60, 5), 7 * 24 * 60) * 60000, id).changes > 0,
    remove: id => db.prepare('DELETE FROM checkins WHERE id = ?').run(id).changes > 0,
    cleanup: () => db.prepare('DELETE FROM checkins WHERE done = 1 AND due < ?').run(clock() - 30 * day),
  };
}
