import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { messagesPilot } from '../messages-pilot.mjs';
import { classify, bridge, destination } from '../companion/messages-bridge.mjs';

const selected = 'test-chat-only';
const payload = (text, extra = {}) => ({ type: 'new-message', data: { guid: 'fake-' + text, text, isFromMe: false, dateCreated: Date.now(), chats: [{ guid: selected }], ...extra } });
const allowlist = { [selected]: 'Test contact' };
const key = 'b'.repeat(32);
const secret = 'c'.repeat(64);

test('local triage shares only bounded, pseudonymous signals from selected incoming texts', () => {
  const token = key + '.' + 'a'.repeat(64);
  const result = classify(payload('Could you call me?'), allowlist, token);
  assert.equal(result.signal, 'reply');
  assert.equal(result.label, 'Test contact');
  assert.deepEqual(Object.keys(result).sort(), ['at','id','label','signal']);
  assert.equal(result.id.length, 64);
  assert.equal(classify(payload('Urgent, call me'), allowlist, token).signal, 'urgent');
  assert.equal(classify(payload('Appointment tomorrow'), allowlist, token).signal, 'deadline');
  for (const entry of [payload('hello'), payload('Use verification code 123456?'), payload('Please call re medical results'),
    payload('Please reply https://example.com'), payload('Can you help?', { isFromMe: true }),
    payload('Can you help?', { chats: [{ guid:'other' }] }), payload('Can you help?', { chats: [{ guid: selected }, { guid: 'other' }] }),
    payload('Can you help?', { dateCreated: Date.now() - 90000000 }), payload('Can you help?', { dateCreated: null }),
    { type:'message-update', data:payload('Can you help?').data }]) assert.equal(classify(entry, allowlist, token), null);
  assert.throws(() => destination('http://example.com'));
  assert.throws(() => destination('https://example.com/?token=bad'));
  assert.throws(() => destination('https://user:pass@example.com'));
});

test('device tokens and signals are private, replay resistant, revocable, and retained for only seven days', () => {
  let now = Date.now();
  const a = messagesPilot(new DatabaseSync(':memory:'), () => now);
  const b = messagesPilot(new DatabaseSync(':memory:'), () => now);
  const { token } = a.pair(key);
  assert.throws(() => a.pair(key));
  assert.equal(a.authenticated(token), true);
  assert.equal(b.authenticated(token), false);
  assert.equal(a.status().online, false);
  const signal = classify(payload('Could you call me?'), allowlist, token);
  assert.throws(() => b.event(token, signal));
  assert.throws(() => a.event(token, { ...signal, text: 'raw body' }));
  assert.throws(() => a.event(token, { ...signal, signal: ['reply'] }));
  a.event(token, signal);
  assert.equal(a.status().online, true);
  assert.deepEqual(b.status().notices, []);
  assert.deepEqual(a.event(token, signal), { duplicate: true });
  a.dismiss(a.status().notices[0].id);
  assert.deepEqual(a.status().notices, []);
  assert.deepEqual(a.event(token, signal), { duplicate: true });
  now += 180001;
  assert.equal(a.status().online, false);
  now += 8 * 86400000;
  assert.deepEqual(a.status().notices, []);
  a.revoke();
  assert.equal(a.authenticated(token), false);
  assert.throws(() => a.heartbeat(token));
});

