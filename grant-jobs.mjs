import { randomUUID } from 'node:crypto';
import { grantPacket, cleanGrants, deadlineReport, nextWeekly } from './public/grant-job-data.js';

const problem = (status, message) => Object.assign(new Error(message), { status });
const HOUR = 3_600_000;

export function grantJobs(db, clock = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS grant_job_inputs (owner TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS grant_schedules (owner TEXT PRIMARY KEY, enabled INTEGER NOT NULL, config TEXT NOT NULL, next INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS grant_jobs (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
      title TEXT NOT NULL, created INTEGER NOT NULL, input TEXT, result TEXT, seen INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS grant_jobs_queue ON grant_jobs(status, created);
    UPDATE grant_jobs SET status = 'Queued' WHERE status = 'Running';
  `);

  function scheduleFor(owner) {
    const row = db.prepare('SELECT * FROM grant_schedules WHERE owner = ?').get(owner);
    return row ? { ...JSON.parse(row.config), enabled: Boolean(row.enabled), next: row.next } : null;
  }

  function add(owner, kind, title, input, now) {
    const id = randomUUID();
    db.prepare(`INSERT INTO grant_jobs (id, owner, kind, status, title, created, input)
      VALUES (?, ?, ?, 'Queued', ?, ?, ?)`).run(id, owner, kind, title, now, JSON.stringify(input));
    return id;
  }

  function tick() {
    const now = clock();
    const due = db.prepare('SELECT * FROM grant_schedules WHERE enabled = 1 AND next <= ? LIMIT 40').all(now);
    for (const row of due) {
      const config = JSON.parse(row.config);
      const next = nextWeekly(config, now);
      db.exec('BEGIN IMMEDIATE');
      try {
        const change = db.prepare('UPDATE grant_schedules SET next = ? WHERE owner = ? AND next = ? AND enabled = 1').run(next, row.owner, row.next);
        if (change.changes) add(row.owner, 'deadline', 'Grant deadline check', config, now);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    const jobs = db.prepare("SELECT * FROM grant_jobs WHERE status = 'Queued' ORDER BY created LIMIT 12").all();
    for (const job of jobs) {
      const claimed = db.prepare("UPDATE grant_jobs SET status = 'Running' WHERE id = ? AND status = 'Queued'").run(job.id);
      if (!claimed.changes) continue;
      try {
        const input = JSON.parse(job.input);
        const saved = db.prepare('SELECT data FROM grant_job_inputs WHERE owner = ?').get(job.owner);
        const data = job.kind === 'deadline' ? deadlineReport(JSON.parse(saved?.data ?? '[]'), input, now) : grantPacket(input);
        db.prepare("UPDATE grant_jobs SET status = ?, result = ?, input = NULL WHERE id = ? AND status = 'Running'")
          .run(job.kind === 'packet' ? 'Needs review' : 'Ready', JSON.stringify(data), job.id);
      } catch {
        db.prepare("UPDATE grant_jobs SET status = 'Failed', result = ?, input = NULL WHERE id = ?")
          .run(JSON.stringify({ summary: 'Bob could not prepare this item. Start a new run to retry.' }), job.id);
      }
    }
    if (due.length || jobs.length) db.prepare(`DELETE FROM grant_jobs WHERE created < ?
      AND status IN ('Ready','Canceled','Failed')`).run(now - 90 * 24 * HOUR);
  }

  function dispatch(owner, method, input = {}) {
    const now = clock();
    if (method === 'status') {
      const rows = db.prepare('SELECT id, kind, status, title, created, result, seen FROM grant_jobs WHERE owner = ? ORDER BY created DESC, rowid DESC LIMIT 40').all(owner);
      return { schedule: scheduleFor(owner), jobs: rows.map(row => ({ ...row, result: JSON.parse(row.result ?? 'null') })) };
    }
    if (method === 'publish') {
      const data = cleanGrants(input.grants);
      db.prepare('INSERT INTO grant_job_inputs VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET data = excluded.data')
        .run(owner, JSON.stringify(data));
      return { ok: true };
    }
    if (method === 'schedule') {
      const { weekday, time, zone, days } = input;
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 || typeof time !== 'string' ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !Number.isInteger(days) || days < 1 || days > 60 || typeof zone !== 'string') {
        throw problem(400, 'Choose a weekday, time, and a look-ahead from 1 to 60 days.');
      }
      try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { throw problem(400, 'Choose a valid time zone.'); }
      const config = { weekday, time, zone, days };
      const next = nextWeekly(config, now);
      db.prepare('INSERT INTO grant_schedules VALUES (?, 1, ?, ?) ON CONFLICT(owner) DO UPDATE SET enabled = 1, config = excluded.config, next = excluded.next')
        .run(owner, JSON.stringify(config), next);
      return { schedule: scheduleFor(owner) };
    }
    if (method === 'pause') {
      db.prepare('UPDATE grant_schedules SET enabled = 0 WHERE owner = ?').run(owner);
      return { schedule: scheduleFor(owner) };
    }
    if (method === 'enqueue') {
      if (db.prepare("SELECT count(*) AS total FROM grant_jobs WHERE owner = ? AND status IN ('Queued','Running','Needs review')").get(owner).total >= 25) {
        throw problem(429, 'Review or cancel some queued work before starting another run.');
      }
      if (input.kind === 'deadline') {
        const schedule = scheduleFor(owner);
        let zone = schedule?.zone ?? input.zone ?? 'UTC';
        try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { zone = 'UTC'; }
        return { id: add(owner, 'deadline', 'Grant deadline check', { zone, days: schedule?.days ?? 14 }, now) };
      }
      let packet;
      try { packet = grantPacket(input.packet); } catch { throw problem(400, 'Choose a grant and review its packet details.'); }
      return { id: add(owner, 'packet', 'Grant packet · ' + packet.title, packet, now) };
    }
    const row = db.prepare('SELECT * FROM grant_jobs WHERE id = ? AND owner = ?')
      .get(typeof input.id === 'string' ? input.id : '', owner);
    if (!row) throw problem(404, 'This item is no longer in your queue.');
    if (method === 'seen') db.prepare('UPDATE grant_jobs SET seen = 1 WHERE id = ?').run(row.id);
    else if (method === 'approve' && row.status === 'Needs review') {
      db.prepare("UPDATE grant_jobs SET status = 'Ready', seen = 1 WHERE id = ?").run(row.id);
    } else if (method === 'cancel' && ['Queued', 'Needs review'].includes(row.status)) {
      db.prepare("UPDATE grant_jobs SET status = 'Canceled', input = NULL, result = NULL, seen = 1 WHERE id = ?").run(row.id);
    } else throw problem(409, 'This action is no longer available.');
    return { ok: true };
  }

  return { dispatch, tick };
}
