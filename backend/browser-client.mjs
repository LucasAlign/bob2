import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { fault } from './auth.mjs';
const signature=(secret,ts,nonce,body)=>createHmac('sha256',secret).update(ts+'\n'+nonce+'\n'+body).digest('hex');
export function signBrowserRequest(secret,body,clock=Date.now){
  const ts=String(clock()),nonce=randomUUID();
  return {'Content-Type':'application/json','X-Bob-Time':ts,'X-Bob-Nonce':nonce,'X-Bob-Signature':signature(secret,ts,nonce,body)};
}
export function validateBrowserRequest(secret,headers,body,seen,clock=Date.now){
  const ts=headers['x-bob-time'],nonce=headers['x-bob-nonce'],sig=headers['x-bob-signature'];
  if(typeof ts!=='string'||!/^\d{13}$/.test(ts)||Math.abs(Number(ts)-clock())>30000||typeof nonce!=='string'||!/^[a-f0-9-]{36}$/i.test(nonce)||typeof sig!=='string'||!/^[a-f0-9]{64}$/.test(sig))return false;
  const expected=signature(secret,ts,nonce,body);
  if(!timingSafeEqual(Buffer.from(sig,'hex'),Buffer.from(expected,'hex')))return false;
  for(const [key,expires] of seen)if(expires<=clock())seen.delete(key);
  if(seen.has(nonce)||seen.size>=1000)return false;
  seen.set(nonce,clock()+65000);return true;
}
export function parseBrowserRequest(request){
  const lines=String(request??'').split(/\r?\n/),url=lines[0].trim();
  if(url.length>2048||!/^https:\/\//i.test(url))throw fault(400,'INVALID_URL','Enter a public HTTPS URL on the first line.');
  return {url,objective:lines.slice(1).join('\n').trim().slice(0,1500)||'Identify the page and summarize its important public information.'};
}
export function createBrowserClient({url=process.env.BOB_BROWSER_URL,secret=process.env.BOB_BROWSER_SECRET,fetcher=fetch}={}){
  if(!url&&!secret)return {configured:false};
  if(!url||typeof secret!=='string'||secret.length<32)throw Error('Configure a private browser service URL and a unique high-entropy shared secret.');
  const endpoint=new URL(url),local=['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname);
  if(endpoint.username||endpoint.password||endpoint.search||endpoint.hash||(endpoint.protocol!=='https:'&&!(local&&endpoint.protocol==='http:'&&process.env.NODE_ENV!=='production')))throw Error('Browser service requires authenticated TLS (development loopback HTTP only).');
  return {configured:true,async inspect({request,signal}){
    const {url:pageUrl}=parseBrowserRequest(request),body=JSON.stringify({url:pageUrl});
    const r=await fetcher(new URL('/v1/inspect',endpoint),{method:'POST',headers:signBrowserRequest(secret,body),body,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])});
    if(!r.ok)throw fault(502,'BROWSER_INSPECTION_FAILED','The browser could not inspect that public page.');
    // Bound actual bytes, even if the remote service reports bad content-length.
    const reader=r.body.getReader();let total=0;const chunks=[];
    try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>80000){await reader.cancel();throw Error('Browser result exceeded its size limit.');}chunks.push(value);}}finally{reader.releaseLock();}
    const result=JSON.parse(Buffer.concat(chunks));
    if(typeof result.url!=='string'||typeof result.title!=='string'||typeof result.text!=='string')throw Error('Malformed browser response.');
    return {url:result.url.slice(0,2048),title:result.title.slice(0,250),text:result.text.slice(0,18000),links:Array.isArray(result.links)?result.links.slice(0,30).map(x=>({label:String(x.label??'').slice(0,160),url:String(x.url??'').slice(0,2048)})):[],rendering:'inert public-page snapshot; scripts and external assets blocked'};
  }};
}

