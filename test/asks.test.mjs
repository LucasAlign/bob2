// The log of what people ask Bob: what it hides, who can read it, and what the admin sees.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { askLog, hideSecrets } from '../asks.mjs';

const executablePath = [process.env.BOB_BROWSER_PATH, '/opt/pw-browsers/chromium', chromium.executablePath()].find(path => path && existsSync(path));

test('secrets are hidden and ordinary requests are left alone', () => {
  for (const [said, kept] of [
    ['My password is Fluffy 22. Remember it', 'My password is [hidden]. Remember it'],
    ['my gmail password: hunter2!x', 'my gmail password: [hidden]'],
    ['change my passcode to 4821', 'change my passcode to [hidden]'],
    ['log in with pin 4821 please', 'log in with pin [hidden] please'],
    ['is 4111 1111 1111 1111 my card', 'is [number] my card'],
    ['my social is 123-45-6789', 'my social is [number]'],
    ['look up account 48213', 'look up account [number]'],
    ['my medicare card is 1EG4-TE5-MK73', 'my medicare card is [number]'],
    ['call Jo at (951) 555-0142', 'call Jo at [number]'],
    ['email jo.smith@example.com about lunch', 'email [email address] about lunch'],
    ['read https://shop.example/order?token=abc#x now', 'read https://shop.example/order now'],
  ]) assert.equal(hideSecrets(said), kept);
  for (const said of ['my password is not working', 'What is my wifi password?', 'Move the dentist to 2026-12-24 at 10:30', 'get a card for the 2026 party on 12/24/2026',
    'remind me to take 2 pills at 8', 'Plan my social calendar for January']) assert.equal(hideSecrets(said), said);
});

test('requests are kept for 30 days, and only their first outcome counts', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE profile (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE agent_runs (id TEXT PRIMARY KEY, outcome TEXT)');
  const log = askLog(db);
  const now = Date.now();
  const [old, recent, run] = [randomUUID(), randomUUID(), randomUUID()];
  log.start({ id: old, text: 'Old one' }, now - 31 * 86400000);
  log.start({ id: recent, text: 'Pay my water bill' }, now - 29 * 86400000);
  assert.equal(log.start({ id: 'nope', text: 'x' }), false);
  assert.equal(log.finish({ id: recent, outcome: 'made up' }), false);
  assert.equal(log.list(now)[0].outcome, 'stopped');
  assert.equal(log.finish({ id: recent, outcome: 'answered', run }), true);
  assert.equal(log.finish({ id: recent, outcome: 'cant' }), false);
  assert.deepEqual(log.list(now).map(row => [row.text, row.outcome]), [['Pay my water bill', 'answered']]);
  db.prepare('INSERT INTO agent_runs VALUES (?, ?)').run(run, 'down');
  assert.equal(log.list(now)[0].outcome, 'disliked');
});

async function startBob(context) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-asks-'));
  const port = await new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/google-signin-mock.mjs', '--import', './test/fixtures/claude-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: 'test-key',
      GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', BOB_ALLOWED_EMAILS: 'ann@example.com,gary@example.com', BOB_ADMIN_EMAILS: 'ann@example.com' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.stderr.on('data', chunk => process.stderr.write(chunk));
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const signIn = async (sub, email) => {
    const start = await fetch(origin + '/auth/signin', { redirect: 'manual' });
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const back = await fetch(origin + '/auth/callback?state=' + state + '&code=' + encodeURIComponent('person:' + sub + ':' + email), { redirect: 'manual' });
    return back.headers.get('set-cookie').split(';')[0];
  };
  return { origin, signIn };
}

