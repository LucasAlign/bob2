import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { chromium } from 'playwright';
import { createAuthenticatedBroker } from '../backend/workbench/authenticated.mjs';
import { parseSitePolicy,siteUrl,allowedRead } from '../backend/workbench/authenticated-policy.mjs';
import { fetchAuthenticatedResource } from '../backend/workbench/authenticated-network.mjs';
import { createWorkbench } from '../backend/workbench/api.mjs';
import { digest,validateAuthenticatedPlan } from '../backend/workbench/protocol.mjs';
const owner='["sbra","alice"]',other='["sbra","bob"]';
const profile={id:'fixture',label:'Controlled members site',origin:'https://example.org',startPath:'/login',loginPosts:['/session'],readPaths:['/dashboard','/reports'],assetPrefixes:['/assets/']};
test('site policy rejects private hosts, unknown paths, query secrets, loose origins and asset navigations',()=>{
  assert.throws(()=>parseSitePolicy([{...profile,origin:'https://127.0.0.1'}]));assert.throws(()=>parseSitePolicy([{...profile,origin:'https://example.org/'}]));assert.throws(()=>parseSitePolicy([{...profile,assetPrefixes:['/']} ]));
  const s=parseSitePolicy([profile])[0];assert.throws(()=>siteUrl(s,'https://example.org/dashboard?token=secret'));assert.throws(()=>siteUrl(s,'https://evil.example.org/dashboard'));assert.equal(allowedRead(s,siteUrl(s,'https://example.org/assets/a.js'),'script','assist'),true);assert.equal(allowedRead(s,siteUrl(s,'https://example.org/assets/a.js'),'document','assist'),false);assert.equal(allowedRead(s,siteUrl(s,'https://example.org/session'),'fetch','member'),false);assert.equal(allowedRead(s,siteUrl(s,'https://example.org/login'),'document','assist'),false);
  assert.throws(()=>validateAuthenticatedPlan('{"kind":"fill","control":0,"text":"private"}'));assert.deepEqual(validateAuthenticatedPlan('{"kind":"click","control":2}'),{kind:'click',control:2});
});
test('authenticated HTTPS resource transport pins public DNS, rejects unsafe cookies and cross-origin redirects',async()=>{
  const site=parseSitePolicy([profile])[0],signal=new AbortController().signal;let requests=0,headers,body,pinned,responseHeaders={'content-type':'text/html','set-cookie':['fixture=a; Secure; HttpOnly; Path=/']},status=200;
  const requester=(url,opts,cb)=>{requests++;headers=opts.headers;opts.lookup(url.hostname,{},(_err,ip)=>{pinned=ip;});const req=new EventEmitter();req.end=value=>{body=value;const res=Readable.from([Buffer.from('fixture page')]);res.headers=responseHeaders;res.statusCode=status;cb(res);};return req;};
  const base={site,url:site.origin+'/session',method:'POST',cookie:'fixture=old',body:Buffer.from('password=synthetic'),contentType:'application/x-www-form-urlencoded',signal};
  await assert.rejects(()=>fetchAuthenticatedResource(base,{resolver:async()=>[{address:'127.0.0.1'}],requester}));assert.equal(requests,0);
  const res=await fetchAuthenticatedResource(base,{resolver:async()=>[{address:'8.8.8.8'}],requester});assert.equal(pinned,'8.8.8.8');assert.equal(headers.Cookie,'fixture=old');assert.equal(body.toString(),'password=synthetic');assert.equal(res.headers['set-cookie'],'fixture=a; Secure; HttpOnly; Path=/');
  responseHeaders={'content-type':'text/html','set-cookie':['fixture=a; Path=/']};await assert.rejects(()=>fetchAuthenticatedResource(base,{resolver:async()=>[{address:'8.8.8.8'}],requester}));
  responseHeaders={location:'https://evil.example.org/dashboard'};status=303;await assert.rejects(()=>fetchAuthenticatedResource(base,{resolver:async()=>[{address:'8.8.8.8'}],requester}));
  responseHeaders={location:'/dashboard','set-cookie':['fixture=a; Secure; Path=/']};const next=await fetchAuthenticatedResource(base,{resolver:async()=>[{address:'8.8.8.8'}],requester});assert.equal(next.status,303);assert.equal(next.headers.location,'https://example.org/dashboard');
});
test('real Chromium: member-only login, cookie isolation, explicit handoff, snapshot consent, read-only assistance', {timeout:45000},async()=>{
  const launch=async()=>{for(const channel of ['chrome','msedge',undefined])try{return await chromium.launch({headless:true,channel,timeout:6000});}catch{}throw Error('Chromium unavailable');};
  const login='<html><head><title>Login</title></head><body><form method="post" action="/session"><input name="username" aria-label="Username"><input type="password" name="password" aria-label="Password"><button type="submit">Sign in</button></form><button onclick="fetch(\'/session\',{method:\'POST\',body:\'bad\'})">Bad fetch</button></body></html>';
  const dashboard='<html><head><title>Private dashboard</title></head><body><h1>Member report: 42 items</h1><a href="/reports">Read report</a><button onclick="fetch(\'/session\',{method:\'POST\',body:\'bad\'})">Mutate</button><a href="https://evil.example.org/">External</a><script>fetch("https://evil.example.org/leak"); fetch("/session",{method:"POST",body:"bad"});</script></body></html>';
  let posts=0,authenticatedReads=0,otherReads=0;const outgoing=[];
  const broker=createAuthenticatedBroker({sites:[profile],launch,fetchResource:async req=>{
    const path=new URL(req.url).pathname;outgoing.push({path,method:req.method});
    if(path==='/login')return {status:200,contentType:'text/html',body:Buffer.from(login)};
    if(path==='/session'){posts++;assert.equal(req.method,'POST');assert.equal(new URLSearchParams(req.body.toString()).get('password'),'synthetic-password');return {status:303,headers:{location:profile.origin+'/dashboard','set-cookie':'bobfixture=member-session; Secure; HttpOnly; SameSite=Strict; Path=/\notherfixture=second; Secure; HttpOnly; Path=/'},body:Buffer.alloc(0)};}
    if(path==='/dashboard'||path==='/reports'){assert.match(req.cookie,/bobfixture=member-session/);assert.match(req.cookie,/otherfixture=second/);authenticatedReads++;return {status:200,contentType:'text/html',body:Buffer.from(path==='/dashboard'?dashboard:'<title>Report</title><h1>Detailed authorized report</h1>')};}
    otherReads++;throw Error('Unexpected request');
  }});
  const id=randomUUID(),call=(op,data,who=owner)=>broker.handle(who,op,data),change=(op,v,action)=>call(op,{id,revision:v.revision,action,confirmed:true});
  try{
    let v=await call('auth.open',{id,site:'fixture'});assert.equal(v.phase,'member');assert.equal(v.preview,null);assert.ok(v.screenshot.length>1000);assert.equal(v.canHandoff,false);await assert.rejects(()=>call('auth.observe',{id},other));await assert.rejects(()=>call('auth.handoff',{id,revision:v.revision,confirmed:true}));
    v=await change('auth.memberStep',v,{kind:'click',control:v.controls.find(c=>c.label==='Bad fetch').index});assert.equal(posts,0);
    v=await change('auth.memberStep',v,{kind:'fill',control:v.controls.find(c=>c.label==='Username').index,value:'member@example.org'});
    const pw=v.controls.find(c=>c.label==='Password');assert.equal(pw.secret,true);v=await change('auth.memberStep',v,{kind:'fill',control:pw.index,value:'synthetic-password'});assert.equal(v.preview,null);assert.doesNotMatch(JSON.stringify(v),/synthetic-password/);assert.equal(posts,0);
    const rev=v.revision;v=await change('auth.memberStep',v,{kind:'submit',control:v.controls.find(c=>c.label==='Sign in').index});assert.equal(posts,1);assert.equal(v.url,'https://example.org/dashboard');assert.equal(v.canHandoff,true);assert.ok(authenticatedReads>0);assert.equal(otherReads,0);
    await assert.rejects(()=>call('auth.memberStep',{id,revision:rev,action:{kind:'submit',control:2},confirmed:true}));assert.equal(posts,1);
    v=await call('auth.handoff',{id,revision:v.revision,confirmed:true});assert.equal(v.phase,'assist');assert.match(v.preview.snapshot.text,/42 items/);assert.deepEqual(v.preview.snapshot.controls.map(c=>c.label),['Read report']);assert.doesNotMatch(JSON.stringify(v.preview),/member-session|synthetic-password/);
    await assert.rejects(()=>call('auth.share',{id,revision:v.revision,digest:v.preview.digest,confirmed:false}));await assert.rejects(()=>call('auth.share',{id,revision:v.revision,digest:'a'.repeat(64),confirmed:true}));await assert.rejects(()=>call('auth.share',{id,revision:v.revision,digest:v.preview.digest,confirmed:true},other));
    const shared=await call('auth.share',{id,revision:v.revision,digest:v.preview.digest,confirmed:true});assert.deepEqual(shared.snapshot,v.preview.snapshot);assert.equal(shared.screenshot,undefined);
    await assert.rejects(()=>change('auth.assistStep',v,{kind:'fill',control:0,value:'anything'}));v=await change('auth.assistStep',v,{kind:'click',control:v.controls[0].index});assert.match(v.preview.snapshot.text,/Detailed authorized report/);assert.equal(posts,1);assert.equal(otherReads,0);
    v=await call('auth.takeover',{id,revision:v.revision,confirmed:true});assert.equal(v.phase,'member');assert.equal(v.preview,null);await call('auth.close',{id});await assert.rejects(()=>call('auth.observe',{id}));
    const fresh=await call('auth.open',{id:randomUUID(),site:'fixture'},other);assert.equal(fresh.url,'https://example.org/login');assert.equal(fresh.canHandoff,false);assert.equal(posts,1);
  }finally{await broker.close();}
});
test('API never persists private input fingerprint or shares screen without exact approval',async()=>{
  const s={url:'https://example.org/dashboard',title:'Dashboard',text:'Reviewed content',controls:[]};const calls=[],debits=[],jobs=[];const sessionId=randomUUID(),revision=randomUUID();
  const authenticated={configured:true,call:async(who,op,data)=>{calls.push({who,op,data});if(op==='auth.share')return {id:sessionId,revision,snapshot:s};return {ok:true};}};
  const engine={usage:async(who)=>({active:who===owner}),chargeTool:async(who,x)=>{debits.push(x);return {credits:1};},createConversation:async()=>({id:'fixture'}),enqueue:async(who,conversation,job)=>{jobs.push(job);return {id:'job'};}};
  const wb=createWorkbench({authenticated}),dispatch=(path,body,who=owner)=>wb.dispatch({engine,owner:who,method:'POST',path:'auth-browser/'+path,body});
  const action={kind:'fill',control:1,value:'private-test-secret'};await assert.rejects(()=>dispatch('member-step',{id:sessionId,revision,action,confirmed:false}));await assert.rejects(()=>dispatch('member-step',{id:sessionId,revision,action,confirmed:true},other));assert.equal(calls.length,0);
  await dispatch('member-step',{id:sessionId,revision,action,confirmed:true});assert.equal(calls.at(-1).op,'auth.memberStep');assert.equal(debits[0].fingerprint,digest({id:sessionId,revision,operation:'auth-browser/member-step'}));assert.equal(jobs.length,0);assert.doesNotMatch(JSON.stringify(debits),/private-test-secret/);
  await assert.rejects(()=>dispatch('plan',{id:sessionId,revision,digest:digest(s),goal:'Read',confirmed:false}));assert.equal(jobs.length,0);await dispatch('plan',{id:sessionId,revision,digest:digest(s),goal:'Read',confirmed:true});assert.equal(jobs.length,1);assert.deepEqual(JSON.parse(jobs[0].text).observation,s);assert.doesNotMatch(jobs[0].text,/private-test-secret/);
  const restricted=createWorkbench({authenticated,authenticatedPilotOwners:new Set([other])});assert.equal(restricted.flagsFor(owner).authenticatedComputerConfigured,false);await assert.rejects(()=>restricted.dispatch({engine,owner,method:'POST',path:'auth-browser/open',body:{id:sessionId,site:'fixture'}}),{code:'PILOT_ONLY'});await restricted.revoke(owner);assert.equal(calls.at(-1).op,'auth.revoke');
});
