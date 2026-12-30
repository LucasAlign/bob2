import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { mintAssertion,ownerKey } from '../backend/auth.mjs';
import { createBobService } from '../backend/server.mjs';
import { approvedDraft,privateDraftId } from '../integrations/collab/lib/bob/actions.ts';

const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const pub=publicKey.export({type:'spki',format:'pem'}),priv=privateKey.export({type:'pkcs8',format:'pem'});
const respond=text=>({text,provider:'test',model:'controlled',usage:{input:45,output:25}});
const src=new URL('../integrations/collab/public/bob/',import.meta.url);

test('work tools UI shows exact app approvals and private sign-in with explicit snapshot consent',{timeout:45000},async()=>{
  let status='pending',approvals=0,opened=0,closed=0;const screenshot='aGVsbG8=',proposal={id:'action-1',digest:'reviewed-digest',app:'outlook',account:'member@example.com',payload:{kind:'outlook.send',to:'recipient@example.com',subject:'Member follow-up',body:'Exact approved message'}};
  let authId,authClosed=0,shared=0,privateSteps=0;const av=(phase='member',revision='r-login',done=false)=>({id:authId,site:'fixture',origin:'https://example.org',phase,revision,url:'https://example.org/'+(done?'dashboard':'login'),screenshot,stepsRemaining:40,expiresAt:Date.now()+600000,canHandoff:done,controls:done?[]:[{index:0,label:'Password',secret:true,fillable:true,submit:false,clickable:false},{index:1,label:'Sign in',fillable:false,submit:true,clickable:false}],preview:phase==='assist'?{digest:'reviewed-excerpt',snapshot:{url:'https://example.org/dashboard',title:'Dashboard',text:'Reviewed page excerpt',controls:[]}}:null});
  const app=createServer(async(req,res)=>{
    const send=value=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
    if(req.url==='/bob/workspace.js'||req.url==='/bob/workspace.css'){const file=req.url.split('/').at(-1);res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':'text/css'});res.end(readFileSync(new URL(file,src)));return;}
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const data=chunks.length?JSON.parse(Buffer.concat(chunks)):{};
    switch(req.url){
      case '/api/bob/me':return send({personId:'fixture',usage:{active:true,creditLimit:300,remaining:298,used:2,reserved:0},modelConfigured:true,appActionsConfigured:true,computerConfigured:true,authenticatedComputerConfigured:true});
      case '/api/bob/agents':return send({agents:[]});case '/api/bob/conversations':return send({conversations:[]});case '/api/bob/jobs':return send({jobs:[]});case '/api/bob/routines':return send({routines:[]});
      case '/api/bob/tools/status':return send({appActionsConfigured:true,computerConfigured:true,authenticatedComputerConfigured:true,sites:[{id:'fixture',label:'Test sign-in',origin:'https://example.org'}],availableApps:['outlook','outlook_calendar'],connections:[{app:'outlook',email:'member@example.com'}]});
      case '/api/bob/tools/actions':return send({proposals:[{...proposal,status,providerRef:status==='accepted'?'HTTP 202 accepted; delivery not verified':null}]});
      case '/api/bob/tools/actions/approve':assert.deepEqual(data,{id:proposal.id,digest:proposal.digest,confirmed:true});approvals++;status='accepted';return send({...proposal,status});
      case '/api/bob/tools/computer/open':assert.equal(data.url,'https://example.org/');opened++;return send({id:data.id,revision:'r1',url:data.url,title:'Public work fixture',text:'Public screen',controls:[],screenshot,stepsRemaining:20});
      case '/api/bob/tools/computer/close':closed++;return send({closed:true});
      case '/api/bob/tools/auth-browser/open':authId=data.id;assert.equal(data.site,'fixture');return send(av());
      case '/api/bob/tools/auth-browser/member-step':privateSteps++;assert.equal(data.confirmed,true);if(data.action.kind==='fill'){assert.equal(data.action.value,'fixture-password-only');return send(av('member','r-filled'));}assert.equal(data.action.kind,'submit');return send(av('member','r-dashboard',true));
      case '/api/bob/tools/auth-browser/handoff':assert.equal(data.revision,'r-dashboard');return send(av('assist','r-shared',true));
      case '/api/bob/tools/auth-browser/plan':assert.deepEqual(data,{id:authId,revision:'r-shared',digest:'reviewed-excerpt',goal:'Read report',confirmed:true});shared++;return send({job:{id:'auth-plan'}});
      case '/api/bob/tools/auth-browser/close':authClosed++;return send({closed:true});
      default:res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><link rel="stylesheet" href="/bob/workspace.css"><div id="root"></div><script type="module">import {mountBob} from "/bob/workspace.js"; mountBob(document.getElementById("root"))</script>');
    }
  });app.listen(0,'127.0.0.1');await once(app,'listening');let browser;
  try{for(const channel of ['chrome','msedge',undefined]){try{browser=await chromium.launch({channel,headless:true,timeout:6000});break;}catch{}}assert.ok(browser);const page=await browser.newPage();const errors=[];let confirm=false;page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>confirm?d.accept():d.dismiss());await page.goto('http://127.0.0.1:'+app.address().port);await page.getByRole('button',{name:'Work tools',exact:true}).click();await page.getByText('Exact approved message',{exact:true}).waitFor();assert.equal(approvals,0);await page.getByRole('button',{name:'Approve and execute · 1 credit'}).click();assert.equal(approvals,0);confirm=true;await page.getByRole('button',{name:'Approve and execute · 1 credit'}).click();await page.getByText('Provider response: HTTP 202 accepted; delivery not verified').waitFor();assert.equal(approvals,1);
    await page.getByLabel('Public website URL').fill('https://example.org/');await page.getByRole('button',{name:'Open · 2 credits'}).click();await page.getByRole('heading',{name:'Public work fixture'}).waitFor();assert.equal(opened,1);await page.getByRole('button',{name:'Close session'}).click();await page.getByLabel('Public website URL').waitFor();assert.equal(closed,1);
    await page.getByRole('button',{name:'Start private sign-in · 2 credits'}).click();const password=page.getByLabel('Private field: Password');await password.fill('fixture-password-only');assert.equal(await password.getAttribute('type'),'password');await page.getByRole('button',{name:'Type privately · 1 credit'}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="Private field: Password"]')?.value==='');assert.equal(privateSteps,1);
    await page.getByRole('button',{name:'Submit sign-in · 1 credit'}).click();await page.getByRole('heading',{name:'https://example.org/dashboard'}).waitFor();assert.equal(privateSteps,2);assert.equal(shared,0);await page.getByRole('button',{name:'Finish sign-in & review page for Bob · 1 credit'}).click();await page.getByText('Review the exact text Bob will receive').waitFor();assert.equal(shared,0);
    await page.getByLabel('Authenticated browser task').fill('Read report');confirm=false;await page.getByRole('button',{name:'Share reviewed text & ask Bob'}).click();assert.equal(shared,0);confirm=true;await page.getByRole('button',{name:'Share reviewed text & ask Bob'}).click();await page.getByRole('button',{name:"Check Bob's result"}).waitFor();assert.equal(shared,1);await page.getByRole('button',{name:'Close & clear session'}).click();await page.getByLabel('Approved sign-in site').waitFor();assert.equal(authClosed,1);assert.deepEqual(errors,[]);
  }finally{await browser?.close();await new Promise(r=>app.close(r));}
});