test('local BlueBubbles webhook through actual signed-in Bob HTTP server', { timeout: 30000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-messages-'));
  const port = 13800 + Math.floor(Math.random() * 500), origin = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/google-signin-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST:'127.0.0.1', BOB_PORT:String(port), BOB_ORIGIN:origin, BOB_DATA:dir, GOOGLE_CLIENT_ID:'c', GOOGLE_CLIENT_SECRET:'s',
      BOB_ALLOWED_EMAILS:'ann@example.com,bob@example.com', BOB_MESSAGES_PILOT:'1', ANTHROPIC_API_KEY:'', OPENAI_API_KEY:'' }
  });
  t.after(() => { server.kill(); rmSync(dir,{recursive:true,force:true}); });
  await new Promise((resolve,reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited '+code)));
  });
  const login = async (sub, email) => {
    const start = await fetch(origin + '/auth/signin', { redirect:'manual' });
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const back = await fetch(origin + '/auth/callback?code='+encodeURIComponent('person:'+sub+':'+email)+'&state='+state, { redirect:'manual' });
    return back.headers.get('set-cookie')?.split(';')[0];
  };
  const cookie = await login('111','ann@example.com');
  const otherCookie = await login('222','bob@example.com');
  assert.ok(cookie);
  const call = (path, body, ownCookie=cookie) => fetch(origin + '/api/' + path, { method: body === undefined ? 'GET':'POST',
    headers: { cookie:ownCookie, origin, 'content-type':'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await call('messages-pilot/pair', {consent:'selected-read-only-signals'}, '')).status, 401);
  assert.equal((await call('messages-pilot/pair', {})).status, 403);
  const pair = await call('messages-pilot/pair',{consent:'selected-read-only-signals'});
  assert.equal(pair.status,200); const {token}=await pair.json();
  assert.equal((await call('messages-pilot/pair',{consent:'selected-read-only-signals'})).status,409);
  const helper = bridge({ origin, token, secret, allowlist, port:0, test:true });
  t.after(() => helper.close());
  await once(helper,'listening');
  const local = 'http://127.0.0.1:'+helper.address().port+'/messages/';
  const hook = (data, suffix=secret) => fetch(local+suffix, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await hook(payload('Can you call me?'),'wrong')).status,404);
  for (const entry of [payload('Please call me?'),payload('Please call me?'),payload('Verify code 123456?'),payload('Can you call?', {chats:[{guid:'unselected'}]})])
    assert.equal((await hook(entry)).status,204);
  const result = await (await call('proactive')).json();
  assert.equal(result.preference,'unset','Messages consent does not enable mail alerts');
  assert.equal(result.textNotices.length,1);
  assert.deepEqual((await (await call('proactive',undefined,otherCookie)).json()).textNotices,[]);
  const forged = otherCookie.match(/bob=([a-f0-9]{32})/)[1] + token.slice(32);
  assert.equal((await fetch(origin+'/device/messages/heartbeat',{method:'POST',headers:{authorization:'Bearer '+forged,'content-type':'application/json'},body:'{}'})).status,401);
  assert.equal(result.textNotices[0].title,'💬 Test contact');
  assert.ok(!JSON.stringify(result).includes('Please call me?'));
  assert.equal((await (await call('messages-pilot')).json()).online,true);
  const executablePath = [process.env.BOB_BROWSER_PATH, chromium.executablePath()].find(p => p && existsSync(p));
  if (executablePath) {
    const browser = await chromium.launch({executablePath});
    try {
      const page = await browser.newPage({viewport:{width:390,height:844}});
      await page.context().addCookies([{name:'bob',value:cookie.slice(4),url:origin}]);
      await page.goto(origin);
      const notice = page.locator('#proactive-notices .checkin-card').filter({hasText:'Test contact'});
      await notice.waitFor();
      assert.match(await notice.innerText(),/response/);
      await notice.getByRole('button',{name:'Messages connection'}).click();
      await page.locator('#messages-pilot-status').getByText('Mac helper connected.').waitFor();
      assert.ok(await page.locator('#messages-pilot-revoke').isVisible());
      assert.equal(await page.locator('#messages-pilot-token-box').isVisible(),false);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    } finally { await browser.close(); }
  }
  assert.equal((await call('proactive',undefined,'')).status,401);
  assert.equal((await call('proactive/dismiss',{id:result.textNotices[0].id})).status,200);
  assert.equal((await (await call('proactive')).json()).textNotices.length,0);
  await hook(payload('Urgent, can you call?'));
  assert.equal((await (await call('proactive')).json()).textNotices.length,1);
  assert.equal((await call('messages-pilot/revoke',{})).status,200);
  assert.equal((await (await call('proactive')).json()).textNotices.length,0);
  assert.equal((await hook(payload('A new question?'))).status,503);
  assert.equal((await fetch(origin+'/device/messages/heartbeat',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'})).status,401);
});
