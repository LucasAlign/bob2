import { createServer } from 'node:http';
import { signBrowserRequest,validateBrowserRequest } from '../browser-client.mjs';
import { canonicalOwner } from './protocol.mjs';
import { fault } from '../auth.mjs';
const send=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
export function createToolServer({secret,handle,service='bob-workbench',clock=Date.now,maxConcurrent=8}){
  if(typeof secret!=='string'||secret.length<32||typeof handle!=='function')throw Error('Configure a dedicated high entropy tool secret.');
  const seen=new Map();let active=0;
  const server=createServer(async(req,res)=>{
    if(req.method==='GET'&&req.url==='/healthz')return send(res,200,{status:'ok',service});
    if(req.method!=='POST'||req.url!=='/v1/tool')return send(res,404,{error:'Not found.'});
    let counted=false;
    try{
      if(req.headers['content-type']?.split(';')[0]!=='application/json')throw fault(415,'CONTENT_TYPE','Expected JSON.');
      let bytes=0;const chunks=[];for await(const c of req){bytes+=c.length;if(bytes>80000)throw fault(413,'BODY_TOO_LARGE','Tool request is too large.');chunks.push(c);}
      const raw=Buffer.concat(chunks).toString('utf8');
      if(!validateBrowserRequest(secret,req.headers,raw,seen,clock))throw fault(401,'UNAUTHENTICATED','Invalid signed tool request.');
      const data=JSON.parse(raw);
      if(!data||Object.keys(data).sort().join(',')!=='data,op,owner'||typeof data.op!=='string')throw fault(400,'INVALID_TOOL_REQUEST','Invalid tool envelope.');
      const owner=canonicalOwner(data.owner);
      if(active>=maxConcurrent)throw fault(429,'TOOL_BUSY','Tool service is busy. Retry later.');
      active++;counted=true;
      const result=await handle(owner,data.op,data.data);
      send(res,200,result);
    }catch(e){if(!res.headersSent&&!res.destroyed)send(res,e.status??(e instanceof SyntaxError?400:502),{error:{code:e.code??'TOOL_FAILED',message:e.status?e.message:'The tool could not complete this request.'}});}
    finally{if(counted)active--;}
  });
  server.requestTimeout=30000;server.headersTimeout=10000;return server;
}
export function createToolClient({url,secret,fetcher=fetch}={}){
  if(!url&&!secret)return {configured:false};
  if(!url||typeof secret!=='string'||secret.length<32)throw Error('Configure a separate private tool URL and secret.');
  const base=new URL(url),local=['localhost','127.0.0.1','[::1]'].includes(base.hostname);
  if(base.username||base.password||base.search||base.hash||(base.protocol!=='https:'&&!(local&&base.protocol==='http:'&&process.env.NODE_ENV!=='production')))throw Error('Tools require private authenticated TLS.');
  return {configured:true,async call(owner,op,data={},signal){
    canonicalOwner(owner);
    const body=JSON.stringify({owner,op,data});
    const r=await fetcher(new URL('/v1/tool',base),{method:'POST',headers:signBrowserRequest(secret,body),body,redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(27000),...(signal?[signal]:[])])});
    const reader=r.body?.getReader();if(!reader)throw fault(502,'TOOL_FAILED','Empty tool response.');
    const chunks=[];let total=0;try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>1_500_000){await reader.cancel();throw fault(502,'TOOL_FAILED','Tool response is too large.');}chunks.push(value);}}finally{reader.releaseLock();}
    let result;try{result=JSON.parse(Buffer.concat(chunks));}catch{throw fault(502,'TOOL_FAILED','Malformed tool response.');}
    if(!r.ok)throw fault(r.status,String(result.error?.code??'TOOL_FAILED').slice(0,80),String(result.error?.message??'Tool request failed.').slice(0,300));
    return result;
  }};
}