test('Collab member browser workflow uses real signed backend for chat, files, delegation, memory, routines and usage', {timeout:60_000},async()=>{
  const db=new DatabaseSync(':memory:');
  const calls=[];
  const service=createBobService({db,publicKey:pub,interval:30,model:{configured:true,webResearch:true,async run(payload){
    calls.push(payload);
    if(payload.web)return {...respond('Public research result'),citations:[{url:'https://example.org/public',title:'Public source',start:0,end:6}]};
    if(payload.json)return respond(JSON.stringify({assignments:[{agent:'operations',task:'Analyze attached document'},{agent:'communications',task:'Prepare customer update'}]}));
    await new Promise(r=>setTimeout(r,120));
    return respond(payload.input.reports?'Team coordination finished. Review the recommendations.':payload.input.documents?.length?'Reviewed the member document.':'Hello from the controlled test model.');
  }}});
  service.server.listen(0,'127.0.0.1');await once(service.server,'listening');
  const backend='http://127.0.0.1:'+service.server.address().port;
  const now=Date.now();
  const writes=new Map();
  service.engine.syncEntitlement(ownerKey({tenant:'sbra',sub:'member-a'}),{tenant:'sbra',person:'member-a',body:{active:true,periodStart:now-1000,periodEnd:now+86400000,creditLimit:13,revision:1,validUntil:now+3600000}});
  const app=createServer(async(req,res)=>{
    try{
      if(req.method==='POST'&&req.url==='/api/bob/actions/opportunity'){
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const data=approvedDraft(JSON.parse(Buffer.concat(chunks)));
        const job=data&&service.engine.detailJob(ownerKey({tenant:'sbra',sub:'member-a'}),data.jobId);
        assert.equal(job.status,'completed');assert.ok(data);assert.equal(data.title,'Reviewed private request');
        const draft=privateDraftId('member-a',data.jobId),created=!writes.has(draft);writes.set(draft,data);
        res.writeHead(created?201:200,{'Content-Type':'application/json'});res.end(JSON.stringify({id:draft,created,visibility:'private'}));return;
      }
      if(req.url.startsWith('/api/bob/context/directory?')){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({organizations:[{name:'Controlled Test Business'}],scope:'Test directory fixture'}));return;}
      if(req.url.startsWith('/api/bob/')){
        const headers={Authorization:'Bearer '+mintAssertion(priv,{sub:'member-a'})};
        if(req.headers['content-type'])headers['Content-Type']=req.headers['content-type'];
        if(req.headers['idempotency-key'])headers['Idempotency-Key']=req.headers['idempotency-key'];
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const r=await fetch(backend+'/v1/'+req.url.slice('/api/bob/'.length),{method:req.method,headers,body:chunks.length?Buffer.concat(chunks):undefined});
        res.writeHead(r.status,{'Content-Type':r.headers.get('content-type')});res.end(Buffer.from(await r.arrayBuffer()));return;
      }
      if(req.url==='/bob/workspace.js'||req.url==='/bob/workspace.css'){
        const file=req.url.split('/').at(-1);res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':'text/css'});res.end(readFileSync(new URL(file,src)));return;
      }
      res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}</style><link rel="stylesheet" href="/bob/workspace.css"><div id="root"></div><script type="module">import {mountBob} from "/bob/workspace.js"; mountBob(document.getElementById("root"));</script>');
    }catch(e){res.writeHead(500);res.end('test proxy error');}
  });
  app.listen(0,'127.0.0.1');await once(app,'listening');
  let browser;
  try{
    for(const channel of ['chrome','msedge',undefined]){try{browser=await chromium.launch({channel,headless:true,timeout:6000});break;}catch{}}
    assert.ok(browser,'An installed browser is required.');
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',dialog=>dialog.accept());
    await page.goto('http://127.0.0.1:'+app.address().port);
    await page.getByRole('button',{name:'Start a conversation'}).click();
    await page.locator('input[type=file]').setInputFiles({name:'project.txt',mimeType:'text/plain',buffer:Buffer.from('Customer deliverable: test confidential project.')});
    await page.getByText('project.txt ·', {exact:false}).waitFor();
    await page.getByText('Attach SBRA directory excerpt',{exact:true}).click();
    await page.getByLabel('Directory search').fill('test');
    await page.getByRole('button',{name:'Find & attach'}).click();
    await page.getByText('sbra-directory.json ·',{exact:false}).waitFor();
    await page.getByLabel('Message',{exact:true}).fill('Summarize the file');
    await page.getByRole('button',{name:'Send',exact:true}).click();
    await page.getByText('Reviewed the member document.',{exact:true}).waitFor({timeout:12000});
    assert.ok(JSON.stringify(calls).includes('test confidential project'));
    assert.ok(JSON.stringify(calls).includes('Controlled Test Business'));
    await page.getByLabel('Work mode').selectOption('delegate');
    await page.getByLabel('Message',{exact:true}).fill('Delegate project review');
    await page.getByRole('button',{name:'Send',exact:true}).click();
    await page.getByText('Team coordination finished. Review the recommendations.',{exact:true}).waitFor({timeout:12000});
    await page.getByText('Operations · Completed',{exact:true}).waitFor();
    if(process.env.BOB_COLLAB_SCREENSHOT)await page.screenshot({path:process.env.BOB_COLLAB_SCREENSHOT,fullPage:true});
    await page.getByRole('button',{name:'Create private Collab draft',exact:true}).click();
    await page.getByLabel('Title',{exact:true}).fill('Reviewed private request');
    await page.getByRole('button',{name:'Save private draft in Collab',exact:true}).click();
    await page.getByRole('heading',{name:'Private draft saved',exact:true}).waitFor();
    assert.equal(writes.size,1);
    await page.getByRole('button',{name:'Workforce',exact:true}).click();
    await page.getByRole('button',{name:'+ New agent',exact:true}).click();
    await page.getByLabel('Name',{exact:true}).fill('Project Specialist');
    await page.getByLabel('Responsibilities',{exact:true}).fill('Review timelines and risks.');
    await page.getByRole('button',{name:'Save agent'}).click();
    const card=page.locator('.bw-agent').filter({hasText:'Project Specialist'});
    await card.waitFor();await card.getByRole('button',{name:'Edit & memory'}).click();
    await page.getByLabel('Add memory',{exact:true}).fill('Prefer concise weekly summaries.');
    await page.getByRole('button',{name:'Remember'}).click();
    await page.getByText('Prefer concise weekly summaries.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Routines',exact:true}).click();
    await page.getByRole('button',{name:'+ New routine',exact:true}).click();
    await page.getByLabel('Name',{exact:true}).fill('Daily planning');
    await page.getByLabel('Assignment',{exact:true}).fill('Draft today’s plan');
    await page.getByRole('button',{name:'Schedule routine'}).click();
    await page.locator('.bw-record').getByRole('heading',{name:'Daily planning'}).waitFor();
    await page.getByRole('button',{name:'Run now',exact:true}).click();
    await page.getByText('Hello from the controlled test model.',{exact:true}).waitFor({timeout:12000});
    await page.getByLabel('Work mode').selectOption('research');
    await page.getByLabel('Message',{exact:true}).fill('Public research question');
    await page.getByRole('button',{name:'Research · 5 credits'}).click();
    await page.getByRole('link',{name:'Public source',exact:true}).waitFor({timeout:12000});
    assert.equal(await page.getByRole('link',{name:'Public source',exact:true}).getAttribute('href'),'https://example.org/public');
    await page.reload();await page.getByRole('button',{name:'Workforce',exact:true}).click();
    await page.locator('.bw-agent').getByRole('heading',{name:'Project Specialist'}).waitFor();
    await page.getByRole('button',{name:'Conversations',exact:true}).click();
    await page.getByLabel('Work mode').selectOption('delegate');
    await page.getByLabel('Message',{exact:true}).fill('Request beyond allowance');
    assert.equal(await page.getByRole('button',{name:'Send',exact:true}).isDisabled(),true);
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal overflow');
    assert.equal(service.engine.usage(ownerKey({tenant:'sbra',sub:'member-a'})).used,11);
    assert.deepEqual(errors,[]);
  }finally{await browser?.close();await new Promise(resolve=>app.close(resolve));await service.close();db.close();}
});

test('member action broker rejects hidden publish, identity and organization fields, and uses deterministic owner-scoped IDs',()=>{
  const valid={jobId:'11111111-1111-4111-8111-111111111111',confirmed:true,kind:'need',title:' Request ',detail:' Approved draft ',geography:''};
  assert.equal(approvedDraft(valid).title,'Request');
  for(const input of [{...valid,confirmed:false},{...valid,visibility:'community'},{...valid,organizationId:'other'},{...valid,personId:'other'},{...valid,kind:'publish'}])assert.equal(approvedDraft(input),null);
  assert.equal(privateDraftId('a',valid.jobId),privateDraftId('a',valid.jobId));
  assert.notEqual(privateDraftId('a',valid.jobId),privateDraftId('b',valid.jobId));
});
