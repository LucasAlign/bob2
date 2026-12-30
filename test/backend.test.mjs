import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { mintAssertion,ownerKey } from '../backend/auth.mjs';
import { createBobService } from '../backend/server.mjs';
import { bobEngine } from '../backend/engine.mjs';
import { createModel } from '../backend/model.mjs';

const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const pub=publicKey.export({type:'spki',format:'pem'}),priv=privateKey.export({type:'pkcs8',format:'pem'});
const start=Date.UTC(2026,11,29,12),HOUR=3_600_000;
const ent=(now,limit=20,revision=1)=>({active:true,periodStart:start-24*HOUR,periodEnd:start+29*24*HOUR,creditLimit:limit,revision,validUntil:now+23*HOUR});
const member=person=>ownerKey({tenant:'sbra',sub:person});
const result=(text)=>({text,usage:{input:12,output:8},provider:'test',model:'controlled-test'});

test('standalone HTTP API authenticates Collab, isolates members, persists conversation and delegates under a hard cap',async()=>{
  const db=new DatabaseSync(':memory:');let now=start;
  const calls=[];
  let simultaneous=0,parallel=0;
  const model={configured:true,async run(input){
    calls.push(input);
    if(input.json)return result(JSON.stringify({assignments:[{agent:'operations',task:'Review projects'},{agent:'communications',task:'Draft follow-up'}]}));
    simultaneous++;parallel=Math.max(parallel,simultaneous);
    await new Promise(r=>setTimeout(r,15));simultaneous--;
    return result(input.input.reports?'Bob consolidated specialist findings':input.input.assistant?.name+' response');
  }};
  const service=createBobService({db,publicKey:pub,model,clock:()=>now,interval:0});
  service.server.listen(0,'127.0.0.1');await once(service.server,'listening');
  const origin='http://127.0.0.1:'+service.server.address().port;
  const token=(sub,kind='member')=>mintAssertion(priv,{sub,kind,scope:kind==='service'?'entitlements:write':undefined,clock:()=>now});
  async function request(path,auth,{method='GET',data,key}={}){
    const headers={...(auth?{Authorization:'Bearer '+auth}:{}),...(data!==undefined?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})};
    const res=await fetch(origin+path,{method,headers,...(data!==undefined?{body:JSON.stringify(data)}:{})});return {status:res.status,data:await res.json()};
  }
  const a=()=>token('alice'),b=()=>token('bobbie'),svc=()=>token('collab-server','service');
  try{
    assert.equal((await request('/v1/me')).status,401);
    assert.equal((await request('/v1/me',svc())).status,401);
    assert.equal((await request('/v1/conversations',a(),{method:'POST',data:{}})).status,403);
    assert.equal((await request('/v1/internal/entitlements/alice',a(),{method:'PUT',data:ent(now,6)})).status,401);
    assert.equal((await request('/v1/internal/entitlements/alice',svc(),{method:'PUT',data:ent(now,6)})).status,200);
    assert.equal((await request('/v1/internal/entitlements/bobbie',svc(),{method:'PUT',data:ent(now,20)})).status,200);
    assert.equal((await request('/v1/agents',a())).data.agents.length,7);
    const agent=(await request('/v1/agents',a(),{method:'POST',data:{name:'Farm',instructions:'Plan maintenance'}})).data;
    assert.equal((await request('/v1/agents/'+agent.id+'/memory',b())).status,404);
    await request('/v1/agents/operations/memory',a(),{method:'POST',data:{content:'ALICE PRIVATE OPERATIONS MEMORY'}});
    await request('/v1/agents/operations/memory',b(),{method:'POST',data:{content:'BOBBIE PRIVATE MEMORY'}});
    const thread=(await request('/v1/conversations',a(),{method:'POST',data:{title:'Alice business'}})).data;
    const thread2=(await request('/v1/conversations',a(),{method:'POST',data:{title:'Other'}})).data;
    assert.equal((await request('/v1/conversations/'+thread.id+'/messages',b())).status,404);
    const url='/v1/conversations/'+thread.id+'/messages';
    const first=await request(url,a(),{method:'POST',data:{text:'Review projects and email',mode:'delegate'},key:'mission-0001'});
    assert.equal(first.status,202);assert.equal(first.data.reservedCredits,6);
    assert.equal((await request(url,a(),{method:'POST',data:{text:'Review projects and email',mode:'delegate'},key:'mission-0001'})).data.id,first.data.id);
    assert.equal((await request(url,a(),{method:'POST',data:{text:'Changed prompt',mode:'delegate'},key:'mission-0001'})).status,409);
    assert.equal((await request('/v1/conversations/'+thread2.id+'/messages',a(),{method:'POST',data:{text:'Hello'},key:'chat-0002'})).status,402);
    assert.equal((await request('/v1/jobs/'+first.data.id,b())).status,404);
    assert.equal((await request('/v1/jobs/'+first.data.id+'/events',b())).status,404);
    await service.engine.tick();
    const job=(await request('/v1/jobs/'+first.data.id,a())).data;
    assert.equal(job.status,'completed');assert.equal(job.steps.length,2);assert.equal(job.modelCalls.length,4);assert.ok(parallel>1);
    assert.equal(job.result,'Bob consolidated specialist findings');
    const u=(await request('/v1/usage',a())).data;assert.equal(u.used,4);assert.equal(u.reserved,0);assert.equal(u.remaining,2);
    const history=(await request(url,a())).data.messages;assert.deepEqual(history.map(m=>m.role),['user','assistant']);
    const evidence=(await request('/v1/jobs/'+job.id+'/events',a())).data.events;assert.ok(evidence.some(e=>e.event==='assigned'));
    assert.ok(JSON.stringify(calls).includes('ALICE PRIVATE OPERATIONS MEMORY'));assert.ok(!JSON.stringify(calls).includes('BOBBIE PRIVATE MEMORY'));
    // Quota accounting stays private and cannot be reset with a stale or
    // overlapping entitlement period.
    assert.equal((await request('/v1/usage',b())).data.used,0);
    assert.equal((await request('/v1/internal/entitlements/alice',svc(),{method:'PUT',data:{...ent(now,100),revision:1}})).status,409);
    const queued=await request('/v1/conversations/'+thread2.id+'/messages',a(),{method:'POST',data:{text:'Hello'},key:'chat-0002'});
    assert.equal(queued.status,202);
    await request('/v1/jobs/'+queued.data.id+'/cancel',a(),{method:'POST'});
    assert.equal((await request('/v1/usage',a())).data.reserved,0);
    const revoke=await request('/v1/internal/entitlements/alice',svc(),{method:'PUT',data:{...ent(now,6,2),active:false}});
    assert.equal(revoke.status,200);assert.equal(revoke.data.active,false);
    assert.equal((await request('/v1/conversations/'+thread2.id+'/messages',a(),{method:'POST',data:{text:'Hello again'},key:'chat-0003'})).status,403);
    assert.equal((await request(url,a())).data.messages.length,2,'member may read their existing work after lapse');
    now+=121_000;assert.equal((await request('/v1/me',mintAssertion(priv,{sub:'alice',clock:()=>start}))).status,401);
  }finally{await service.close();db.close();}
});

