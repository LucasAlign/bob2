// The approval step for anything that reaches other people or destroys something: sending email, deleting
// email, deleting events, and changing events other people are invited to.
//
// A route never does those things itself. It stores the exact action here and answers { approval }. The
// person reads what will happen and presses Yes, and only then does the server run what was stored. What
// runs is the saved copy, never something the page (or the AI) sends along with the Yes. An approval works
// once and runs out after ten minutes. A changed email or event needs a new one.

import { randomUUID } from 'node:crypto';

export const approvalMinutes = 10;
const problem = (status, message) => Object.assign(new Error(message), { status });
const line = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);

export function approvalStore(db, { seal, open }) {
  db.exec(`CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, action TEXT, status TEXT NOT NULL,
    created INTEGER NOT NULL, expires INTEGER NOT NULL, answered INTEGER)`);
  // What was asked and how it ended is kept for a month. The action itself is dropped as soon as it is answered.
  const tidy = now => {
    db.prepare("UPDATE approvals SET status = 'expired', action = NULL WHERE status = 'waiting' AND expires <= ?").run(now);
    db.prepare('DELETE FROM approvals WHERE created < ?').run(now - 30 * 86400000);
  };
  return {
    // `action` is everything needed to run it later. `lines` tells the person what exactly will happen.
    ask(kind, action, { title, lines = [], yes = 'Yes, do it' }, now = Date.now()) {
      tidy(now);
      const id = randomUUID();
      db.prepare("INSERT INTO approvals VALUES (?, ?, ?, ?, 'waiting', ?, ?, NULL)")
        .run(id, kind, line(title), seal(action), now, now + approvalMinutes * 60000);
      return { approval: { id, title: line(title), lines: lines.filter(Boolean).map(line).slice(0, 30), yes } };
    },
    // Takes the approval, so a second Yes (or a second tab) finds nothing left to run.
    take(id, now = Date.now()) {
      tidy(now);
      const row = db.prepare('SELECT * FROM approvals WHERE id = ?').get(String(id ?? ''));
      if (!row) throw problem(404, 'Bob isn’t waiting for an answer to that any more. Please start again.');
      if (row.status === 'expired') throw problem(410, 'That question is more than ' + approvalMinutes + ' minutes old, so nothing was done. Please start again.');
      const taken = db.prepare("UPDATE approvals SET status = 'approved', action = NULL, answered = ? WHERE id = ? AND status = 'waiting'").run(now, row.id);
      if (!taken.changes) throw problem(409, 'That was already answered.');
      return { kind: row.kind, title: row.title, action: open(row.action) };
    },
    failed: id => { db.prepare("UPDATE approvals SET status = 'failed' WHERE id = ?").run(id); },
    decline: (id, now = Date.now()) => db.prepare("UPDATE approvals SET status = 'declined', action = NULL, answered = ? WHERE id = ? AND status = 'waiting'")
      .run(now, String(id ?? '')).changes > 0,
    recent: () => db.prepare('SELECT id, kind, title, status, created, answered FROM approvals ORDER BY created DESC LIMIT 50').all(),
  };
}
