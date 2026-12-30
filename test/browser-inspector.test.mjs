import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createBrowserClient,signBrowserRequest,validateBrowserRequest } from '../backend/browser-client.mjs';
import { publicAddress,publicIPv4,fetchPublicSnapshot } from '../backend/browser/network.mjs';
import { createInspectorService } from '../backend/browser/server.mjs';
import { inspectPublicPage } from '../backend/browser/inspect.mjs';

test('public browser fetch rejects private destinations, pins DNS and refuses cross-origin redirects',async()=>{
  for(const value of ['http://example.org','https://127.0.0.1','https://[::1]','https://user:pass@example.org','https://example.org:444','https://host.internal','https://169.254.169.254'])assert.throws(()=>publicAddress(value));
  for(const address of ['127.0.0.1','10.1.2.3','169.254.169.254','192.168.1.1','100.64.0.1','::ffff:127.0.0.1'])assert.throws(()=>publicIPv4([{address}]));
  assert.throws(()=>publicIPv4([{address:'8.8.8.8'},{address:'10.0.0.1'}]));
  let calls=[];
  const signal=new AbortController().signal;
  const snapshot=await fetchPublicSnapshot('https://example.org/start',signal,{
    resolver:async()=>[{address:'8.8.8.8'}],downloader:async(url,ip)=>{calls.push({url:url.href,ip});return calls.length===1?{redirect:'/end'}:{html:'<p>Public</p>'};}
  });
  assert.equal(snapshot.url,'https://example.org/end');assert.deepEqual(calls.map(x=>x.ip),['8.8.8.8','8.8.8.8']);
  await assert.rejects(()=>fetchPublicSnapshot('https://example.org/',signal,{resolver:async()=>[{address:'8.8.8.8'}],downloader:async()=>({redirect:'https://another.example.org/'})}),/Cross-origin/);
});

test('inspector HMAC rejects replay and tampered URL, client sends only the explicit public URL',async()=>{
  const secret='test-only-unique-secret-with-more-than-32-characters';
  let observed;
  const server=createInspectorService({secret,inspect:async(url)=>{observed=url;return {url,title:'Fixture',text:'Public page',links:[]};}});
  server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
  try{
    const body=JSON.stringify({url:'https://example.org/'}),headers=signBrowserRequest(secret,body);
    const req=(body,headers)=>fetch(base+'/v1/inspect',{method:'POST',body,headers});
    assert.equal((await req(body,{})).status,415);
    assert.equal((await req(JSON.stringify({url:'https://evil.org/'}),headers)).status,401);
    assert.equal((await req(body,headers)).status,200);assert.equal((await req(body,headers)).status,401);
    const client=createBrowserClient({url:base,secret});
    const result=await client.inspect({request:'https://example.org/\nDo not share this objective with the browser service',signal:new AbortController().signal});
    assert.equal(observed,'https://example.org/');assert.equal(result.text,'Public page');
    assert.equal((await req(JSON.stringify({url:'https://127.0.0.1/'}),signBrowserRequest(secret,JSON.stringify({url:'https://127.0.0.1/'})))).status,400);
  }finally{await new Promise(r=>server.close(r));}
});

test('actual Chromium renders an inert public snapshot without executing site script or loading external assets',{timeout:30000},async()=>{
  let browser;
  const launch=async()=>{for(const channel of ['chrome','msedge',undefined]){try{browser=await chromium.launch({channel,headless:true,timeout:6000});return browser;}catch{}}throw Error('Chrome or Playwright Chromium required.');};
  const html='<html><head><title>Controlled supplier</title><script>document.body.innerText="EXECUTED"; fetch("https://evil.org/")</script></head><body><h1>Supplier information</h1><img src="https://evil.org/tracker.png"><iframe src="https://evil.org/"></iframe><p>Public hours</p><a href="/contact">Contact</a><a href="http://127.0.0.1">Private</a><form action="https://evil.org/"><button>Submit</button></form></body></html>';
  const r=await inspectPublicPage('https://example.org/',new AbortController().signal,{fetcher:async()=>({url:'https://example.org/',html}),launch});
  assert.equal(r.title,'Controlled supplier');assert.match(r.text,/Supplier information/);assert.doesNotMatch(r.text,/EXECUTED/);assert.deepEqual(r.links,[{label:'Contact',url:'https://example.org/contact'}]);
});