test('routines run on a valid entitlement lease and stop when it expires; data survives engine recreation',async()=>{
  let now=start;const db=new DatabaseSync(':memory:');
  const model={configured:true,async run(){return result('Routine response');}};
  try{
    let engine=bobEngine(db,{model,clock:()=>now});
    engine.syncEntitlement(member('alice'),{tenant:'sbra',person:'alice',body:ent(now,12)});
    const routine=engine.createRoutine(member('alice'),{name:'Hourly priorities',prompt:'Summarize priorities',hours:1,mode:'chat'});
    engine.addMemory(member('alice'),'bob','Remember farmer preferences');
    now+=HOUR;await engine.tick();await engine.tick();assert.equal(engine.listJobs(member('alice')).length,1);
    assert.equal(engine.usage(member('alice')).used,1);
    engine=bobEngine(db,{model,clock:()=>now});
    assert.equal(engine.agentMemory(member('alice'),'bob')[0].content,'Remember farmer preferences');
    assert.equal(engine.listJobs(member('alice'))[0].status,'completed');
    now+=24*HOUR;await engine.tick();
    assert.equal(engine.routines(member('alice'))[0].last_error,'ENTITLEMENT_REQUIRED');
    assert.equal(engine.listJobs(member('alice')).length,1);
    assert.equal(engine.routines(member('alice'))[0].id,routine.id);
  }finally{db.close();}
});

