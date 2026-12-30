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

