// The first milestone, end to end against a real Bob process:
// a phone asks Bob to find a proposal on the paired Windows PC, checks the calendar, saves an unsent draft,
// and sets a reminder. Bob is killed before the reminder is due and restarted; the reminder must still be
// pushed (with no browser open), the draft task and the PC pairing must survive, and nothing is sent twice.
//
// Stand-ins, so this proves the server side only: the Windows helper is simulated over its real HTTP
// protocol, the calendar is demo mode, and the push service is a local HTTP server. Delivery to a real
// phone still needs a real device (see docs/milestone-1.md).

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createECDH, createPublicKey, randomBytes, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { decrypt } from 'http_ece';

async function freePort() {
  const probe = netServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function until(check, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting.');
    await sleep(100);
  }
}

// A stand-in push service: records every request; /flaky fails once with 503, /gone answers 410.
async function pushService() {
  const received = [];
  let flaky = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    if (req.url.startsWith('/gone')) { res.writeHead(410); return res.end('expired'); }
    if (req.url.startsWith('/flaky') && flaky++ === 0) { res.writeHead(503); return res.end('try later'); }
    res.writeHead(201);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, received, origin: 'http://127.0.0.1:' + server.address().port };
}

// A browser push subscription: the key pair stays here, like it would inside the phone.
function subscriber(endpoint) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh, auth,
    subscription: { endpoint, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } },
    read: body => JSON.parse(decrypt(body, { version: 'aes128gcm', privateKey: ecdh, authSecret: auth.toString('base64url') }).toString()),
  };
}

