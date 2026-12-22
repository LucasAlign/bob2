// The whole path against a real Bob process: Google connected once, notifications on, no browser open.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { decrypt } from 'http_ece';

test('one Google connection is enough for email and calendar alerts', { timeout: 30000 }, async context => {
  const phone = createECDH('prime256v1');
  phone.generateKeys();
  const auth = randomBytes(16).toString('base64url');
  const got = [];
  const push = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    got.push(JSON.parse(decrypt(Buffer.concat(chunks), { version: 'aes128gcm', privateKey: phone, authSecret: auth }).toString()));
    res.writeHead(201).end();
  }).listen(0, '127.0.0.1');
  await once(push, 'listening');
  const pushOrigin = 'http://127.0.0.1:' + push.address().port;
  const dir = mkdtempSync(join(tmpdir(), 'bob-alerts-'));
  const port = 8200 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/alerts-mock.mjs', 'server.mjs'], { env: { ...process.env, BOB_HOST: '127.0.0.1',
    BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', BOB_ALLOWED_EMAILS: 'ann@example.com',
    ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', BOB_PUSH_TEST_ORIGIN: pushOrigin, BOB_ALERT_TICK_MS: '200' } });
  context.after(() => { server.kill(); push.close(); rmSync(dir, { recursive: true, force: true }); });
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
  const call = async (path, body) => (await fetch(origin + '/api/' + path, { method: body ? 'POST' : 'GET',
    headers: { cookie, origin, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  await connect('/auth/signin');
  await connect('/auth/google');
  assert.deepEqual((await call('push')).available, { email: true, calendar: true });
  await call('sorted/sender', { address: 'jo@example.com', level: 'now' });

  // A time zone where it is early afternoon, so email alerts aren't held for the night.
  const shift = (13 - new Date().getUTCHours() + 36) % 24 - 12;
  await call('push/subscribe', { label: 'Phone', timeZone: 'Etc/GMT' + (shift > 0 ? '-' + shift : shift < 0 ? '+' + -shift : ''),
    subscription: { endpoint: pushOrigin + '/ann', keys: { p256dh: phone.getPublicKey().toString('base64url'), auth } } });
  for (let tries = 0; got.length < 2 && tries < 80; tries++) await sleep(100);
  await sleep(600);
  assert.deepEqual(got.map(row => row.title).sort(), ['✉️ Jo', '📅 Dentist'].sort(), 'each once, and nothing for the free slot');

  await call('disconnect-google', {});
  assert.deepEqual((await call('sorted')).emails, [], 'nothing from a disconnected mailbox stays');
});
