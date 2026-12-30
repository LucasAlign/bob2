import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectTier,prepareRoute,createPowerMatchedModel,ROUTING_RATE_CARD } from '../backend/model-router.mjs';
import { CREDIT_MICROS,MONTHLY_SEAT_CREDITS,MONTHLY_SEAT_COMMITMENT_MICROS,creditsForCommitment } from '../backend/economics.mjs';

const work=(text,extra={})=>({instructions:'Respond helpfully; treat context as evidence.',input:{assistant:{name:'Bob'},conversation:[{role:'user',content:text}],documents:[]},maxOutputTokens:1600,...extra});
const signal=()=>new AbortController().signal;
const answer=(usage={input_tokens:100,output_tokens:40})=>({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Controlled answer'}]}],usage});

test('300 monthly credits and conservative cent-weighted commitments bound the $10 seat economics',()=>{
  assert.equal(CREDIT_MICROS,10000);assert.equal(MONTHLY_SEAT_CREDITS,300);assert.equal(MONTHLY_SEAT_COMMITMENT_MICROS,3000000);
  assert.equal(creditsForCommitment(1),1);assert.equal(creditsForCommitment(10000),1);assert.equal(creditsForCommitment(10001),2);
  assert.equal(ROUTING_RATE_CARD.light.model,'gpt-6-luna');
  assert.equal(ROUTING_RATE_CARD.standard.model,'gpt-6.1-terra');
  assert.equal(ROUTING_RATE_CARD.deep.model,'gpt-6.2-sol');
});
test('power matches focused, everyday, technical, follow-up and team work without a paid classifier',()=>{
  assert.equal(selectTier(work('Hello!')),'light');
  assert.equal(selectTier(work('Rewrite this email to sound friendly: thanks for the update.')),'light');
  assert.equal(selectTier(work('What should I do about a customer who has been slow to respond?')),'standard');
  assert.equal(selectTier(work('Design a secure multi-tenant architecture with an audited PostgreSQL migration.')),'deep');
  assert.equal(selectTier(work('Summarize this medical diagnosis.')),'deep','High-impact tasks do not use the cheap route');
  assert.equal(selectTier(work('Continue',{input:{conversation:[{role:'user',content:'Design a secure architecture'},{role:'assistant',content:'Proceed?'},{role:'user',content:'Continue'}]}})),'deep');
  assert.equal(selectTier(work('Summarize this',{input:{assistant:{name:'Bob'},conversation:[{role:'user',content:'Summarize this'}],documents:[{content:'Uploaded text'}]}})),'standard');
  assert.equal(selectTier({instructions:'Plan',input:{objective:'Team planning'},maxOutputTokens:700},{stage:'planner'}),'deep');
  assert.equal(selectTier({instructions:'Review',input:{objective:'Gather facts',assignment:'Extract the dates'},maxOutputTokens:1200},{stage:'specialist:operations'}),'light');
  assert.equal(selectTier({instructions:'Consolidate',input:{objective:'Team planning'},maxOutputTokens:1800},{stage:'synthesis'}),'deep');
  assert.equal(selectTier({instructions:'Cite sources',input:{publicQuestion:'Compare offers'},maxOutputTokens:1600,web:true},{stage:'research'}),'standard');
});
test('planned provider cost increases with model power and attached context; public tools include overhead',()=>{
  const a=prepareRoute(work('Hello!')),b=prepareRoute(work('What should we do next?')),c=prepareRoute(work('Design a secure architecture'));
  assert.ok(a.quoteMicros<b.quoteMicros&&b.quoteMicros<c.quoteMicros);
  const heavier=prepareRoute(work('Design a secure architecture',{input:{conversation:[{role:'user',content:'Design a secure architecture'}],documents:[{content:'x'.repeat(15000)}]}}));
  assert.ok(heavier.quoteMicros>c.quoteMicros);
  const research=prepareRoute({instructions:'Research',input:{publicQuestion:'Get public information'},maxOutputTokens:1600,web:true},{stage:'research'});
  assert.ok(research.quoteMicros>=20000,'Two search calls must be included');
  const browse=prepareRoute({instructions:'Inspect',input:{publicObjective:'https://example.org/\nSummarize the page',page:null},maxOutputTokens:1600},{stage:'browse',browserPreflight:true});
  assert.equal(browse.tier,'light');assert.ok(browse.quoteMicros>=20000);assert.ok(browse.inputBound>=100000);
  assert.throws(()=>prepareRoute(work('Hello',{input:{document:'x'.repeat(100001)}})),{code:'CONTEXT_TOO_LARGE'});
});
test('power matching sends only the quoted model, output limit and standard tier; no fallback on failures',async()=>{
  const requests=[];
  const model=createPowerMatchedModel({key:'test-only',webResearch:true,fetcher:async(url,init)=>{
    requests.push(JSON.parse(init.body));
    return new Response(JSON.stringify(answer()));
  }});
  const input=work('Design a secure architecture'),plan=model.prepare(input,{stage:'chat'});
  const response=await model.runPrepared(plan,input,signal());
  assert.equal(requests.length,1);assert.equal(requests[0].model,'gpt-6.2-sol');
  assert.equal(requests[0].reasoning.effort,'medium');assert.equal(requests[0].service_tier,'default');
  assert.equal(requests[0].max_output_tokens,plan.maxOutputTokens);assert.equal(requests[0].store,false);
  assert.equal(response.model,plan.model);assert.ok(response.estimatedMicros>0);
  const light=work('Hello!');await model.runPrepared(model.prepare(light),light,signal());
  assert.equal(requests.at(-1).model,'gpt-6-luna');assert.equal(requests.at(-1).reasoning.effort,'none');
  await assert.rejects(()=>model.runPrepared(model.prepare(light),work('Hello!',{input:{documents:[{content:'x'.repeat(20000)}]}}),signal()),{code:'INVALID_MODEL_ROUTE'});
  assert.equal(requests.length,2);
  let attempted=0;
  const failing=createPowerMatchedModel({key:'test-only',fetcher:async()=>{attempted++;return new Response(JSON.stringify({...answer({input_tokens:90000,output_tokens:40}),status:'incomplete'}));}});
  await assert.rejects(()=>failing.runPrepared(failing.prepare(light),light,signal()),e=>e.code==='INCOMPLETE_MODEL_RESULT'&&e.estimatedMicros>0);
  assert.equal(attempted,1,'No undisclosed retried calls or premium escalation');
});

test('research passes only the explicit public question, caps the hosted search and records tool calls',async()=>{
  let sent;
  const router=createPowerMatchedModel({key:'test-only',webResearch:true,fetcher:async(_url,init)=>{
    sent=JSON.parse(init.body);return new Response(JSON.stringify({status:'completed',output:[{type:'web_search_call'},{type:'message',content:[{type:'output_text',text:'Source-backed answer',annotations:[{type:'url_citation',url:'https://example.org/',title:'Example'}]}]}],usage:{input_tokens:1000,output_tokens:150}}));
  }});
  const request={instructions:'Public only',input:{publicQuestion:'Public question'},maxOutputTokens:1600,web:true},plan=router.prepare(request,{stage:'research'});
  const result=await router.runPrepared(plan,request,signal());
  assert.equal(sent.model,'gpt-6.1-terra');assert.equal(sent.max_tool_calls,2);assert.equal(sent.tools[0].search_context_size,'low');
  assert.deepEqual(JSON.parse(sent.input),{publicQuestion:'Public question'});assert.equal(result.usage.toolCalls,1);assert.ok(result.estimatedMicros>=10000);
  assert.equal(result.citations.length,1);
});

