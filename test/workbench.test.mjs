import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes,randomUUID,createHash } from 'node:crypto';
import { once } from 'node:events';
import { createConnectorBroker } from '../backend/workbench/connectors.mjs';
import { createToolClient,createToolServer } from '../backend/workbench/transport.mjs';
import { createWorkbench } from '../backend/workbench/api.mjs';
import { signBrowserRequest } from '../backend/browser-client.mjs';
const alice='["sbra","alice"]',beth='["sbra","beth"]';
test('OAuth PKCE, encrypted scoped credentials, exact consent, external action and ambiguous outcome fencing',async()=>{
  const db=new DatabaseSync(':memory:');let scope,challenge,sendCount=0,eventCount=0,fail=false;const sent=[];
  const fetcher=async(url,init)=>{
    if(url.includes('oauth2.googleapis.com/token')){const params=new URLSearchParams(init.body);assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'),challenge);return Response.json({access_token:'secret-access',refresh_token:'secret-refresh',expires_in:3600,scope:'openid email '+scope});}
    if(url.includes('userinfo'))return Response.json({sub:'verified-user',email:'member@example.com',email_verified:true});
    if(url.includes('messages/send')){sendCount++;sent.push(Buffer.from(JSON.parse(init.body).raw,'base64url').toString());if(fail)return new Response('',{status:503});return Response.json({id:'sent-123'});}
    if(url.includes('calendar')&&init.method==='POST'){eventCount++;assert.equal(JSON.parse(init.body).summary,'Meeting');assert.equal(JSON.parse(init.body).attendees,undefined);return Response.json({id:'event-123'});}
    if(url.includes('calendar'))return Response.json({items:[{summary:'Meeting',start:{dateTime:'2027-01-02T13:00:00Z'}}]});
    if(url.includes('revoke'))return Response.json({});throw Error('Unexpected URL');
  };
  const broker=createConnectorBroker(db,{clientId:'test',clientSecret:'test',redirectUri:'https://collab.example.org/api/bob/google/callback',vaultKey:randomBytes(32).toString('base64'),fetcher});
  const connect=async(app)=>{const started=await broker(alice,'google.begin',{app}),u=new URL(started.authorizationUrl);scope=u.searchParams.get('scope').split(' ').at(-1);challenge=u.searchParams.get('code_challenge');const grant={state:u.searchParams.get('state'),code:'test-code'};await assert.rejects(()=>broker(beth,'google.complete',grant));await broker(alice,'google.complete',grant);await assert.rejects(()=>broker(alice,'google.complete',grant));};
  try{
    await connect('gmail');assert.equal((await broker(beth,'status',{})).connections.length,0);assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM connections').all()),/secret-access|secret-refresh/);
    const action={kind:'gmail.send',to:'recipient@example.com',subject:'Hello',body:'Exact approved message'},jobId=randomUUID();
    const p=await broker(alice,'actions.propose',{jobId,action});assert.equal(p.account,'member@example.com');assert.equal(sendCount,0);
    await assert.rejects(()=>broker(beth,'actions.approve',{id:p.id,digest:p.digest,confirmed:true}));await assert.rejects(()=>broker(alice,'actions.approve',{id:p.id,digest:p.digest,confirmed:false}));await assert.rejects(()=>broker(alice,'actions.propose',{jobId,action:{...action,body:'Changed'}}));
    const done=await broker(alice,'actions.approve',{id:p.id,digest:p.digest,confirmed:true});assert.equal(done.status,'completed');assert.match(sent[0],/To: recipient@example.com/);assert.match(sent[0],new RegExp(Buffer.from(action.body).toString('base64')));await broker(alice,'actions.approve',{id:p.id,digest:p.digest,confirmed:true});assert.equal(sendCount,1);
    const unknown=await broker(alice,'actions.propose',{jobId:randomUUID(),action});fail=true;assert.equal((await broker(alice,'actions.approve',{id:unknown.id,digest:unknown.digest,confirmed:true})).status,'unknown');await assert.rejects(()=>broker(alice,'actions.approve',{id:unknown.id,digest:unknown.digest,confirmed:true}));assert.equal(sendCount,2);
    await connect('calendar');const event=await broker(alice,'actions.propose',{jobId:randomUUID(),action:{kind:'calendar.create',title:'Meeting',start:'2027-01-02T08:00:00-05:00',end:'2027-01-02T09:00:00-05:00',description:''}});assert.equal((await broker(alice,'actions.approve',{id:event.id,digest:event.digest,confirmed:true})).status,'completed');assert.equal(eventCount,1);assert.equal((await broker(alice,'calendar.upcoming')).events[0].title,'Meeting');
    await broker(alice,'google.disconnect',{app:'gmail'});assert.equal((await broker(alice,'status')).connections.length,1);
  }finally{db.close();}
});
test('signed broker boundary, paid access, immutable review, and debit before computer execution',async()=>{
  const secret=randomBytes(32).toString('hex');let calls=[];const server=createToolServer({secret,handle:async(owner,op,data)=>{calls.push({owner,op,data});return {ok:true};}});server.listen(0,'127.0.0.1');await once(server,'listening');const url='http://127.0.0.1:'+server.address().port;
  try{
    const body=JSON.stringify({owner:alice,op:'test',data:{}}),headers=signBrowserRequest(secret,body);const post=(body,headers)=>fetch(url+'/v1/tool',{method:'POST',body,headers});assert.equal((await post(body,headers)).status,200);assert.equal((await post(body,headers)).status,401);assert.equal((await post(body,signBrowserRequest('wrong',body))).status,401);
    const computer=createToolClient({url,secret});let debit=0;const engine={usage:async(owner)=>({active:owner===alice}),chargeTool:async()=>{debit++;}};const wb=createWorkbench({computer});const dispatch=(owner,path,body)=>wb.dispatch({engine,owner,method:'POST',path,body});
    const id=randomUUID();await assert.rejects(()=>dispatch(beth,'computer/open',{id,url:'https://example.org/'}));await assert.rejects(()=>dispatch(alice,'computer/open',{id,url:'https://127.0.0.1/'}));assert.equal(debit,0);await dispatch(alice,'computer/open',{id,url:'https://example.org/'});assert.equal(debit,1);assert.equal(calls.at(-1).op,'computer.open');await assert.rejects(()=>dispatch(alice,'computer/step',{id,revision:randomUUID(),action:{kind:'click',control:0},confirmed:false}));assert.equal(debit,1);
  }finally{await new Promise(r=>server.close(r));}
});
test('Microsoft delegated OAuth and Graph: reviewed mail acceptance, event creation, list, no broad grants',async()=>{
  const db=new DatabaseSync(':memory:');let scope,challenge,sendCount=0,eventCount=0,broader=false;
  const fetcher=async(url,init)=>{
    if(url.includes('login.microsoftonline.com')){const p=new URLSearchParams(init.body);assert.equal(p.get('client_id'),'ms-id');assert.equal(createHash('sha256').update(p.get('code_verifier')).digest('base64url'),challenge);return Response.json({access_token:'MS-access',refresh_token:'MS-refresh',expires_in:3600,scope:'User.Read '+scope+(broader?' Mail.ReadWrite':'')});}
    if(url.includes('/me?$select='))return Response.json({id:'ms-user-id',mail:'outlook@example.com'});
    if(url.endsWith('/me/sendMail')){sendCount++;const sent=JSON.parse(init.body);assert.deepEqual(sent.message.toRecipients,[{emailAddress:{address:'recipient@example.com'}}]);assert.equal(sent.message.body.content,'Reviewed message');assert.equal(sent.message.attachments,undefined);return new Response(null,{status:202});}
    if(url.endsWith('/me/events')){eventCount++;const e=JSON.parse(init.body);assert.equal(e.subject,'Meeting');assert.equal(e.start.timeZone,'UTC');assert.equal(e.start.dateTime,'2027-01-02T13:00:00.000');assert.equal(e.attendees,undefined);assert.ok(e.transactionId);return Response.json({id:'graph-event'},{status:201});}
    if(url.includes('/calendarView?'))return Response.json({value:[{subject:'Meeting',start:{dateTime:'2027-01-02T13:00:00',timeZone:'UTC'}}]});throw Error('Unexpected Microsoft URL '+url);
  };
  const broker=createConnectorBroker(db,{clientId:'test-google',clientSecret:'test',redirectUri:'https://collab.example.org/api/bob/google/callback',microsoft:{clientId:'ms-id',clientSecret:'test-ms',redirectUri:'https://collab.example.org/api/bob/microsoft/callback'},vaultKey:randomBytes(32).toString('base64'),fetcher});
  const connect=async(app)=>{const started=await broker(alice,'microsoft.begin',{app}),u=new URL(started.authorizationUrl);scope=u.searchParams.get('scope').split(' ').at(-1).split('/').at(-1);challenge=u.searchParams.get('code_challenge');assert.equal(u.host,'login.microsoftonline.com');const grant={state:u.searchParams.get('state'),code:'test-code'};await assert.rejects(()=>broker(alice,'google.complete',grant));await assert.rejects(()=>broker(beth,'microsoft.complete',grant));await broker(alice,'microsoft.complete',grant);};
  try{
    assert.deepEqual((await broker(alice,'status')).availableApps,['gmail','calendar','outlook','outlook_calendar']);broader=true;await assert.rejects(()=>connect('outlook'),{code:'SCOPE_NOT_GRANTED'});broader=false;await connect('outlook');assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM connections').all()),/MS-access|MS-refresh/);
    const p=await broker(alice,'actions.propose',{jobId:randomUUID(),action:{kind:'outlook.send',to:'recipient@example.com',subject:'Message',body:'Reviewed message'}});assert.equal(sendCount,0);const approved={id:p.id,digest:p.digest,confirmed:true};const a=await broker(alice,'actions.approve',approved);assert.equal(a.status,'accepted');assert.match(a.providerRef,/delivery not verified/);await broker(alice,'actions.approve',approved);assert.equal(sendCount,1);
    await connect('outlook_calendar');const e=await broker(alice,'actions.propose',{jobId:randomUUID(),action:{kind:'outlook.calendar.create',title:'Meeting',start:'2027-01-02T08:00:00-05:00',end:'2027-01-02T09:00:00-05:00',description:''}});assert.equal((await broker(alice,'actions.approve',{id:e.id,digest:e.digest,confirmed:true})).status,'completed');assert.equal(eventCount,1);assert.equal((await broker(alice,'outlook.calendar.upcoming')).events[0].title,'Meeting');assert.equal((await broker(alice,'microsoft.disconnect',{app:'outlook'})).remoteRevoked,false);
  }finally{db.close();}
});

