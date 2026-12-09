// Proactive check-ins: reminders the person asked for, and gentle follow-ups Bob offers about things
// they mentioned ("How did the knee appointment go?"). Stored in that person's own database.

import { randomUUID } from 'node:crypto';

const kinds = ['reminder', 'follow-up'];
const day = 86400000;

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
  return {
    add(kind, text, due) {
      const value = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
      if (!kinds.includes(kind) || !value || !Number.isFinite(due)) return null;
      // Never in the past by more than a minute, never more than a year out.
      const when = Math.min(Math.max(due, clock() - 60000), clock() + 366 * day);
      const same = db.prepare('SELECT * FROM checkins WHERE done = 0 AND kind = ? AND lower(text) = lower(?)').get(kind, value);
      if (same) {
        db.prepare('UPDATE checkins SET due = ? WHERE id = ?').run(when, same.id);
        return { ...same, due: when };
      }
      const entry = { id: randomUUID(), kind, text: value, due: when, created: clock(), done: 0 };
      db.prepare('INSERT INTO checkins VALUES (?, ?, ?, ?, ?, ?)').run(entry.id, kind, value, when, entry.created, 0);
      return entry;
    },
    due: () => db.prepare('SELECT id, kind, text, due FROM checkins WHERE done = 0 AND due <= ? ORDER BY due LIMIT 10').all(clock()),
    upcoming: () => db.prepare('SELECT id, kind, text, due FROM checkins WHERE done = 0 AND due > ? ORDER BY due LIMIT 30').all(clock()),
    done: id => db.prepare('UPDATE checkins SET done = 1 WHERE id = ?').run(id).changes > 0,
    snooze: (id, minutes) => db.prepare('UPDATE checkins SET due = ? WHERE id = ? AND done = 0')
      .run(clock() + Math.min(Math.max(Number(minutes) || 60, 5), 7 * 24 * 60) * 60000, id).changes > 0,
    remove: id => db.prepare('DELETE FROM checkins WHERE id = ?').run(id).changes > 0,
    cleanup: () => db.prepare('DELETE FROM checkins WHERE done = 1 AND due < ?').run(clock() - 30 * day),
  };
}