test('people are told, their requests are logged, and only an admin can read them', { skip: !executablePath }, async context => {
  const { origin, signIn } = await startBob(context);
  const ann = await signIn('1', 'ann@example.com');
  const gary = await signIn('2', 'gary@example.com');
  const browser = await chromium.launch({ executablePath });
  context.after(() => browser.close());
  const open = async (cookie, path = '/') => {
    const [name, value] = cookie.split('=');
    const view = await browser.newContext();
    await view.addCookies([{ name, value, url: origin }]);
    const page = await view.newPage();
    page.on('pageerror', error => assert.fail(error.message));
    await page.goto(origin + path);
    return page;
  };

  const page = await open(gary);
  const notice = page.locator('#asks-notice');
  await notice.waitFor();
  assert.match(await notice.textContent(), /can now see what you ask/);
  await notice.getByRole('button').click();
  await page.reload();
  await page.locator('#request').waitFor();
  assert.equal(await page.evaluate(() => fetch('/api/status').then(response => response.json()).then(state => state.asksNotice)), false, 'told once');

  const ask = async words => {
    await page.locator('#request').fill(words);
    await page.locator('#request').press('Enter');
    await page.waitForFunction(() => !document.getElementById('ask').disabled);
  };
  await ask('Please unsubscribe me from the garden newsletter');
  await ask('Unsubscribe me from everything, my password is Fluffy22');
  await ask('Tell me a joke');
  await ask('Remind me to call Mom at 5 pm');

  const read = cookie => fetch(origin + '/api/admin/requests', { headers: { cookie } });
  assert.equal((await read(gary)).status, 403);
  assert.equal((await fetch(origin + '/admin/requests', { headers: { cookie: gary }, redirect: 'manual' })).headers.get('location'), '/');
  let rows;
  for (let tries = 0; tries < 50; tries++) {
    ({ requests: rows } = await (await read(ann)).json());
    if (rows.length === 4 && rows.every(row => row.outcome !== 'working')) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.deepEqual(rows.map(row => [row.name, row.text, row.outcome, row.missing]), [
    ['Person 2', 'Remind me to call Mom at 5 pm', 'answered', null],
    ['Person 2', 'Tell me a joke', 'answered', null],
    ['Person 2', 'Unsubscribe me from everything, my password is [hidden]', 'cant', 'unsubscribe from emails'],
    ['Person 2', 'Please unsubscribe me from the garden newsletter', 'cant', 'unsubscribe from emails'],
  ]);

  const log = await open(ann, '/admin/requests');
  await log.locator('#missing li').waitFor();
  assert.match(await log.locator('#missing').textContent(), /^Unsubscribe from emailsAsked 2 times/);
  assert.equal(await log.locator('#requests li').count(), 4);
  await log.locator('#show').selectOption('trouble');
  assert.equal(await log.locator('#requests li').count(), 2);
  if (process.env.BOB_SHOTS) {
    await log.locator('#show').selectOption('all');
    await log.screenshot({ path: process.env.BOB_SHOTS + '/log.png', fullPage: true });
  }

  await page.evaluate(() => fetch('/api/memory/forget-all', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'forget everything' }) }));
  assert.deepEqual((await (await read(ann)).json()).requests, []);
});

test('answers to Bob’s own questions, like the text of an email, are not logged', { skip: !executablePath }, async context => {
  const { origin, signIn } = await startBob(context);
  const ann = await signIn('1', 'ann@example.com');
  const browser = await chromium.launch({ executablePath });
  context.after(() => browser.close());
  const page = await browser.newPage();
  const [name, value] = ann.split('=');
  await page.context().addCookies([{ name, value, url: origin }]);
  await page.goto(origin);
  await page.locator('#request').waitFor();
  await page.waitForFunction(() => !document.getElementById('asks-notice').hidden);
  await page.evaluate(() => document.getElementById('suggest-reminder').click());
  const logged = [];
  page.on('request', request => { if (request.url().endsWith('/api/asks')) logged.push(request.postData()); });
  await page.locator('#request').fill('my very private thing');
  await page.locator('#request').press('Enter');
  await page.waitForFunction(() => /When should I remind you/.test(document.getElementById('answer-status').textContent));
  assert.deepEqual(logged, []);
});
