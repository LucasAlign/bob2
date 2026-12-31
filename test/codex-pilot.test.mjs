import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { codexPilot } from '../codex-pilot.mjs';

const waitUntil = async (check, expected, timeout = 15000) => {
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    const row = await check();
    if (row?.task?.state === expected) return row.task;
    await delay(40);
  }
  assert.fail('Timed out waiting for ' + expected + '.');
};

test('queue survives reconnect, verifies real fixture tests, deduplicates, and confirms cancellation', async () => {
  const db = new DatabaseSync(':memory:');
  const pilot = codexPilot(db);
  const req = { requestId: randomUUID() };
  const { task: first } = pilot.submitDemo(req);
  assert.equal(first.state, 'queued');
  assert.match(first.sessionId, /^mock:/);
  assert.equal(pilot.submitDemo(req).task.id, first.id);
  assert.throws(() => pilot.submitDemo({ requestId: randomUUID() }), /already active/);
  assert.throws(() => pilot.command({ command: 'Codex start /home' }), /demo-counter/);
  assert.throws(() => pilot.command({ command: 'Codex start demo-counter', repo: '/home' }), /Invalid/);
  assert.throws(() => pilot.cancel({}), /Specify/);
  const result = await waitUntil(() => pilot.status({ taskId: first.id }), 'completed');
  assert.deepEqual(result.result.baseline, { exitCode: 1, tests: 1, passed: 0, failed: 1 });
  assert.deepEqual(result.result.verified, { exitCode: 0, tests: 1, passed: 1, failed: 0 });
  assert.match(result.result.patch, /-export const increment = value => value - 1;\n\+export const increment = value => value \+ 1;/);
  assert.equal(result.result.pushed, false);
  assert.deepEqual(Object.keys(pilot.safeSummary({ taskId: first.id })).sort(), ['id','mode','progress','state']);
  const reconnected = codexPilot(db);
  assert.deepEqual(reconnected.status({ taskId: first.id }).task, result);
  const { task: second } = reconnected.submitDemo({ requestId: randomUUID() });
  assert.equal(reconnected.cancel({ taskId: second.id }).task.state, 'cancel_requested');
  assert.equal((await waitUntil(() => reconnected.status({ taskId: second.id }), 'cancelled')).result, null);
  assert.equal(reconnected.cancel({ taskId: first.id }).task.state, 'completed');
  const { task: third } = reconnected.submitDemo({ requestId: randomUUID() });
  await waitUntil(() => reconnected.status({ taskId: third.id }), 'completed');
  assert.throws(() => reconnected.submitDemo({ requestId: randomUUID() }), /Daily demo limit/);
  reconnected.clear();
  assert.equal(reconnected.status().task, null);
});

test('interrupted jobs are not retried and failed workers never claim success', async () => {
  const db = new DatabaseSync(':memory:');
  const pilot = codexPilot(db, { worker: async () => { throw new Error('unverified result'); } });
  const { task } = pilot.submitDemo({ requestId: randomUUID() });
  const failed = await waitUntil(() => pilot.status({ taskId: task.id }), 'failed');
  assert.equal(failed.result, null);
  db.prepare("UPDATE codex_pilot_tasks SET state='running' WHERE id=?").run(task.id);
  let workCount = 0;
  const recovered = codexPilot(db, { worker: async () => { workCount++; } });
  assert.equal(recovered.status({ taskId: task.id }).task.state, 'interrupted');
  await delay(60);
  assert.equal(workCount, 0);
});