test('milestone 1: phone → PC proposal → calendar → unsent draft → reminder that survives a restart', { timeout: 90000 }, async context => {
  const dir = await mkdtemp(join(tmpdir(), 'bob-milestone-'));
  const push = await pushService();
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const env = { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir,
    OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '',
    BOB_PUSH_TEST_ORIGIN: push.origin, BOB_REMINDER_TICK_MS: '200', BOB_PUSH_RETRY_MS: '300' };
  let server;
  let log = '';
  async function start() {
    server = spawn(process.execPath, ['server.mjs'], { env });
    server.stdout.on('data', chunk => { log += chunk; });
    server.stderr.on('data', chunk => { log += chunk; });
    await until(async () => { try { return (await fetch(origin + '/healthz')).ok; } catch { return false; } });
  }
  async function crash() {
    const exited = once(server, 'exit');
    server.kill('SIGKILL');
    await exited;
  }
  context.after(async () => {
    if (server.exitCode === null && server.signalCode === null) await crash();
    push.server.close();
    await rm(dir, { recursive: true, force: true });
  });
  await start();

  // The phone pieces load: the reminder screen, the service worker, and the install manifest.
  for (const file of ['/push.js', '/sw.js', '/manifest.webmanifest', '/icon-192.png', '/icon-maskable-512.png', '/apple-touch-icon.png', '/badge-96.png', '/logo.svg']) {
    assert.equal((await fetch(origin + file)).status, 200, file);
  }

  const cookieFor = async () => (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const ann = await cookieFor();
  const ben = await cookieFor();
  async function call(who, path, data, expect = 200) {
    const response = await fetch(origin + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { cookie: who, origin, 'content-type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, expect, path + ': ' + JSON.stringify(result) + '\n' + log);
    return result;
  }

  // Pair a simulated Windows helper. It only connects outward to Bob and answers jobs it polls for.
  const { code } = await call(ann, 'pair', {});
  const paired = await fetch(origin + '/device/pair', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: 'Test PC', version: 4 }) });
  const { token } = await paired.json();
  assert.ok(token);
  const helper = async () => {
    const response = await fetch(origin + '/device/poll', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' });
    if (!response.ok) return response.status;
    const { job } = await response.json();
    if (!job) return 200;
    const answer = job.action === 'search'
      ? { files: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Acme Proposal.docx', folder: 'Proposals', modified: new Date().toISOString(), preview: 'Synthetic proposal' }] }
      : { name: 'Acme Proposal.docx', modified: new Date().toISOString() };
    await fetch(origin + '/device/result', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ id: job.id, ...answer }) });
    return 200;
  };
  assert.equal(await helper(), 200);
  assert.equal((await call(ann, 'status')).device.online, true);
  assert.equal((await call(ben, 'status')).device, null, 'the PC belongs to one person only');
  await call(ben, 'start', { recipient: 'client@example.com', keyword: 'proposal', timeZone: 'America/Chicago', demo: true }, 409);

  // From the phone: find the proposal on the PC, check the calendar, save a draft without sending.
  const { id } = await call(ann, 'start', { recipient: 'client@example.com', keyword: 'proposal', timeZone: 'America/Chicago', demo: true }, 202);
  await helper();
  const found = await until(async () => (await call(ann, 'search?id=' + id)).result);
  assert.equal(found.file.name, 'Acme Proposal.docx');
  const preview = await call(ann, 'preview', { id });
  assert.equal(preview.calendar, 'demo');
  assert.ok(preview.times.length > 0, 'open times come from the calendar');
  const task = await call(ann, 'commit', { id, subject: preview.subject, body: preview.body });
  assert.equal(task.sent, false, 'the follow-up is a draft, not sent');
  assert.equal(task.status, 'saved');

  // Reminders reach this person's phone and nobody else's. Only real push services are accepted.
  await call(ann, 'push/subscribe', { subscription: { endpoint: 'https://attacker.example/push', keys: subscriber('x').subscription.keys } }, 400);
  const phone = subscriber(push.origin + '/ok/ann');
  const bensPhone = subscriber(push.origin + '/ok/ben');
  await call(ann, 'push/subscribe', { subscription: phone.subscription, label: 'iPhone' });
  await call(ben, 'push/subscribe', { subscription: bensPhone.subscription, label: 'Android phone' });
  const { publicKey } = await call(ann, 'push');

  const due = Date.now() + 2000;
  const { checkIn } = await call(ann, 'checkins/add', { kind: 'reminder', text: 'Follow up with Acme about the proposal', due });

  // Crash before it's due; it comes due while Bob is down; restart.
  await crash();
  await sleep(2500);
  assert.equal(push.received.length, 0);
  await start();

  const delivered = await until(() => push.received.find(row => row.path === '/ok/ann'));
  const message = phone.read(delivered.body);
  assert.equal(message.body, 'Follow up with Acme about the proposal');
  assert.equal(message.id, checkIn.id);
  assert.equal(delivered.headers['content-encoding'], 'aes128gcm');
  // The VAPID signature checks out against the key the browser subscribed with.
  const [, jwt, key] = delivered.headers.authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(key, publicKey);
  const [head, claims, signature] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, push.origin);
  const raw = Buffer.from(publicKey, 'base64url');
  const verifier = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(head + '.' + claims), { key: verifier, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  assert.equal(push.received.filter(row => row.path === '/ok/ben').length, 0, 'Ben never gets Ann’s reminder');

  // After the restart: the saved draft task, the reminder's delivery record, and the PC pairing are still there.
  const status = await call(ann, 'status');
  assert.ok(status.tasks.some(row => row.id === task.id && row.status === 'saved'), 'the draft task survived');
  assert.equal(status.device.online, false, 'the PC shows offline until its helper checks in again');
  await call(ann, 'files', { keyword: 'proposal' }, 409);
  assert.equal(await helper(), 200, 'the old pairing token still works after a restart');
  assert.equal((await call(ann, 'status')).device.online, true, 'and the PC is back online');
  const listed = await call(ann, 'checkins');
  const row = listed.due.find(item => item.id === checkIn.id);
  assert.equal(row.delivery.accepted, 1, 'Bob shows the push service accepted it');

  // Restart again: no duplicate.
  await crash();
  await start();
  await sleep(1200);
  assert.equal(push.received.filter(item => item.path === '/ok/ann').length, 1, 'never pushed twice');

  // A service that fails once is retried; Ann's second device gets it after the retry.
  await call(ann, 'push/subscribe', { subscription: subscriber(push.origin + '/flaky').subscription, label: 'Windows computer' });
  const second = (await call(ann, 'checkins/add', { kind: 'reminder', text: 'Send the bid checklist', due: Date.now() })).checkIn;
  await until(async () => (await call(ann, 'checkins')).due.find(item => item.id === second.id)?.delivery.accepted === 2);
  assert.equal(push.received.filter(item => item.path === '/flaky').length, 2, 'one failure, one retry');

  // A paused reminder isn't sent until it's resumed.
  const paused = (await call(ann, 'checkins/add', { kind: 'reminder', text: 'Call the supplier', due: Date.now() + 300 })).checkIn;
  await call(ann, 'checkins/pause', { id: paused.id, paused: true });
  await sleep(1000);
  const sentTexts = () => push.received.filter(item => item.path === '/ok/ann').map(item => phone.read(item.body).body);
  assert.ok(!sentTexts().includes('Call the supplier'));
  await call(ann, 'checkins/pause', { id: paused.id, paused: false });
  await until(() => sentTexts().includes('Call the supplier'));

  // A device the push service says is gone is removed, and Bob says the reminder wasn't sent there.
  await call(ben, 'push/subscribe', { subscription: subscriber(push.origin + '/gone').subscription, label: 'Old phone' });
  await call(ben, 'checkins/add', { kind: 'reminder', text: 'Ben’s own reminder', due: Date.now() });
  await until(async () => (await call(ben, 'push')).devices.length === 1);
  const bens = push.received.filter(item => item.path === '/ok/ben');
  assert.deepEqual(bens.map(item => bensPhone.read(item.body).body), ['Ben’s own reminder']);
  assert.ok(!sentTexts().includes('Ben’s own reminder'));
});
