// Delivers due reminders from the server, so they arrive with every Bob tab closed.
//
// Everything lives in the person's own database, so a restart or redeploy (with the data folder kept)
// picks up where it left off. Each (reminder, due time, device) is delivered at most once on success;
// failures are retried with backoff, and a device the push service says is gone is removed.
// A delivery is only marked "accepted" when the push service accepted it. That is what Bob shows;
// it never claims the person saw it.

import { randomUUID } from 'node:crypto';
import { pushEndpoint, sendPush } from './push.mjs';

const minute = 60000;
const lateAfter = 10 * minute;
const giveUpAfter = 12 * 60 * minute; // Older than this when Bob comes back: shown in the app, not pushed.
const maxAttempts = 6;

export function deliveryStore(db, clock = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS push_devices (
      id TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      label TEXT NOT NULL, created INTEGER NOT NULL, last_ok INTEGER, failures INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS deliveries (
      checkin TEXT NOT NULL, due INTEGER NOT NULL, device TEXT NOT NULL, status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0, error TEXT, updated INTEGER NOT NULL,
      PRIMARY KEY (checkin, due, device));`);

  const devices = () => db.prepare('SELECT id, endpoint, p256dh, auth, label, created, last_ok AS lastOk, failures FROM push_devices ORDER BY created').all();
  const record = (checkin, due, device, fields) => db.prepare(`INSERT INTO deliveries (checkin, due, device, status, attempts, next_try, error, updated)
      VALUES (@checkin, @due, @device, @status, @attempts, @next_try, @error, @updated)
      ON CONFLICT (checkin, due, device) DO UPDATE SET status = excluded.status, attempts = excluded.attempts,
      next_try = excluded.next_try, error = excluded.error, updated = excluded.updated`)
    .run({ checkin, due, device, attempts: 0, next_try: 0, error: null, updated: clock(), ...fields });

  return {
    devices: () => devices().map(({ id, label, created, lastOk, failures }) => ({ id, label, created, lastOk, failures })),

    subscribe(subscription, label) {
      const endpoint = pushEndpoint(subscription?.endpoint);
      const p256dh = String(subscription?.keys?.p256dh ?? '');
      const auth = String(subscription?.keys?.auth ?? '');
      if (!endpoint || !/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{20,24}$/.test(auth)) return null;
      const name = String(label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'This device';
      const existing = db.prepare('SELECT id FROM push_devices WHERE endpoint = ?').get(endpoint);
      const id = existing?.id ?? randomUUID();
      db.prepare(`INSERT INTO push_devices (id, endpoint, p256dh, auth, label, created) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, failures = 0`)
        .run(id, endpoint, p256dh, auth, name, clock());
      return { id, label: name };
    },

    remove: id => db.prepare('DELETE FROM push_devices WHERE id = ?').run(id).changes > 0,

    // Per reminder (for its current due time): how many devices accepted it, are retrying, or failed.
    summary(checkin, due) {
      const rows = db.prepare('SELECT status, error, updated FROM deliveries WHERE checkin = ? AND due = ?').all(checkin, due);
      const count = status => rows.filter(row => row.status === status).length;
      const accepted = rows.filter(row => row.status === 'accepted').map(row => row.updated);
      return { accepted: count('accepted'), retrying: count('retrying') + count('sending'), failed: count('failed') + count('gone'),
        missed: count('missed'), acceptedAt: accepted.length ? Math.max(...accepted) : null,
        error: rows.find(row => row.error && row.status !== 'accepted')?.error ?? null };
    },

    // One pass: push every due reminder to every device that hasn't accepted it yet.
    async tick({ checkins, keys, subject, followUps = false, retryMs = [minute, 5 * minute, 15 * minute, 60 * minute] }) {
      checkins.advanceRepeats();
      const now = clock();
      const targets = devices();
      if (!targets.length) return [];
      const results = [];
      // Reminders that went overdue while Bob was down for a long time are marked, not pushed late.
      for (const row of checkins.deliverable(now - 7 * 24 * 60 * minute)) {
        if (row.due > now - giveUpAfter) continue;
        for (const device of targets) {
          if (!db.prepare('SELECT 1 FROM deliveries WHERE checkin = ? AND due = ? AND device = ?').get(row.id, row.due, device.id)) {
            record(row.id, row.due, device.id, { status: 'missed', error: 'Bob was offline when this was due.' });
          }
        }
      }
      for (const row of checkins.deliverable(now - giveUpAfter, followUps)) {
        for (const device of targets) {
          // A device turned on later doesn't get a backlog of old reminders.
          if (row.due < device.created - lateAfter) continue;
          const prior = db.prepare('SELECT status, attempts, next_try FROM deliveries WHERE checkin = ? AND due = ? AND device = ?')
            .get(row.id, row.due, device.id);
          if (prior && !['retrying', 'sending'].includes(prior.status)) continue;
          if (prior && prior.next_try > now) continue;
          const attempts = (prior?.attempts ?? 0) + 1;
          // Marked first, so a crash mid-send retries in a couple of minutes instead of never.
          record(row.id, row.due, device.id, { status: 'sending', attempts, next_try: now + 2 * minute });
          const late = now - row.due > lateAfter;
          const message = row.kind === 'reminder'
            ? { title: '⏰ Reminder from Bob', body: (late ? '(Late) ' : '') + row.text, tag: 'bob-' + row.id, id: row.id, due: row.due, url: '/', actions: true }
            : { title: '💬 Bob', body: row.text, tag: 'bob-' + row.id, url: '/' };
          const result = await sendPush(device, message, keys, { subject, topic: row.id.replace(/-/g, '').slice(0, 32) });
          const after = clock();
          if (result.ok) {
            record(row.id, row.due, device.id, { status: 'accepted', attempts });
            db.prepare('UPDATE push_devices SET last_ok = ?, failures = 0 WHERE id = ?').run(after, device.id);
          } else if (result.gone) {
            record(row.id, row.due, device.id, { status: 'gone', attempts, error: 'This device stopped accepting notifications. Turn them on again there.' });
            db.prepare('DELETE FROM push_devices WHERE id = ?').run(device.id);
          } else if (result.retry && attempts < maxAttempts) {
            record(row.id, row.due, device.id, { status: 'retrying', attempts,
              next_try: after + retryMs[Math.min(attempts - 1, retryMs.length - 1)], error: 'Couldn’t reach the notification service (' + (result.status || result.error) + '). Trying again.' });
            db.prepare('UPDATE push_devices SET failures = failures + 1 WHERE id = ?').run(device.id);
          } else {
            record(row.id, row.due, device.id, { status: 'failed', attempts, error: 'The notification service refused it (' + (result.status || result.error) + ').' });
            db.prepare('UPDATE push_devices SET failures = failures + 1 WHERE id = ?').run(device.id);
          }
          results.push({ checkin: row.id, device: device.id, status: result.status, ok: result.ok });
        }
      }
      db.prepare('DELETE FROM deliveries WHERE updated < ?').run(now - 60 * 24 * 60 * minute);
      return results;
    },

    // Sends one alert to every device now. True once at least one device's push service accepted it.
    async send(message, { keys, subject, ttl }) {
      const targets = devices();
      const results = await Promise.all(targets.map(async device => {
        const result = await sendPush(device, message, keys, { subject, ttl });
        if (result.gone) db.prepare('DELETE FROM push_devices WHERE id = ?').run(device.id);
        else if (result.ok) db.prepare('UPDATE push_devices SET last_ok = ?, failures = 0 WHERE id = ?').run(clock(), device.id);
        else db.prepare('UPDATE push_devices SET failures = failures + 1 WHERE id = ?').run(device.id);
        return result.ok;
      }));
      return results.includes(true);
    },

    removeAll: () => db.prepare('DELETE FROM push_devices').run(),

    // A test message to every device, sent right away. Results say what the push service answered.
    async test({ keys, subject }) {
      const results = [];
      for (const device of devices()) {
        const result = await sendPush(device, { title: 'Bob', body: 'It works! This is how Bob’s notifications will look.', tag: 'bob-test', url: '/' },
          keys, { subject, ttl: 600 });
        if (result.gone) db.prepare('DELETE FROM push_devices WHERE id = ?').run(device.id);
        else if (result.ok) db.prepare('UPDATE push_devices SET last_ok = ?, failures = 0 WHERE id = ?').run(clock(), device.id);
        results.push({ id: device.id, label: device.label, accepted: result.ok, removed: result.gone, status: result.status });
      }
      return results;
    },
  };
}
