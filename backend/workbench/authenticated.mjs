import { chromium } from 'playwright';
import { randomUUID } from 'node:crypto';
import { fault } from '../auth.mjs';
import { digest,strictId } from './protocol.mjs';
import { parseSitePolicy,siteUrl,allowedRead,validatePrivateStep,validateAssistStep } from './authenticated-policy.mjs';
import { fetchAuthenticatedResource } from './authenticated-network.mjs';
const SELECT='a[href],button,input:not([type=hidden]),textarea,select,[role=button]';
const exact=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...k].sort().join(',');
const width=1100,height=720;
const browserEnv=()=>Object.fromEntries(['PATH','HOME','TMPDIR','TEMP','TMP','LANG','SYSTEMROOT','WINDIR','USERPROFILE','LOCALAPPDATA','PLAYWRIGHT_BROWSERS_PATH'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[]));
export function launchAuthenticatedBrowser(){return chromium.launch({headless:true,chromiumSandbox:true,timeout:10000,env:browserEnv(),args:['--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=<-loopback>']});}
export function createAuthenticatedBroker({sites=[],allowedOwners=null,launch=launchAuthenticatedBrowser,fetchResource=fetchAuthenticatedResource,clock=Date.now,maxSessions=2,ttlMs=900000}={}){
  const policies=parseSitePolicy(sites),sessions=new Map();
  if(!Number.isInteger(maxSessions)||maxSessions<1||maxSessions>4||!Number.isInteger(ttlMs)||ttlMs<1000||ttlMs>900000)throw Error('Invalid authenticated browser capacity or lifetime.');
  const publicSites=()=>policies.map(({id,label,origin})=>({id,label,origin}));
  async function close(s){s.closed=true;s.permit=null;s.preview=null;s.lastView=null;sessions.delete(s.id);await s.browser?.close().catch(()=>{});}
  async function sweep(){for(const s of sessions.values())if(s.expires<=clock())await close(s);}
  const timer=setInterval(()=>sweep().catch(()=>{}),5000);timer.unref();
  function session(owner,id){const s=sessions.get(strictId(id));if(!s||s.owner!==owner||s.closed||s.expires<=clock()||!s.page)throw fault(404,'SESSION_CLOSED','Authenticated session is unavailable. Start a new sign-in.');return s;}
  function lock(s,revision){if(s.busy||revision!==s.revision)throw fault(409,'STALE_SCREEN','Refresh the screen and review the next step.');s.busy=true;s.revision=null;s.preview=null;s.lastView=null;}
  async function inspect(page){return page.locator(SELECT).evaluateAll(nodes=>nodes.slice(0,40).map((el,index)=>{
    const r=el.getBoundingClientRect(),tag=el.tagName.toLowerCase(),type=(el.getAttribute('type')??'').toLowerCase(),label=(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.innerText||el.getAttribute('name')||el.getAttribute('title')||tag).trim().slice(0,120);
    const secret=type==='password'||/(password|passcode|otp|verification code|one-time|secret|api.?key|card.?number|token|security code)/i.test([label,el.getAttribute('autocomplete'),el.getAttribute('name')].join(' '));
    const fillable=(tag==='input'&&['','text','password','email','tel','number','search'].includes(type)||tag==='textarea')&&!el.readOnly&&!el.disabled;
    const form=el.form??null,submit=!!form&&(tag==='button'&&(type===''||type==='submit')||tag==='input'&&type==='submit');
    return {index,tag,type,label,secret,fillable,visible:r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden',disabled:!!el.disabled,href:tag==='a'?el.href.slice(0,1000):'',submit,formAction:submit?(el.getAttribute('formaction')?el.formAction:form.action).slice(0,1000):'',formMethod:submit?(el.getAttribute('formmethod')||form.method).toLowerCase():'',formEncoding:submit?(el.getAttribute('formenctype')||form.enctype).toLowerCase():''};
  }));}
  const safeLink=(s,c)=>{try{return c.tag==='a'&&s.site.readPaths.includes(siteUrl(s.site,c.href).pathname);}catch{return false;}};
  const loginForm=(s,c)=>{try{return c.submit&&c.formMethod==='post'&&c.formEncoding==='application/x-www-form-urlencoded'&&s.site.loginPosts.includes(siteUrl(s.site,c.formAction).pathname);}catch{return false;}};
  async function makeView(s){
    const u=siteUrl(s.site,s.page.url());const items=await inspect(s.page),visible=items.filter(c=>c.visible&&!c.disabled);
    const sensitive=await s.page.locator('input[type=password],input[autocomplete*=one-time-code],input[autocomplete*=current-password],input[autocomplete*=new-password]').count()>0||visible.some(c=>c.secret);
    if(s.phase==='assist'&&(!s.site.readPaths.includes(u.pathname)||sensitive))s.phase='member';
    const image=await s.page.screenshot({type:'jpeg',quality:50,timeout:5000,animations:'disabled'});if(image.length>700000)throw Error('Screen too large.');
    s.revision=randomUUID();s.controls=items;s.currentUrl=u.href;
    const memberControls=visible.map(c=>({index:c.index,label:c.label,fillable:c.fillable,secret:c.secret,submit:loginForm(s,c),clickable:!c.fillable&&!c.submit}));
    const assistControls=visible.filter(c=>safeLink(s,c)).map(c=>({index:c.index,label:c.label,tag:'a',fillable:false}));
    s.preview=null;
    if(s.phase==='assist'){
      const title=(await s.page.title()).slice(0,120),text=(await s.page.locator('body').innerText({timeout:4000})).slice(0,700);
      // Refuse obvious secrets and login/verification screens. Human review of the exact text is still essential.
      if(/(?:password|passcode|api.?key|one.time code|verification code|secret token|recovery code|credit card number)\s*[:=]/i.test(text)||/\b(?:sk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})\b/.test(text)){s.phase='member';}
      else{const snapshot={url:u.origin+u.pathname,title,text,controls:assistControls.slice(0,12).map(c=>({...c,label:c.label.slice(0,60)}))};s.preview={snapshot,digest:digest(snapshot)};}
    }
    const v={id:s.id,site:s.site.id,origin:s.site.origin,phase:s.phase,revision:s.revision,url:u.origin+u.pathname,screenshot:image.toString('base64'),width,height,expiresAt:s.expires,stepsRemaining:45-s.steps,controls:s.phase==='member'?memberControls:assistControls,canHandoff:!sensitive&&s.site.readPaths.includes(u.pathname),preview:s.preview};
    s.lastView=v;return v;
  }
  async function open(owner,data){
    if(!exact(data,['id','site']))throw fault(400,'INVALID_SITE','Choose a configured site.');const id=strictId(data.id),site=policies.find(p=>p.id===data.site);if(!site)throw fault(404,'INVALID_SITE','This site is not configured for authenticated browsing.');
    if(sessions.has(id)||sessions.size>=maxSessions||[...sessions.values()].some(s=>s.owner===owner))throw fault(429,'SESSION_LIMIT','Close your existing session or wait for capacity.');
    const s={id,site,owner,phase:'member',expires:clock()+ttlMs,steps:0,requests:0,bytes:0,busy:true,closed:false,permit:null};sessions.set(id,s);
    try{
      s.browser=await launch();if(s.closed){await s.browser.close();throw Error('Session closed.');}
      s.context=await s.browser.newContext({viewport:{width,height},javaScriptEnabled:true,serviceWorkers:'block',acceptDownloads:false,permissions:[]});
      if(typeof s.context.routeWebSocket!=='function')throw Error('Websocket routing required.');await s.context.routeWebSocket('**/*',ws=>ws.close());
      await s.context.route('**/*',async route=>{
        try{
          const req=route.request(),u=siteUrl(site,req.url()),method=req.method(),resource=req.resourceType();
          if(s.closed||s.expires<=clock()||++s.requests>180||s.bytes>=18000000)return await route.abort();
          let body=null,contentType=null;
          if(method==='POST'){
            // Exactly one member-confirmed top-level native form submission to an approved login path.
            if(s.phase!=='member'||!s.permit||s.permit.url!==u.href||s.permit.until<clock()||!req.isNavigationRequest()||req.frame()!==s.page.mainFrame())return await route.abort();
            s.permit=null;body=req.postDataBuffer();contentType=await req.headerValue('content-type');if(!body||body.length>16000||contentType?.split(';')[0]!=='application/x-www-form-urlencoded')return await route.abort();
          }else if(method!=='GET'||!allowedRead(site,u,resource,s.phase))return await route.abort();
          const cookie=await req.headerValue('cookie')??'';if(cookie.length>12000)return await route.abort();
          let result=await fetchResource({site,url:u.href,method,cookie,body,contentType,signal:AbortSignal.timeout(8000)});
          // Never return HTTP 3xx to Chromium: Playwright routing can skip a
          // redirected request. Convert a reviewed native login POST's 302/303
          // into an inert same-origin response; explicitly navigate in step().
          if(result.status>=300&&result.status<400){
            if(method!=='POST'||![302,303].includes(result.status)||!result.headers?.location)return await route.abort();
            const target=siteUrl(site,new URL(result.headers.location,u).href);if(!site.readPaths.includes(target.pathname))return await route.abort();
            s.loginRedirect=target.href;const cookies=result.headers['set-cookie'];result={status:200,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'",...(cookies?{'set-cookie':cookies}:{})},body:Buffer.from('<html><body>Sign-in response received.</body></html>')};
          }
          s.bytes+=result.body.length;if(s.bytes>18000000||s.closed)return await route.abort();await route.fulfill(result);
        }catch{await route.abort().catch(()=>{});}
      });
      s.page=await s.context.newPage();s.page.setDefaultTimeout(5000);s.context.on('page',p=>{if(p!==s.page)p.close().catch(()=>{});});s.page.on('dialog',d=>d.dismiss().catch(()=>{}));s.page.on('download',d=>d.cancel().catch(()=>{}));
      await s.page.goto(site.origin+site.startPath,{waitUntil:'domcontentloaded',timeout:12000});const v=await makeView(s);s.busy=false;return v;
    }catch{await close(s);throw fault(502,'AUTH_BROWSER_OPEN_FAILED','The configured sign-in page could not be opened.');}
  }
  async function step(owner,data,member){
    if(!exact(data,['id','revision','action','confirmed'])||data.confirmed!==true)throw fault(400,'APPROVAL_REQUIRED','Confirm the exact browser step.');
    const s=session(owner,data.id),a=member?validatePrivateStep(data.action):validateAssistStep(data.action);
    if(s.phase!==(member?'member':'assist'))throw fault(409,'MODE_CONFLICT','Take over or hand off the browser first.');
    if(s.steps>=45)throw fault(429,'STEP_LIMIT','This browser session reached its step limit.');
    if(s.page.url()!==s.currentUrl)throw fault(409,'STALE_SCREEN','The page changed. Refresh and review the screen.');lock(s,data.revision);
    try{
      if(a.kind!=='scroll'){
        const old=s.controls[a.control],fresh=(await inspect(s.page))[a.control];
        if(!old||!fresh||!fresh.visible||fresh.disabled||digest(old)!==digest(fresh))throw fault(409,'STALE_CONTROL','The reviewed control changed. Refresh the screen.');
        if(!member&&!safeLink(s,fresh)||member&&a.kind==='fill'&&!fresh.fillable||member&&a.kind==='submit'&&!loginForm(s,fresh)||member&&a.kind==='click'&&(fresh.submit||fresh.fillable))throw fault(400,'ACTION_DENIED','This control is not permitted in the current mode.');
        const loc=s.page.locator(SELECT).nth(a.control);s.steps++;
        if(a.kind==='fill')await loc.fill(a.value,{timeout:5000});
        else if(a.kind==='submit'){
          const loginUrl=siteUrl(s.site,fresh.formAction).href;s.loginRedirect=null;s.permit={url:loginUrl,until:clock()+6000};
          await Promise.all([s.page.waitForURL(loginUrl,{waitUntil:'domcontentloaded',timeout:10000}),loc.click({timeout:7000})]);
          const next=s.loginRedirect;s.loginRedirect=null;if(!next)throw Error('Sign-in did not return an approved redirect.');await s.page.goto(next,{waitUntil:'domcontentloaded',timeout:10000});
        }
        else if(fresh.tag==='a'&&fresh.href!==s.currentUrl&&safeLink(s,fresh))await Promise.all([s.page.waitForURL(fresh.href,{waitUntil:'domcontentloaded',timeout:10000}),loc.click({timeout:5000})]);
        else await loc.click({timeout:5000});
      }else{s.steps++;await s.page.mouse.wheel(0,a.amount);}
      return await makeView(s);
    }catch(e){if(e.status)throw e;await close(s);throw fault(502,'AUTH_BROWSER_STEP_UNKNOWN','The browser step could not be verified. Session closed; do not retry automatically.');}
    finally{s.permit=null;s.busy=false;}
  }
  async function transition(owner,data,phase){
    if(!exact(data,['id','revision','confirmed'])||data.confirmed!==true)throw fault(400,'APPROVAL_REQUIRED','Review and confirm the transition.');const s=session(owner,data.id);
    if(s.phase===phase)throw fault(409,'MODE_CONFLICT','Browser is already in this mode.');if(phase==='assist'&&!s.lastView?.canHandoff)throw fault(409,'SIGN_IN_REQUIRED','Finish sign-in and navigate to an approved page first.');lock(s,data.revision);
    try{s.phase=phase;const v=await makeView(s);if(phase==='assist'&&v.phase!=='assist')throw fault(409,'SENSITIVE_SCREEN','This screen cannot be shared with Bob. You retain control.');return v;}catch(e){if(e.status)throw e;await close(s);throw fault(502,'AUTH_BROWSER_FAILED','Unable to verify the current screen.');}finally{s.busy=false;}
  }
  async function handle(owner,op,data){
    await sweep();if(op==='auth.close'){const s=sessions.get(strictId(data?.id));if(s&&s.owner===owner)await close(s);return {closed:true};}
    if(op==='auth.revoke'){for(const s of sessions.values())if(s.owner===owner)await close(s);return {closed:true};}
    if(allowedOwners&&!allowedOwners.has(owner))throw fault(403,'PILOT_ONLY','Authenticated browsing is limited to the approved pilot.');
    if(op==='auth.status'){const s=[...sessions.values()].find(x=>x.owner===owner);return {sites:publicSites(),activeSession:s?{id:s.id,site:s.site.id,phase:s.phase,expiresAt:s.expires}:null};}if(op==='auth.open')return open(owner,data);
    if(op==='auth.resume'){const s=session(owner,data?.id);if(s.busy||!s.lastView)throw fault(409,'STALE_SCREEN','Refresh your session.');return s.lastView;}
    if(op==='auth.observe'){const s=session(owner,data?.id);if(s.busy)throw fault(409,'SESSION_BUSY','Wait for the current step.');s.busy=true;try{return await makeView(s);}catch{await close(s);throw fault(502,'AUTH_BROWSER_FAILED','Unable to verify the current screen.');}finally{s.busy=false;}}
    if(op==='auth.memberStep')return step(owner,data,true);if(op==='auth.assistStep')return step(owner,data,false);
    if(op==='auth.handoff')return transition(owner,data,'assist');if(op==='auth.takeover')return transition(owner,data,'member');
    if(op==='auth.share'){
      if(!exact(data,['id','revision','digest','confirmed'])||data.confirmed!==true)throw fault(400,'APPROVAL_REQUIRED','Review the exact text before sharing.');const s=session(owner,data.id);
      if(s.busy||s.phase!=='assist'||s.revision!==data.revision||!s.preview||s.preview.digest!==data.digest||s.page.url()!==s.currentUrl)throw fault(409,'STALE_SCREEN','Review a fresh snapshot before sharing.');return {id:s.id,revision:s.revision,snapshot:s.preview.snapshot};
    }
    throw fault(404,'UNKNOWN_TOOL','Unknown authenticated browser operation.');
  }
  return {handle,close:async()=>{clearInterval(timer);await Promise.all([...sessions.values()].map(close));}};
}