test('signed-in chat, explicit owner allowlist, origin checks and restart persistence', { timeout: 60000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-codex-'));
  const port = 24500 + Math.floor(Math.random() * 1200), origin = 'http://127.0.0.1:' + port;
  let server;
  async function start(mode = 'mock') {
    server = spawn(process.execPath, ['--import','./test/fixtures/google-signin-mock.mjs','server.mjs'], {
      env: { ...process.env, BOB_HOST:'127.0.0.1', BOB_PORT:String(port), BOB_ORIGIN:origin, BOB_DATA:dir,
        GOOGLE_CLIENT_ID:'c', GOOGLE_CLIENT_SECRET:'s', BOB_ALLOWED_EMAILS:'owner@example.com,second@example.com',
        BOB_ADMIN_EMAILS:'owner@example.com,second@example.com', BOB_CODEX_PILOT:mode,
        BOB_CODEX_PILOT_OWNER:'owner@example.com', ANTHROPIC_API_KEY:'', OPENAI_API_KEY:'' },
    });
    await new Promise((resolve,reject) => {
      server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
      server.on('exit', code => reject(new Error('Server exited '+code)));
    });
  }
  async function stop() { if (server.exitCode === null && !server.signalCode) { const exit = once(server,'exit'); server.kill(); await exit; } }
  t.after(async () => { await stop(); rmSync(dir,{recursive:true,force:true}); });
  await start();
  const login = async (sub, email) => {
    const begin = await fetch(origin+'/auth/signin', { redirect:'manual' });
    const state = new URL(begin.headers.get('location')).searchParams.get('state');
    const back = await fetch(origin+'/auth/callback?code='+encodeURIComponent('person:'+sub+':'+email)+'&state='+state,{redirect:'manual'});
    return back.headers.get('set-cookie')?.split(';')[0];
  };
  const owner = await login('111','owner@example.com'), other = await login('222','second@example.com');
  const call = (command, cookie = owner, from = origin, extra = {}) => fetch(origin+'/api/codex-pilot/command', {
    method:'POST', headers:{cookie,origin:from,'content-type':'application/json'},
    body:JSON.stringify({ command,requestId:randomUUID(),...extra }),
  });
  assert.ok(owner && other);
  assert.equal((await call('Codex start demo-counter','')).status, 401);
  assert.equal((await call('Codex status',other)).status, 403, 'even another admin cannot use the owner pilot');
  assert.equal((await call('Codex start demo-counter',owner,'http://elsewhere.example')).status, 403);
  assert.equal((await call('Codex start ../real-repo')).status, 400);
  assert.equal((await call('Codex start demo-counter',owner,origin,{shell:'git push'})).status,400);
  const executablePath = [process.env.BOB_BROWSER_PATH, chromium.executablePath()].find(p => p && existsSync(p));
  let browser;
  let task;
  if (executablePath) {
    browser = await chromium.launch({executablePath});
    try {
      const page = await browser.newPage({viewport:{width:1280,height:800}});
      await page.context().addCookies([{name:'bob',value:owner.slice(4),url:origin}]);
      await page.goto(origin);
      await page.locator('#request').fill('Codex start demo-counter');
      await page.locator('#ask').click();
      await page.waitForFunction(() => document.getElementById('answer-status')?.textContent.includes('Codex demo'));
      await page.waitForFunction(() => !document.getElementById('ask').disabled);
      task = await waitUntil(async () => (await call('Codex status')).json(),'completed');
      await page.reload();
      await page.locator('#request').fill('Codex status ' + task.id);
      await page.locator('#ask').click();
      await page.locator('#answer-content pre').waitFor();
      assert.match(await page.locator('#answer-status').innerText(), /baseline test failed, patched test passed/);
      assert.match(await page.locator('#answer-content pre').innerText(), /value \+ 1/);
      assert.match(await page.locator('#answer-content').innerText(), /before 1, after 0/);
    } finally { await browser.close(); }
  } else {
    t.diagnostic('Chromium not installed; exercising authenticated HTTP API.');
    assert.equal((await call('Codex start demo-counter')).status,200);
    task = await waitUntil(async () => (await call('Codex status')).json(),'completed');
  }
  await stop();
  await start();
  const reconnected = await login('111','owner@example.com');
  const after = await (await call('Codex status ' + task.id,reconnected)).json();
  assert.deepEqual(after.task, task);
  const repeat = await (await call('Codex start demo-counter',reconnected)).json();
  const cancel = await (await call('Codex cancel ' + repeat.task.id,reconnected)).json();
  assert.equal(cancel.task.state,'cancel_requested');
  await waitUntil(async () => (await call('Codex status '+repeat.task.id,reconnected)).json(),'cancelled');
  await stop();
  await start('');
  assert.equal((await call('Codex status',reconnected)).status,403,'disabled by default');
});