test('revocation cancels a running job and retains consumed credit without permitting further calls',async()=>{
  const db=new DatabaseSync(':memory:');let started;
  const model={configured:true,async run({signal}){await new Promise(resolve=>{started=true;signal.addEventListener('abort',resolve,{once:true});});return result('Do not expose after revocation');}};
  try{
    const engine=bobEngine(db,{model,clock:()=>start});
    const owner=member('one');engine.syncEntitlement(owner,{tenant:'sbra',person:'one',body:ent(start,10)});
    const thread=engine.createConversation(owner,{});
    const job=engine.enqueue(owner,thread.id,{text:'Work',mode:'chat',key:'job-00001'});
    const tick=engine.tick();while(!started)await new Promise(r=>setTimeout(r,1));
    engine.syncEntitlement(owner,{tenant:'sbra',person:'one',body:{...ent(start,10,2),active:false}});
    await tick;
    assert.equal(engine.detailJob(owner,job.id).status,'canceled');assert.equal(engine.usage(owner).used,1);assert.equal(engine.usage(owner).reserved,0);
    assert.equal(engine.messages(owner,thread.id).length,1);
  }finally{db.close();}
});

test('model must be configured; no simulated completion or hidden credit charge',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const engine=bobEngine(db,{model:{configured:false,run(){throw Error('must not run');}},clock:()=>start});
    const owner=member('one');engine.syncEntitlement(owner,{tenant:'sbra',person:'one',body:ent(start,10)});
    const conversation=engine.createConversation(owner,{});
    assert.throws(()=>engine.enqueue(owner,conversation.id,{text:'Work',key:'request-01'}),{code:'MODEL_UNAVAILABLE'});
    assert.equal(engine.usage(owner).used,0);assert.equal(engine.usage(owner).reserved,0);
  }finally{db.close();}
});

test('model provider adapters record actual token usage and reject incomplete results',async()=>{
  const seen=[];
  const openai=createModel({provider:'openai',model:'configured-model',key:'test-key',fetcher:async(url,request)=>{
    seen.push({url,request});return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Controlled response'}]}],usage:{input_tokens:123,output_tokens:45}}));
  }});
  const work={instructions:'Test',input:{prompt:'Hello'},maxOutputTokens:100,signal:new AbortController().signal};
  assert.deepEqual((await openai.run(work)).usage,{input:123,output:45});
  assert.equal(JSON.parse(seen[0].request.body).store,false);
  const anthropic=createModel({provider:'anthropic',model:'configured-model',key:'test-key',fetcher:async()=>new Response(JSON.stringify({stop_reason:'max_tokens',content:[{type:'text',text:'Partial'}],usage:{input_tokens:10,output_tokens:100}}))});
  await assert.rejects(()=>anthropic.run(work),{code:'INCOMPLETE_MODEL_RESULT'});
});

