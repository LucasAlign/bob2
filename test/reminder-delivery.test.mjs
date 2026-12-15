import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { checkinStore } from '../checkins.mjs';
import { deliveryStore } from '../delivery.mjs';
import { pushEndpoint, vapidKeys } from '../push.mjs';

const keys = vapidKeys(mkdtempSync(join(tmpdir(), 'bob-vapid-')));
const phoneKeys = () => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') };
};

test('only real push services are accepted as notification addresses', () => {
  assert.ok(pushEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(pushEndpoint('https://web.push.apple.com/QGx'));
  assert.ok(pushEndpoint('https://wns2-by3p.notify.windows.com/w/?token=1'));
  assert.equal(pushEndpoint('https://fcm.googleapis.com.evil.example/x'), null);
  assert.equal(pushEndpoint('http://fcm.googleapis.com/fcm/send/abc'), null);
  assert.equal(pushEndpoint('https://127.0.0.1/x'), null);
  assert.equal(pushEndpoint('https://fcm.googleapis.com:8443/x'), null);
});

test('repeating reminders move to their next time, overdue ones from a long outage are marked missed, not pushed', async context => {
  let now = Date.UTC(2026, 11, 15, 14);
  const clock = () => now;
  const db = new DatabaseSync(':memory:');
  const checkins = checkinStore(db, clock);
  const delivery = deliveryStore(db, clock);
  const sent = [];
  context.mock.method(globalThis, 'fetch', async url => { sent.push(String(url)); return new Response(null, { status: 201 }); });
  const device = delivery.subscribe({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: phoneKeys() }, 'Phone');
  assert.ok(device);

  const pills = checkins.add('reminder', 'Take my pills', now + 60000, 'daily');
  const old = checkins.add('reminder', 'Something from yesterday', now + 1000);
  now += 20 * 3600000; // Bob was down for 20 hours.
  await delivery.tick({ checkins, keys, subject: 'mailto:test@example.com' });
  assert.equal(delivery.summary(old.id, old.due).missed, 1, 'too old to push now');
  assert.equal(delivery.summary(pills.id, pills.due).missed, 1);
  assert.equal(sent.length, 0);
  // Five hours later the daily one has rolled over to today's time (5 hours late, within the window): it goes out once.
  now += 5 * 3600000;
  await delivery.tick({ checkins, keys, subject: 'mailto:test@example.com' });
  assert.equal(checkins.get(pills.id).due, pills.due + 86400000);
  assert.equal(sent.length, 1);
  assert.equal(delivery.summary(pills.id, pills.due + 86400000).accepted, 1);
  await delivery.tick({ checkins, keys, subject: 'mailto:test@example.com' });
  assert.equal(sent.length, 1, 'no duplicate');

  checkins.done(pills.id);
  assert.equal(checkins.get(pills.id).due, pills.due + 2 * 86400000, 'done moves a daily reminder to tomorrow');
  assert.equal(checkins.get(pills.id).done, 0);
  now += 24 * 3600000;
  await delivery.tick({ checkins, keys, subject: 'mailto:test@example.com' });
  assert.equal(sent.length, 2, 'tomorrow’s goes out');
  assert.equal(checkins.add('follow-up', 'How was it?', now + 1000, 'daily').repeat, '', 'only reminders repeat');
});
