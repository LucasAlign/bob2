import { chromium } from 'playwright';
import { randomUUID } from 'node:crypto';
import { fault } from '../auth.mjs';
import { publicAddress } from '../browser/network.mjs';
import { digest,strictId } from './protocol.mjs';
import { fetchComputerResource } from './computer-network.mjs';
const SELECT='a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link]';
const width=1100,height=720;
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.sort().join(',');
const bounded=(v,n)=>String(v??'').slice(0,n);
const keys=new Set(['Enter','Tab','Escape','ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Backspace','Home','End']);
export function validateBrowserStep(a){
  if(a?.kind==='click'&&exact(a,['kind','control'])&&Number.isInteger(a.control)&&a.control>=0&&a.control<40)return {kind:'click',control:a.control};
  if(a?.kind==='fill'&&exact(a,['kind','control','text'])&&Number.isInteger(a.control)&&a.control>=0&&a.control<40&&typeof a.text==='string'&&a.text.length<=1000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(a.text))return {kind:'fill',control:a.control,text:a.text};
  if(a?.kind==='scroll'&&exact(a,['kind','amount'])&&Number.isInteger(a.amount)&&Math.abs(a.amount)<=1000&&a.amount!==0)return {kind:'scroll',amount:a.amount};
  if(a?.kind==='key'&&exact(a,['kind','key'])&&keys.has(a.key))return {kind:'key',key:a.key};
  if(a?.kind==='navigate'&&exact(a,['kind','url'])){try{return {kind:'navigate',url:publicAddress(a.url).href};}catch{}}
  throw fault(400,'INVALID_BROWSER_STEP','Use a bounded click, fill, scroll, key, or same-origin navigation.');
}
export function createComputerBroker({clock=Date.now,fetchResource=fetchComputerResource,launch=()=>chromium.launch({headless:true,chromiumSandbox:true,timeout:10000,args:['--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']}),maxSessions=4,ttlMs=600000}={}){
  if(!Number.isInteger(maxSessions)||maxSessions<1||maxSessions>4)throw Error('Invalid interactive session limit.');
  const sessions=new Map(),opens=new Map();
  async function close(s){sessions.delete(s.id);s.closed=true;await s.browser?.close().catch(()=>{});}
  const sweep=async()=>{for(const s of sessions.values())if(s.expires<=clock())await close(s);for(const [key,end] of opens)if(end<=clock())opens.delete(key);};
  const timer=setInterval(()=>sweep().catch(()=>{}),15000);timer.unref();
  const requireSession=(owner,id)=>{const s=sessions.get(strictId(id));if(!s||s.owner!==owner||s.closed||s.expires<=clock()||!s.page)throw fault(404,'SESSION_CLOSED','Computer session ended or is unavailable.');return s;};
  async function controls(page){
    return page.locator(SELECT).evaluateAll(items=>items.slice(0,40).map((el,index)=>{
      const r=el.getBoundingClientRect(),tag=el.tagName.toLowerCase(),type=el.getAttribute('type')??'';
      const label=(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.innerText||el.getAttribute('title')||el.getAttribute('name')||tag).trim().slice(0,160);
      const blocked=/(password|secret|credit card|api key|token|pin|social security)/i.test([label,el.getAttribute('autocomplete'),el.getAttribute('name')].join(' '));
      const fillable=!blocked&&(tag==='textarea'||tag==='input'&&['','text','search'].includes(type.toLowerCase()))&&!el.disabled&&!el.readOnly;
      return {index,tag,type,label,href:(el.getAttribute('href')??'').slice(0,500),visible:r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden',disabled:!!el.disabled,fillable};
    }));
  }
  async function view(s){
    const page=s.page;
    const [items,title,text,image]=await Promise.all([controls(page),page.title(),page.locator('body').innerText({timeout:4000}).catch(()=>''),page.screenshot({type:'jpeg',quality:50,timeout:5000,animations:'disabled'})]);
    s.revision=randomUUID();s.controls=items;s.url=page.url();
    const result={id:s.id,revision:s.revision,url:bounded(s.url,2048),title:bounded(title,200),text:bounded(text,1800),controls:items.filter(c=>c.visible&&!c.disabled).map(c=>({index:c.index,label:c.label,tag:c.tag,fillable:c.fillable})),screenshot:image.toString('base64'),width,height,expiresAt:s.expires,stepsRemaining:20-s.steps};
    if(result.screenshot.length>1_000_000)throw fault(502,'SCREEN_TOO_LARGE','Computer screenshot exceeded its size limit.');
    s.lastView=result;return result;
  }
  async function open(owner,data){
    if(!exact(data,['id','url']))throw fault(400,'INVALID_BROWSER_STEP','Provide a public HTTPS address.');
    const id=strictId(data.id),target=publicAddress(data.url);await sweep();
    const prior=sessions.get(id);if(prior){if(prior.owner!==owner||prior.origin!==target.origin||prior.start!==target.href)throw fault(409,'SESSION_CONFLICT','Session ID was already used.');if(prior.busy)throw fault(409,'SESSION_BUSY','Computer is starting.');return prior.lastView;}
    if(opens.has(id))throw fault(409,'SESSION_CLOSED','Start a new session; this session ID was already used.');
    if(sessions.size>=maxSessions||[...sessions.values()].some(s=>s.owner===owner))throw fault(429,'SESSION_LIMIT','Close your existing session or wait for capacity.');
    const s={id,owner,origin:target.origin,start:target.href,expires:clock()+ttlMs,steps:0,requests:0,bytes:0,busy:true,closed:false};
    sessions.set(id,s);opens.set(id,clock()+ttlMs*2);
    try{
      s.browser=await launch();
      s.context=await s.browser.newContext({viewport:{width,height},javaScriptEnabled:true,serviceWorkers:'block',acceptDownloads:false,permissions:[]});
      if(s.context.routeWebSocket)await s.context.routeWebSocket('**/*',ws=>ws.close());
      await s.context.route('**/*',async route=>{
        try{
          const req=route.request(),url=publicAddress(req.url());
          if(s.closed||s.expires<=clock()||req.method()!=='GET'||url.origin!==s.origin||++s.requests>100||s.bytes>=12000000)return await route.abort();
          const result=await fetchResource(url.href,s.origin,AbortSignal.timeout(8000));
          // Chromium may bypass interception on a redirect. Do not release a
          // 3xx response to the renderer; require an explicit destination.
          if(result.status>=300&&result.status<400)return await route.abort();
          s.bytes+=result.body.length;if(s.bytes>12000000)return await route.abort();
          await route.fulfill(result);
        }catch{await route.abort().catch(()=>{});}
      });
      s.page=await s.context.newPage();s.page.setDefaultTimeout(5000);
      s.context.on('page',p=>{if(p!==s.page)p.close().catch(()=>{});});
      s.page.on('dialog',dialog=>dialog.dismiss().catch(()=>{}));s.page.on('download',d=>d.cancel().catch(()=>{}));
      await s.page.goto(target.href,{waitUntil:'domcontentloaded',timeout:12000});
      const v=await view(s);s.busy=false;return v;
    }catch(e){await close(s);throw fault(502,'COMPUTER_OPEN_FAILED','The public interactive page could not be opened.');}
  }
  async function step(owner,data){
    if(!exact(data,['id','revision','action','confirmed'])||data.confirmed!==true)throw fault(400,'APPROVAL_REQUIRED','Review and confirm the exact browser step.');
    const s=requireSession(owner,data.id),a=validateBrowserStep(data.action);
    if(s.busy||data.revision!==s.revision)throw fault(409,'STALE_SCREEN','Refresh the current screen and review the next action.');
    if(s.steps>=20)throw fault(429,'STEP_LIMIT','This session has reached its step limit.');
    if(a.kind==='navigate'&&publicAddress(a.url).origin!==s.origin)throw fault(400,'ORIGIN_REJECTED','Open a new session for another website.');
    s.busy=true;s.revision=null;
    try{
      if(a.kind==='click'||a.kind==='fill'){
        const old=s.controls[a.control],fresh=(await controls(s.page))[a.control];
        if(!old||!fresh||!fresh.visible||fresh.disabled||digest(old)!==digest(fresh)||(a.kind==='fill'&&!fresh.fillable))throw fault(409,'STALE_CONTROL','The control changed, is unavailable, or is not an allowed text field.');
      }
    }catch(e){s.busy=false;throw e;}
    s.steps++;
    try{
      if(a.kind==='click')await s.page.locator(SELECT).nth(a.control).click({timeout:5000});
      else if(a.kind==='fill')await s.page.locator(SELECT).nth(a.control).fill(a.text,{timeout:5000});
      else if(a.kind==='scroll')await s.page.mouse.wheel(0,a.amount);
      else if(a.kind==='key')await s.page.keyboard.press(a.key);
      else await s.page.goto(a.url,{waitUntil:'domcontentloaded',timeout:12000});
      return await view(s);
    }catch{await close(s);throw fault(502,'COMPUTER_STEP_UNKNOWN','The browser step could not be verified. Session closed; do not retry automatically.');}
    finally{s.busy=false;}
  }
  async function handle(owner,op,data){
    await sweep();
    if(op==='computer.open')return open(owner,data);
    if(op==='computer.resume'){const s=requireSession(owner,data?.id);if(s.busy)throw fault(409,'SESSION_BUSY','Wait for the current step.');return s.lastView;}
    if(op==='computer.step')return step(owner,data);
    if(op==='computer.observe'){const s=requireSession(owner,data?.id);if(s.busy)throw fault(409,'SESSION_BUSY','Wait for the current step.');s.busy=true;try{return await view(s);}finally{s.busy=false;}}
    if(op==='computer.close'){const s=sessions.get(strictId(data?.id));if(s&&s.owner===owner)await close(s);return {closed:true};}
    throw fault(404,'UNKNOWN_TOOL','Unknown computer operation.');
  }
  return {handle,close:async()=>{clearInterval(timer);await Promise.all([...sessions.values()].map(close));}};
}
