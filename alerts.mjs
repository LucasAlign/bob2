// Decides what is worth a notification besides reminders: email that needs the person, a morning roundup
// of the rest, calendar events about to start, and a lost Google connection. Delivery is in delivery.mjs.

import { senderName } from './triage.mjs';

const minute = 60000;
export const eventLead = 15 * minute;
export const alertKinds = ['email', 'roundup', 'calendar', 'checkin'];
const morning = 8;
const night = 21;

export function localTime(now, timeZone) {
  const parts = zone => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' })
    .formatToParts(now).map(part => [part.type, part.value]));
  let value;
  try { value = parts(timeZone || 'UTC'); } catch { value = parts('UTC'); }
  return { date: value.year + '-' + value.month + '-' + value.day, hour: Number(value.hour) };
}

const short = (value, limit) => value.length > limit ? value.slice(0, limit - 1).trimEnd() + '…' : value;
const plural = (count, one, many) => count + ' ' + (count === 1 ? one : many);
const line = row => '• ' + short(senderName(row.sender) + ': ' + row.summary, 130);

export function emailAlert(rows) {
  const [first] = rows;
  if (rows.length === 1) {
    return { title: '✉️ ' + first.sender, body: short(first.summary, 200), tag: 'bob-mail-' + first.id.slice(-40), url: '/#sorted?email=' + encodeURIComponent(first.id) };
  }
  return { title: '✉️ ' + rows.length + ' emails need you', body: rows.slice(0, 3).map(line).join('\n') + (rows.length > 3 ? '\nand ' + (rows.length - 3) + ' more' : ''),
    tag: 'bob-mail-' + first.id.slice(-40), url: '/#sorted' };
}

export function roundupAlert({ now, later, skip }) {
  if (!now.length && !later.length) return null;
  const parts = [now.length && plural(now.length, 'needs you', 'need you'), later.length && later.length + ' can wait', skip.length && skip.length + ' to skip'].filter(Boolean);
  return { title: '☀️ Your email: ' + parts.join(', '), body: [...now, ...later].slice(0, 3).map(line).join('\n'), tag: 'bob-roundup', url: '/#sorted' };
}

// Timed events on calendars the person can change, so a holiday list or a coworker's shared calendar stays quiet.
export const worthAlerting = event => Boolean(event.dateTime) && !event.free && event.removable !== false && event.response !== 'declined';

export function eventAlert(event, timeZone) {
  let time;
  try { time = new Intl.DateTimeFormat('en-US', { timeZone: timeZone || 'UTC', hour: 'numeric', minute: '2-digit' }).format(new Date(event.dateTime)); } catch { time = 'soon'; }
  return { title: '📅 ' + short(event.title, 80), body: 'Starts at ' + time + (event.location ? ' · ' + short(event.location, 100) : ''), tag: 'bob-event-' + event.id.slice(-40), url: '/#calendar' };
}

export function alertStore(db, clock = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS alert_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS alerts_sent (key TEXT PRIMARY KEY, at INTEGER NOT NULL);`);
  const get = key => db.prepare('SELECT value FROM alert_settings WHERE key = ?').get(key)?.value;
  const set = (key, value) => db.prepare('INSERT INTO alert_settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  const sent = key => Boolean(db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key));
  const mark = key => db.prepare('INSERT OR REPLACE INTO alerts_sent VALUES (?, ?)').run(key, clock());

  return {
    on: kind => get(kind) !== 'off',
    settings() { return Object.fromEntries(alertKinds.map(kind => [kind, this.on(kind)])); },
    turn(kind, on) { if (alertKinds.includes(kind)) set(kind, on ? 'on' : 'off'); },
    timeZone: () => get('timeZone') || 'UTC',
    setTimeZone: zone => set('timeZone', zone),

    // Email alerts wait overnight and arrive with the morning roundup. `send` resolves to true once a device took the message;
    // anything not taken is tried again on the next pass.
    async email(triage, send) {
      const { date, hour } = localTime(clock(), this.timeZone());
      if (hour < morning || hour >= night) return;
      const waiting = this.on('email') ? triage.waiting() : [];
      if (this.on('roundup') && hour < 12 && !sent('roundup:' + date)) {
        const last = Number(get('roundupAt')) || clock() - 24 * 3600000;
        const message = roundupAlert({ now: waiting, later: triage.since(last, 'later'), skip: triage.since(last, 'skip') });
        if (message && !await send(message, { ttl: 6 * 3600 })) return;
        mark('roundup:' + date);
        set('roundupAt', clock());
        if (message) return triage.alerted(waiting);
      }
      if (waiting.length && await send(emailAlert(waiting), { ttl: 6 * 3600 })) triage.alerted(waiting);
    },

    // Events that start within the next quarter hour, once each. A moved event counts as new.
    async calendar(events, send) {
      for (const event of events) {
        const left = Date.parse(event.dateTime) - clock();
        const key = 'event:' + (event.uid || event.id) + ':' + Date.parse(event.dateTime);
        if (!(left > 0 && left <= eventLead + 2 * minute) || sent(key)) continue;
        if (await send(eventAlert(event, this.timeZone()), { ttl: Math.max(60, Math.round(left / 1000)) })) mark(key);
      }
      db.prepare('DELETE FROM alerts_sent WHERE at < ?').run(clock() - 7 * 86400000);
    },
  };
}
