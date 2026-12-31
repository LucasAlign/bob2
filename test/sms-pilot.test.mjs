import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHmac } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { smsConfig, smsPilot, signedSms, twiml } from '../sms-pilot.mjs';
const env={BOB_SMS_PILOT:'1',BOB_SMS_ACCOUNT_SID:'AC'+'a'.repeat(32),BOB_SMS_AUTH_TOKEN:'test-only-token-'+ 'b'.repeat(32),BOB_SMS_NUMBER:'+12025550100',BOB_SMS_TEST_PHONE:'+12025550101',BOB_SMS_OWNER_EMAIL:'ann@example.com'};
const cfg=smsConfig(env,'https://bob.example.test');
let seq=0;
function form(body,extra={}) { return new URLSearchParams({AccountSid:cfg.account,From:cfg.from,To:cfg.to,MessageSid:'SM'+(++seq).toString(16).padStart(32,'0'),NumMedia:'0',Body:body,...extra}); }
function signature(fields, config=cfg) { return createHmac('sha1',config.secret).update(config.url+[...fields].sort(([a],[b])=>a.localeCompare(b,'en',{sensitivity:'variant'})).map(([k,v])=>k+v).join('')).digest('base64'); }
// Twilio uses byte/lexical sorting; these field names contain only ASCII with distinct capital initials.
test('signature, sender, destination, account, media and configuration are validated',()=>{
  assert.equal(smsConfig({...env,BOB_SMS_PILOT:'0'},cfg.origin),null);
  assert.equal(smsConfig({...env,BOB_SMS_TEST_PHONE:env.BOB_SMS_NUMBER},cfg.origin),null);
  const f=form('PING');
  assert.equal(signedSms(f.toString(),signature(f),cfg).body,'PING');
  assert.throws(()=>signedSms(f.toString(),'forged',cfg),/signature/);
  f.set('Body','changed'); assert.throws(()=>signedSms(f.toString(),'forged',cfg));
  for(const e of [{From:'+12025550102'},{To:'+12025550102'},{AccountSid:'AC'+'b'.repeat(32)},{NumMedia:'1'},{MessageSid:'bad'}]){
    const f=form('PING',e); assert.equal(signedSms(f.toString(),signature(f),cfg),null);
  }
  const f2=form('PING');f2.append('From',cfg.from);assert.throws(()=>signedSms(f2.toString(),signature(f2),cfg),/Ambiguous/);
  assert.ok(twiml('<&').includes('&lt;&amp;'));
});
test('consent, pairing, one reply per event, account isolation, expiry, opt-out and no private text storage',()=>{
  let now=Date.now(); const aDb=new DatabaseSync(':memory:');const a=smsPilot(aDb,()=>now);const b=smsPilot(new DatabaseSync(':memory:'),()=>now);
  const event=(body,extra={})=>signedSms((f=form(body,extra)).toString(),signature(f),cfg);let f;
  assert.equal(a.receive(event('PING'),cfg),'');
  let p=a.pair(cfg); assert.equal(b.receive(event(p.code),cfg),''); assert.equal(a.receive(event('PING'),cfg),'');
  now+=600001; assert.equal(a.receive(event(p.code),cfg),'');
  p=a.pair(cfg);assert.match(a.receive(event(p.code),cfg),/connected/);
  const ping=event('PING');assert.match(a.receive(ping,cfg),/Bob is here/);assert.equal(a.receive(ping,cfg),'');
  assert.equal(b.status(cfg).enabled,false);
  const secretText='private synthetic message';a.receive(event(secretText),cfg);
  assert.ok(!JSON.stringify(aDb.prepare('SELECT * FROM sms_pilot_seen').all()).includes(secretText));
  assert.equal(a.receive(event('STOP'),cfg),''); assert.equal(a.status(cfg).enabled,false);
  assert.equal(a.receive(event('START'),cfg),''); assert.equal(a.receive(event('PING'),cfg),'');
});
test('real HTTP routes require signed-in consent and correctly signed webhook', {timeout:60000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'bob-sms-'));
  const port=14400+Math.floor(Math.random()*400),origin='http://127.0.0.1:'+port;
  const c=smsConfig(env,origin);
  const proc=spawn(process.execPath,['--import','./test/fixtures/google-signin-mock.mjs','server.mjs'],{env:{...process.env,...env,BOB_HOST:'127.0.0.1',BOB_PORT:String(port),BOB_ORIGIN:origin,BOB_DATA:dir,GOOGLE_CLIENT_ID:'c',GOOGLE_CLIENT_SECRET:'s',BOB_ALLOWED_EMAILS:'ann@example.com,bob@example.com',ANTHROPIC_API_KEY:'',OPENAI_API_KEY:''}});
  t.after(()=>{proc.kill();rmSync(dir,{recursive:true,force:true});});
  await new Promise((resolve,reject)=>{proc.stdout.on('data',x=>{if(String(x).includes('ready'))resolve()});proc.stderr.on('data',x=>{if(String(x).includes('ReferenceError'))reject(new Error(String(x)))});proc.on('exit',x=>reject(new Error('exit '+x)));});
  async function login(sub,email){const start=await fetch(origin+'/auth/signin',{redirect:'manual'});const state=new URL(start.headers.get('location')).searchParams.get('state');const back=await fetch(origin+'/auth/callback?code='+encodeURIComponent('person:'+sub+':'+email)+'&state='+state,{redirect:'manual'});return back.headers.get('set-cookie')?.split(';')[0];}
  const own=await login('111','ann@example.com'), other=await login('222','bob@example.com');
  const call=(path,cookie,body)=>fetch(origin+'/api/'+path,{method:body===undefined?'GET':'POST',headers:{cookie,origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const hook=async(f,sig=signature(f,c))=>fetch(origin+'/webhooks/sms',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded','x-twilio-signature':sig},body:f.toString()});
  assert.equal((await call('sms-pilot/pair','',{consent:'dedicated-text-test'})).status,401);
  assert.equal((await call('sms-pilot/pair',other,{consent:'dedicated-text-test'})).status,403);
  assert.equal((await hook(form('PING'),'bad')).status,403);
  assert.doesNotMatch(await (await hook(form('PING'))).text(),/<Message>/);
  const pair=await(await call('sms-pilot/pair',own,{consent:'dedicated-text-test'})).json();
  assert.equal(pair.number,c.to);
  assert.doesNotMatch(await(await hook(form(pair.code,{From:'+12025550102'}))).text(),/<Message>/);
  assert.match(await(await hook(form(pair.code))).text(),/connected/);
  assert.equal((await(await call('sms-pilot',own)).json()).enabled,true);
  assert.equal((await(await call('sms-pilot',other)).json()).enabled,false);
  const ping=form('PING');
  assert.match(await(await hook(ping)).text(),/Bob is here/);
  assert.doesNotMatch(await(await hook(ping)).text(),/<Message>/);
  const executablePath = [process.env.BOB_BROWSER_PATH,chromium.executablePath()].find(p=>p&&existsSync(p));
  if(executablePath) {
    const browser=await chromium.launch({executablePath});
    try {
      const page=await browser.newPage({viewport:{width:390,height:844}});
      await page.context().addCookies([{name:'bob',value:own.slice(4),url:origin}]);
      await page.goto(origin);
      await page.getByRole('link',{name:'Bob settings'}).click();
      await page.locator('#sms-pilot-status').getByText('Texting connected.',{exact:false}).waitFor();
      assert.equal(await page.locator('#sms-pilot-section').isVisible(),true);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.locator('#sms-pilot-revoke').click();
      await page.locator('#sms-pilot-status').getByText('Not connected.',{exact:true}).waitFor();
      await page.locator('#sms-pilot-pair').click();
      await page.locator('#sms-pilot-status').getByText(/Text CONNECT [A-F0-9]{16}/).waitFor();
      const code=(await page.locator('#sms-pilot-status').innerText()).match(/CONNECT [A-F0-9]{16}/)[0];
      assert.match(await(await hook(form(code))).text(),/connected/);
      await page.goto(origin+'/?sms_test=paired');
      await page.getByRole('link',{name:'Bob settings'}).click();
      await page.locator('#sms-pilot-status').getByText('Texting connected.',{exact:false}).waitFor();
      await page.context().addCookies([{name:'bob',value:other.slice(4),url:origin}]);
      await page.goto(origin+'/?sms_test=other');
      await page.getByRole('link',{name:'Bob settings'}).click();
      assert.equal(await page.locator('#sms-pilot-section').isVisible(),false);
    } finally {await browser.close();}
  }
  await call('sms-pilot/revoke',own,{});
  assert.doesNotMatch(await(await hook(form('PING'))).text(),/<Message>/);
});