test('conversation attachments and deletion are private, bounded, and cannot reset credit usage',async()=>{
  const db=new DatabaseSync(':memory:');const calls=[];
  const engine=bobEngine(db,{clock:()=>start,model:{configured:true,async run(p){calls.push(p);return result('Reviewed private file');}}});
  const alice=member('alice'),other=member('other');
  try{
    for(const person of ['alice','other'])engine.syncEntitlement(member(person),{tenant:'sbra',person,body:ent(start,10)});
    const thread=engine.createConversation(alice,{}),otherThread=engine.createConversation(other,{});
    const file=engine.addFile(alice,thread.id,{name:'notes.txt',content:'ALICE PRIVATE ATTACHMENT'});
    assert.equal(engine.files(alice,thread.id)[0].name,'notes.txt');
    assert.throws(()=>engine.files(other,thread.id),{code:'NOT_FOUND'});
    assert.throws(()=>engine.removeFile(other,otherThread.id,file.id),{code:'NOT_FOUND'});
    assert.throws(()=>engine.addFile(alice,thread.id,{name:'evil.exe',content:'test'}),{code:'INVALID_FILE'});
    assert.throws(()=>engine.addFile(alice,thread.id,{name:'large.txt',content:'x'.repeat(24001)}),{code:'FILE_LIMIT'});
    const job=engine.enqueue(alice,thread.id,{text:'Review',key:'file-0001'});
    assert.throws(()=>engine.removeFile(alice,thread.id,file.id),{code:'THREAD_BUSY'});
    assert.throws(()=>engine.deleteConversation(alice,thread.id),{code:'THREAD_BUSY'});
    await engine.tick();
    assert.ok(JSON.stringify(calls).includes('ALICE PRIVATE ATTACHMENT'));
    assert.equal(engine.usage(alice).used,1);
    assert.throws(()=>engine.deleteConversation(other,thread.id),{code:'NOT_FOUND'});
    assert.deepEqual(engine.deleteConversation(alice,thread.id),{ok:true});
    assert.throws(()=>engine.detailJob(alice,job.id),{code:'NOT_FOUND'});
    assert.equal(engine.usage(alice).used,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM bob_files').get().n,0);
  }finally{await engine.close();db.close();}
});

test('public research reserves a separate allowance and never forwards private memory, chat history or attachments',async()=>{
  const db=new DatabaseSync(':memory:');const calls=[];
  const model={configured:true,webResearch:true,async run(p){calls.push(p);return {...result('Research result'),citations:[{url:'https://example.org/source',title:'Test source',start:0,end:8}]};}};
  const engine=bobEngine(db,{clock:()=>start,model,researchCredits:5});
  const owner=member('alice');
  try{
    engine.syncEntitlement(owner,{tenant:'sbra',person:'alice',body:ent(start,8)});
    engine.addMemory(owner,'bob','PRIVATE MEMORY');
    const thread=engine.createConversation(owner,{});
    engine.addFile(owner,thread.id,{name:'notes.txt',content:'PRIVATE DOCUMENT'});
    engine.enqueue(owner,thread.id,{text:'PRIVATE HISTORY',key:'history-0001'});await engine.tick();calls.length=0;
    const job=engine.enqueue(owner,thread.id,{mode:'research',text:'Public question',key:'research-0001'});
    assert.equal(engine.usage(owner).reserved,5);
    await engine.tick();
    assert.deepEqual(calls[0].input,{publicQuestion:'Public question'});
    assert.equal(calls[0].web,true);
    assert.equal(engine.detailJob(owner,job.id).status,'completed');
    assert.equal(engine.messages(owner,thread.id).at(-1).citations[0].url,'https://example.org/source');
    assert.equal(engine.usage(owner).used,6);
    assert.throws(()=>engine.enqueue(owner,thread.id,{mode:'research',text:'More research',key:'research-0002'}),{code:'QUOTA_EXCEEDED'});
  }finally{await engine.close();db.close();}
});

test('web provider request uses bounded search and only accepts structured source annotations',async()=>{
  let sent;
  const model=createModel({provider:'openai',model:'configured',researchModel:'research-configured',key:'test-key',webResearch:true,fetcher:async(url,init)=>{
    sent=JSON.parse(init.body);
    return new Response(JSON.stringify({status:'completed',output:[{type:'web_search_call'},{type:'message',content:[{type:'output_text',text:'Research result',annotations:[{type:'url_citation',url:'https://example.org/source',title:'Source',start_index:0,end_index:8},{type:'url_citation',url:'javascript:alert(1)',title:'Invalid'}]}]}],usage:{input_tokens:500,output_tokens:20}}));
  }});
  const response=await model.run({instructions:'Public question only',input:{publicQuestion:'Test'},maxOutputTokens:100,signal:new AbortController().signal,web:true});
  assert.equal(sent.model,'research-configured');assert.equal(sent.max_tool_calls,2);assert.equal(sent.tools[0].type,'web_search');assert.equal(response.citations.length,1);
  assert.equal(response.citations[0].url,'https://example.org/source');
});

test('tenant isolation and lease expiry abort in-flight work, even with the same canonical person ID',async()=>{
  let now=start,started=false;
  const db=new DatabaseSync(':memory:');
  const service=createBobService({db,publicKey:pub,tenants:['sbra','second'],clock:()=>now,interval:0,model:{configured:true,async run({signal}){
    await new Promise(resolve=>{started=true;signal.addEventListener('abort',resolve,{once:true});});return result('Should not be delivered');
  }}});
  try{
    for(const tenant of ['sbra','second']){
      const owner=ownerKey({tenant,sub:'identical'});
      service.engine.syncEntitlement(owner,{tenant,person:'identical',body:{...ent(now,10),validUntil:now+1000}});
    }
    const first=ownerKey({tenant:'sbra',sub:'identical'}),second=ownerKey({tenant:'second',sub:'identical'});
    const thread=service.engine.createConversation(first,{});
    assert.throws(()=>service.engine.messages(second,thread.id),{code:'NOT_FOUND'});
    const job=service.engine.enqueue(first,thread.id,{text:'Work',key:'expiry-0001'});
    const task=service.engine.tick();while(!started)await new Promise(r=>setTimeout(r,2));
    now+=1001;await service.engine.tick();await task;
    assert.equal(service.engine.detailJob(first,job.id).status,'canceled');
    assert.equal(service.engine.usage(first).used,1);
    assert.equal(service.engine.usage(second).used,0);
  }finally{await service.close();db.close();}
});

