// Texting Bob end to end: Twilio's webhook in, the agent as that person, Twilio's API out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { twilioSignature } from '../sms.mjs';

const token = 'test-auth-token';
const bobNumber = '+14842184699';
const annPhone = '+16105550100';

test('a listed phone texts Bob and gets Bob’s answer back; everyone else is ignored', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-sms-'));
  const log = join(dir, 'texts.jsonl');
  const port = await new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/google-signin-mock.mjs', '--import', './test/fixtures/claude-mock.mjs',
    '--import', './test/fixtures/twilio-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'test-key',
      GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', BOB_ALLOWED_EMAILS: 'ann@example.com', TWILIO_MOCK_LOG: log,
      TWILIO_ACCOUNT_SID: 'AC' + '1'.repeat(32), TWILIO_AUTH_TOKEN: token, TWILIO_PHONE_NUMBER: bobNumber,
      BOB_SMS_CONTACTS: annPhone + '=ann@example.com,+16105550199=nobody@example.com' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.stderr.on('data', chunk => process.stderr.write(chunk));
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const start = await fetch(origin + '/auth/signin', { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  await fetch(origin + '/auth/callback?state=' + state + '&code=' + encodeURIComponent('person:1:ann@example.com'), { redirect: 'manual' });

  const text = (params, signature = twilioSignature(token, origin + '/sms/twilio', params)) => fetch(origin + '/sms/twilio', {
    method: 'POST', body: new URLSearchParams(params).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature } });
  const texts = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const waitFor = async count => { for (let i = 0; i < 100 && texts().length < count; i++) await new Promise(r => setTimeout(r, 50)); return texts(); };

  const forged = await text({ From: annPhone, To: bobNumber, Body: 'hello' }, 'forged');
  assert.equal(forged.status, 403, 'unsigned requests are refused');

  const stranger = await text({ From: '+19995550000', To: bobNumber, Body: 'hello', MessageSid: 'SM1' });
  assert.equal(stranger.status, 200);
  assert.match(await stranger.text(), /<Response><\/Response>/);

  const ann = await text({ From: annPhone, To: bobNumber, Body: 'hello Bob', MessageSid: 'SM2' });
  assert.equal(ann.status, 200);
  const [reply] = await waitFor(1);
  assert.equal(reply.To, annPhone);
  assert.equal(reply.From, bobNumber);
  assert.match(reply.Body, /^Hi from claude-/);
  assert.equal(reply.auth, 'Basic ' + Buffer.from('AC' + '1'.repeat(32) + ':' + token).toString('base64'));

  await text({ From: '+16105550199', To: bobNumber, Body: 'hi', MessageSid: 'SM3' });
  const all = await waitFor(2);
  assert.match(all[1].Body, /isn’t linked to a Bob account/, 'a listed number with no Bob account is told so');
  assert.equal(all.filter(row => row.To === '+19995550000').length, 0, 'strangers never get a text');

  assert.equal((await fetch(origin + '/sms/twilio')).status, 405);
});
