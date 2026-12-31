// Alerts belong to an account, are opt-in, and remain useful without device push.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { alertStore } from '../alerts.mjs';

test('chat notices are individually scoped, deduplicated, dismissible and revocable', () => {
  let now = Date.UTC(2026, 11, 30, 14);
  const a = alertStore(new DatabaseSync(':memory:'), () => now);
  const b = alertStore(new DatabaseSync(':memory:'), () => now);
  const message = { title: 'Jo', body: '<img onerror=evil> needs a reply', url: '/#sorted?email=m1' };
  assert.equal(a.chatPreference(), 'unset');
  assert.equal(a.publishChat(message, { key: 'mail1' }), false);
  a.setChat(true);
  assert.equal(a.publishChat(message, { key: 'mail1' }), true);
  assert.equal(a.publishChat(message, { key: 'mail1' }), true);
  assert.equal(a.chatNotices().length, 1);
  assert.equal(a.chatNotices()[0].body, message.body);
  assert.deepEqual(b.chatNotices(), []);
  const id = a.chatNotices()[0].id;
  assert.equal(b.dismissChat(id), false);
  assert.equal(a.dismissChat(id), true);
  a.publishChat(message, { key: 'mail1' });
  assert.deepEqual(a.chatNotices(), [], 'dismissed notice does not reappear');
  assert.equal(a.publishChat({ ...message, url: 'https://not-bob.example' }, { key: 'bad' }), false);
  a.publishChat({ title: 'Meeting', body: 'Starts at 2:01', url: '/#calendar' }, { key: 'event', ttl: 60 });
  assert.equal(a.chatNotices().length, 1);
  now += 61000;
  assert.deepEqual(a.chatNotices(), [], 'past event is not presented as upcoming');
  a.publishChat(message, { key: 'mail2' });
  const epoch = a.chatEpoch();
  a.clearChatNotices();
  assert.equal(a.publishChat(message, { key: 'mail3', epoch }), false, 'in-flight read cannot recreate disconnected data');
  a.publishChat(message, { key: 'mail4' });
  a.setChat(false);
  assert.equal(a.chatPreference(), 'off');
  assert.deepEqual(a.chatNotices(), []);
  a.setChat(true);
  assert.deepEqual(a.chatNotices(), [], 'turning alerts back on does not restore cleared notices');
});

test('one authorized Google connection can produce chat alerts without push or an open browser', { timeout: 30000 }, async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-proactive-'));
  const port = 12500 + Math.floor(Math.random() * 400), origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/alerts-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir,
      GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', BOB_ALLOWED_EMAILS: 'ann@example.com', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', BOB_ALERT_TICK_MS: '200' }
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  let cookie = '';
  const connect = async path => {
    const start = await fetch(origin + path, { redirect: 'manual', headers: { cookie } });
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const back = await fetch(origin + '/auth/callback?code=ok&state=' + state, { redirect: 'manual', headers: { cookie } });
    cookie = back.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  };
  const call = async (path, body, ownCookie = cookie) => {
    const response = await fetch(origin + '/api/' + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { cookie: ownCookie, origin, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  await connect('/auth/signin');
  await connect('/auth/google');
  const initial = await call('proactive');
  assert.equal(initial.preference, 'unset');
  assert.deepEqual(initial.notices, []);
  assert.deepEqual(initial.available, { email: true, calendar: true });
  assert.deepEqual((await call('push')).devices, []);
  await sleep(350);
  assert.deepEqual((await call('proactive')).notices, []);
  await call('sorted/sender', { address: 'jo@example.com', level: 'now' });
  const shift = (13 - new Date().getUTCHours() + 36) % 24 - 12;
  await call('proactive/settings', { on: true, timeZone: 'Etc/GMT' + (shift > 0 ? '-' + shift : shift < 0 ? '+' + -shift : '') });
  let rows = [];
  for (let tries = 0; rows.length < 2 && tries < 100; tries++) {
    await sleep(100);
    rows = (await call('proactive')).notices;
  }
  assert.deepEqual(rows.map(row => row.title).sort(), ['✉️ Jo', '📅 Dentist'].sort());
  await sleep(700);
  assert.deepEqual((await call('proactive')).notices.map(row => row.id).sort(), rows.map(row => row.id).sort());
  const one = rows[0];
  await call('proactive/dismiss', { id: one.id });
  assert.equal((await call('proactive')).notices.length, 1);
  await call('disconnect-google', {});
  assert.deepEqual((await call('proactive')).notices, [], 'disconnect removes retained details');
  await call('proactive/settings', { on: false });
  assert.equal((await call('proactive')).preference, 'off');
});
