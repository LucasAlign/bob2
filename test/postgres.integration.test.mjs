import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { pgBobEngine,verifyPgRole } from '../backend/postgres/engine.mjs';
import { createBobService } from '../backend/server.mjs';
import { ownerKey,mintAssertion } from '../backend/auth.mjs';
import { createPowerMatchedModel } from '../backend/model-router.mjs';

const url=process.env.BOB_TEST_POSTGRES_URL;
const owner=person=>ownerKey({tenant:'sbra',sub:person});
const result=text=>({text,provider:'test',model:'bounded',usage:{input:12,output:6}});
test('real PostgreSQL: restricted roles, two API replicas and workers, quota, lease fencing, budget and all work modes',{skip:!url,timeout:60000},async()=>{
  const target=new URL(url);assert.ok(['127.0.0.1','localhost'].includes(target.hostname));assert.equal(target.pathname,'/bob_test');
  const {pgPool}=await import('../backend/postgres/pool.mjs');
  const admin=pgPool(url,{allowLocalInsecure:true,max:1});
  let apiPool,apiPool2,workerPool,workerPool2,api,api2,w1,w2,w3,service;
  let clock=Date.now(),calls=[],releaseLate;
  const controlled={configured:true,webResearch:true,async run(input){
    calls.push(input);
    if(input.input?.conversation?.at(-1)?.content==='Hold late result')return new Promise(resolve=>{releaseLate=()=>resolve(result('STALE OUTPUT'));});
    if(input.web)return {...result('Public sources'),citations:[{url:'https://example.org/source',title:'Source',start:0,end:6}]};
    if(input.instructions?.startsWith('Prepare only an email'))return result(JSON.stringify({kind:'gmail.send',to:'recipient@example.com',subject:'Fixture',body:'Reviewed email'}));
    if(input.instructions?.startsWith('Propose exactly ONE')||input.instructions?.startsWith('Propose exactly one READ-ONLY'))return result(JSON.stringify({kind:'click',control:0}));
    if(input.json)return result(JSON.stringify({assignments:[{agent:'operations',task:'Review'},{agent:'research',task:'Analyze'}]}));
    return result(input.input?.reports?'Consolidated team work':input.input?.page?'Inspected controlled page':'Member response');
  }};
  try{
    await admin.unsafe(readFileSync(new URL('../backend/postgres/schema.sql',import.meta.url),'utf8').replace(/^\uFEFF/,''));
    await admin.unsafe("CREATE ROLE bob_test_api LOGIN PASSWORD 'test-api-only' NOSUPERUSER NOBYPASSRLS; GRANT bob_api TO bob_test_api; CREATE ROLE bob_test_worker LOGIN PASSWORD 'test-worker-only' NOSUPERUSER NOBYPASSRLS; GRANT bob_worker TO bob_test_worker");
    await admin.unsafe('UPDATE bob.policy SET enabled=true,call_micros=100,research_micros=500,daily_cap_micros=100000 WHERE id=1');
    const conn=(user,password)=>{const u=new URL(url);u.username=user;u.password=password;return pgPool(u.href,{allowLocalInsecure:true,max:6});};
    apiPool=conn('bob_test_api','test-api-only');apiPool2=conn('bob_test_api','test-api-only');workerPool=conn('bob_test_worker','test-worker-only');workerPool2=conn('bob_test_worker','test-worker-only');
    await verifyPgRole(apiPool,'api');await verifyPgRole(workerPool,'worker');
    await assert.rejects(()=>verifyPgRole(admin,'api'));await assert.rejects(()=>verifyPgRole(workerPool,'api'));
    api=pgBobEngine({api:apiPool,clock:()=>clock});api2=pgBobEngine({api:apiPool2,clock:()=>clock});
    const browser={configured:true,async inspect({request}){assert.ok(request.startsWith('https://example.org/'));return {url:'https://example.org/',title:'Controlled page',text:'Public test page'};}};
    w1=pgBobEngine({worker:workerPool,model:controlled,browser,clock:()=>clock,leaseMs:2000});
    w2=pgBobEngine({worker:workerPool2,model:controlled,browser,clock:()=>clock,leaseMs:2000});
    await Promise.all([w1.tick(),w2.tick()]);
    const ent=(limit=20,revision=1)=>({active:true,periodStart:clock-10000,periodEnd:clock+86400000,creditLimit:limit,revision,validUntil:clock+3600000});
    const initial=ent();
    for(const person of ['alice','beth','late','budget-a','budget-b'])await api.syncEntitlement(owner(person),{tenant:'sbra',person,body:person==='beth'?{...initial,creditLimit:6}:initial});
    assert.equal((await apiPool.unsafe('SELECT * FROM bob.agents')).length,0,'RLS blocks unscoped raw queries');
    await apiPool.begin(async tx=>{await tx.unsafe("SELECT set_config('bob.owner',$1,true)",[owner('alice')]);const rows=await tx.unsafe('SELECT owner FROM bob.agents');assert.equal(rows.length,7);assert.ok(rows.every(r=>r.owner===owner('alice')));});
    await assert.rejects(()=>apiPool.begin(async tx=>{await tx.unsafe("SELECT set_config('bob.owner',$1,true)",[owner('alice')]);await tx.unsafe("INSERT INTO bob.agents VALUES($1,'forged','Forged','x',true,1)",[owner('beth')]);}));
    await assert.rejects(()=>apiPool.unsafe('UPDATE bob.policy SET enabled=false'));
    await assert.rejects(()=>apiPool.unsafe('SELECT * FROM bob.budget'));
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    const pub=publicKey.export({type:'spki',format:'pem'}),priv=privateKey.export({type:'pkcs8',format:'pem'});
    service=createBobService({engine:api,publicKey:pub,interval:0,clock:()=>clock});service.server.listen(0,'127.0.0.1');await once(service.server,'listening');
    const origin='http://127.0.0.1:'+service.server.address().port;
    const request=async(person,path,method='GET',data,key)=>{
      const response=await fetch(origin+'/v1/'+path,{method,headers:{Authorization:'Bearer '+mintAssertion(priv,{sub:person,clock:()=>clock}),...(data?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:data?JSON.stringify(data):undefined});
      return {status:response.status,data:await response.json()};
    };
    assert.equal((await request('alice','me')).data.modelConfigured,true);
    const t=(await request('alice','conversations','POST',{title:'Alice'})).data;
    assert.equal((await request('beth','conversations/'+t.id+'/messages')).status,404);
    const f=(await request('alice','conversations/'+t.id+'/files','POST',{name:'private.txt',content:'PRIVATE ALICE FILE'})).data;assert.equal(f.name,'private.txt');
    await api.addMemory(owner('alice'),'operations','PRIVATE ALICE MEMORY');
    const tt=await api.createConversation(owner('beth'),{});
    const tt2=await api2.createConversation(owner('beth'),{});
    const attempts=await Promise.allSettled([api.enqueue(owner('beth'),tt.id,{text:'Team job',mode:'delegate',key:'b-team-001'}),api2.enqueue(owner('beth'),tt2.id,{text:'Other job',mode:'delegate',key:'b-team-002'})]);
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(attempts.find(x=>x.status==='rejected').reason.code,'QUOTA_EXCEEDED');
    const job=(await request('alice','conversations/'+t.id+'/messages','POST',{text:'Delegate review',mode:'delegate'},'alice-0001')).data;
    const same=await api2.enqueue(owner('alice'),t.id,{text:'Delegate review',mode:'delegate',key:'alice-0001'});assert.equal(same.id,job.id);
    async function drain(){await Promise.all([w1.tick(),w2.tick()]);await Promise.all([w1.waitForIdle(),w2.waitForIdle()]);}
    await drain();
    const completed=await api.detailJob(owner('alice'),job.id);assert.equal(completed.status,'completed');assert.equal(completed.modelCalls.length,4);assert.equal((await api.activity(owner('alice'),job.id)).find(x=>x.event==='queued').detail.mode,'delegate');assert.equal((await api.usage(owner('alice'))).used,4);
    assert.equal((await api.usage(owner('beth'))).used,4);assert.equal(calls.filter(x=>x.json).length,2);
    const research=await api.enqueue(owner('alice'),t.id,{text:'Public research',mode:'research',key:'alice-r001'});await drain();assert.equal((await api.detailJob(owner('alice'),research.id)).status,'completed');
    assert.deepEqual(calls.find(x=>x.web).input,{publicQuestion:'Public research'});
    assert.equal((await api.messages(owner('alice'),t.id)).at(-1).citations[0].url,'https://example.org/source');
    const browse=await api.enqueue(owner('alice'),t.id,{text:'https://example.org/\nSummarize',mode:'browse',key:'alice-b001'});await drain();assert.equal((await api.detailJob(owner('alice'),browse.id)).result,'Inspected controlled page');
    assert.ok(!JSON.stringify(calls.find(x=>x.input?.page)).includes('PRIVATE ALICE'));
    assert.equal((await api.usage(owner('alice'))).used,14);
    const routine=await api.createRoutine(owner('alice'),{name:'Daily',prompt:'Plan',hours:24});assert.equal(routine.enabled,true);
    const before=(await api.usage(owner('alice'))).used;await api.runRoutine(owner('alice'),routine.id,'alice-routine1');await drain();assert.equal((await api.usage(owner('alice'))).used,before+1);
    const appJob=await api.enqueue(owner('alice'),t.id,{text:'Prepare an email',mode:'app_action',key:'alice-app-001'});await drain();assert.equal(JSON.parse((await api.detailJob(owner('alice'),appJob.id)).result).kind,'gmail.send');
    const planJob=await api.enqueue(owner('alice'),t.id,{text:JSON.stringify({goal:'Click',observation:{controls:[{index:0}]}}),mode:'computer_plan',key:'alice-plan-001'});await drain();assert.deepEqual(JSON.parse((await api.detailJob(owner('alice'),planJob.id)).result),{kind:'click',control:0});
    const pilot=owner('auth-pilot');await api.syncEntitlement(pilot,{tenant:'sbra',person:'auth-pilot',body:initial});const pt=await api.createConversation(pilot,{}),observation={url:'https://example.org/dashboard',title:'Reviewed profile',text:'Approved excerpt',controls:[{index:0,label:'Read report'}]};const ap=await api.enqueue(pilot,pt.id,{text:JSON.stringify({authenticated:true,goal:'Read report',observation}),mode:'computer_plan',key:'auth-plan-001'});await drain();assert.equal((await api.detailJob(pilot,ap.id)).status,'completed');const actual=calls.find(x=>x.instructions?.startsWith('Propose exactly one READ-ONLY'));assert.deepEqual(actual.input,{objective:'Read report',observation});assert.equal((await api.usage(pilot)).used,1);
    const debit={key:'tool-test-001',fingerprint:'a'.repeat(64),op:'computer.open'};await api.chargeTool(owner('alice'),debit);await api2.chargeTool(owner('alice'),debit);assert.equal((await api.usage(owner('alice'))).used,before+5);await assert.rejects(()=>api.chargeTool(owner('alice'),{...debit,fingerprint:'b'.repeat(64)}),{code:'TOOL_CONFLICT'});await assert.rejects(()=>api.chargeTool(owner('alice'),{...debit,key:'tool-test-002'}),{code:'TOOL_QUOTA'});
    await api.deleteConversation(owner('alice'),t.id);assert.equal((await api.usage(owner('alice'))).used,before+5);
    // Worker loss: debit happened, but an expired fence prevents late result or replay.
    const lt=await api.createConversation(owner('late'),{}),lj=await api.enqueue(owner('late'),lt.id,{text:'Hold late result',key:'late-0001'});
    await w1.tick();for(let i=0;i<100&&!releaseLate;i++)await new Promise(r=>setTimeout(r,10));assert.ok(releaseLate);
    clock+=3000;await w2.tick();assert.equal((await api.detailJob(owner('late'),lj.id)).status,'failed');
    releaseLate();await w1.waitForIdle();assert.equal((await api.messages(owner('late'),lt.id)).length,1);assert.equal((await api.usage(owner('late'))).used,1);
    // The shared global budget allows only one additional call across two owners.
    const [b]=await admin.unsafe('SELECT committed_micros FROM bob.budget');await admin.unsafe('UPDATE bob.policy SET daily_cap_micros=$1 WHERE id=1',[Number(b.committed_micros)+100]);
    const a=await api.createConversation(owner('budget-a'),{}),z=await api2.createConversation(owner('budget-b'),{});
    const aj=await api.enqueue(owner('budget-a'),a.id,{text:'Budget A',key:'budget-001'}),zj=await api2.enqueue(owner('budget-b'),z.id,{text:'Budget B',key:'budget-002'});
    const previous=calls.length;await drain();
    assert.equal(calls.length-previous,1);
    assert.deepEqual([(await api.detailJob(owner('budget-a'),aj.id)).status,(await api.detailJob(owner('budget-b'),zj.id)).status].sort(),['completed','failed']);
    assert.equal((await api.usage(owner('budget-a'))).reserved+(await api.usage(owner('budget-b'))).reserved,0);
    assert.equal(Number((await admin.unsafe('SELECT active_jobs FROM bob.capacity'))[0].active_jobs),0);
    // Launch economics: actual matched adapter, controlled HTTP provider,
    // variable credits, no unbudgeted calls, separate monthly commitment
    // ledger, and conservative reconciliation of provider usage outliers.
    await admin.unsafe('UPDATE bob.policy SET call_micros=10000,research_micros=50000,daily_cap_micros=5000000 WHERE id=1');
    const sent=[];let reportOverrun=false;
    const routed=createPowerMatchedModel({key:'test-only',fetcher:async(_url,init)=>{
      sent.push(JSON.parse(init.body));return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Controlled matched response'}]}],usage:{input_tokens:reportOverrun?200000:100,output_tokens:40}}));
    }});
    w3=pgBobEngine({worker:workerPool,model:routed,clock:()=>clock,leaseMs:2000});await w3.tick();
    const match=owner('matched'),limited=owner('limited'),outlier=owner('outlier');
    await api.syncEntitlement(match,{tenant:'sbra',person:'matched',body:{...initial,creditLimit:300}});
    await api.syncEntitlement(limited,{tenant:'sbra',person:'limited',body:{...initial,creditLimit:1}});
    await api.syncEntitlement(outlier,{tenant:'sbra',person:'outlier',body:{...initial,creditLimit:5}});
    await assert.rejects(()=>api.syncEntitlement(owner('invalid'),{tenant:'sbra',person:'invalid',body:{...initial,creditLimit:301}}),{code:'INVALID_ENTITLEMENT'});
    const mt=await api.createConversation(match,{}),it=await api.createConversation(limited,{}),ot=await api.createConversation(outlier,{});
    const light=await api.enqueue(match,mt.id,{text:'Hello!',key:'matched-light'});await w3.tick();await w3.waitForIdle();
    assert.equal((await api.detailJob(match,light.id)).status,'completed');assert.equal(sent.at(-1).model,'gpt-6-luna');assert.equal((await api.usage(match)).used,1);
    const deep=await api.enqueue(match,mt.id,{text:'Design a secure architecture and audit the database migration.',key:'matched-deep'});await w3.tick();await w3.waitForIdle();
    const deepJob=await api.detailJob(match,deep.id);assert.equal(deepJob.status,'completed');assert.equal(sent.at(-1).model,'gpt-6.2-sol');assert.ok(deepJob.modelCalls[0].credits>1);
    const matchedUsage=await api.usage(match);assert.equal(matchedUsage.used,1+deepJob.modelCalls[0].credits);assert.equal(matchedUsage.reserved,0);
    const meterRow=(await admin.unsafe('SELECT committed_micros FROM bob.usage WHERE owner=$1',[match]))[0];assert.ok(Number(meterRow.committed_micros)<=matchedUsage.used*10000);
    const beforeLimited=sent.length,denied=await api.enqueue(limited,it.id,{text:'Design a secure architecture',key:'limited-deep'});await w3.tick();await w3.waitForIdle();
    assert.equal((await api.detailJob(limited,denied.id)).status,'failed');assert.equal(sent.length,beforeLimited,'Do not call provider if matched cost exceeds remaining credits');assert.equal((await api.usage(limited)).used,0);assert.equal((await api.usage(limited)).reserved,0);
    reportOverrun=true;
    const odd=await api.enqueue(outlier,ot.id,{text:'Hello!',key:'reported-outlier'});await w3.tick();await w3.waitForIdle();
    assert.equal((await api.detailJob(outlier,odd.id)).status,'completed');const limitedBySpend=await api.usage(outlier);assert.equal(limitedBySpend.used,1);assert.equal(limitedBySpend.remaining,0);assert.equal(limitedBySpend.budgetLimited,true);
    const oddCommitted=Number((await admin.unsafe('SELECT committed_micros FROM bob.usage WHERE owner=$1',[outlier]))[0].committed_micros);assert.ok(oddCommitted>50000);
    await api.deleteConversation(outlier,ot.id);assert.equal(Number((await admin.unsafe('SELECT committed_micros FROM bob.usage WHERE owner=$1',[outlier]))[0].committed_micros),oddCommitted);
    const replacement=await api.createConversation(outlier,{});await assert.rejects(()=>api.enqueue(outlier,replacement.id,{text:'Hello',key:'outlier-blocked'}),{code:'QUOTA_EXCEEDED'});
    assert.equal(Number((await admin.unsafe('SELECT active_jobs FROM bob.capacity'))[0].active_jobs),0);
  }finally{releaseLate?.();await Promise.allSettled([w1?.close(),w2?.close(),w3?.close()]);if(service)await service.close();await Promise.allSettled([apiPool?.end(),apiPool2?.end(),workerPool?.end(),workerPool2?.end(),admin.end()]);}
});
