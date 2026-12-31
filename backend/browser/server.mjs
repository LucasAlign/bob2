import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateBrowserRequest } from '../browser-client.mjs';
import { inspectPublicPage } from './inspect.mjs';
import { publicAddress } from './network.mjs';
const send=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));};
export function createInspectorService({secret,inspect=inspectPublicPage,clock=Date.now,maxConcurrent=2}={}){
  if(typeof secret!=='string'||secret.length<32||!Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>4)throw Error('Invalid inspector secret or concurrency.');
  const seen=new Map();let running=0;
  const server=createServer(async(req,res)=>{
    if(req.method==='GET'&&req.url==='/healthz')return send(res,200,{status:'ok',service:'bob-public-inspector'});
    if(req.method!=='POST'||req.url!=='/v1/inspect')return send(res,404,{error:'Not found.'});
    try{
      if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(res,415,{error:'Expected JSON.'});
      let bytes=0;const chunks=[];for await(const c of req){bytes+=c.length;if(bytes>8192)return send(res,413,{error:'Request too large.'});chunks.push(c);}
      const raw=Buffer.concat(chunks).toString('utf8');
      if(!validateBrowserRequest(secret,req.headers,raw,seen,clock))return send(res,401,{error:'Invalid service request.'});
      if(running>=maxConcurrent)return send(res,429,{error:'Inspector is busy.'});
      const data=JSON.parse(raw);if(!data||Object.keys(data).length!==1||typeof data.url!=='string')return send(res,400,{error:'Only an explicit URL is accepted.'});
      const url=publicAddress(data.url).href;running++;
      const controller=new AbortController();const abort=()=>controller.abort();
      res.on('close',abort);
      try{const answer=await inspect(url,AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]));if(!res.destroyed)send(res,200,answer);}
      catch{if(!res.destroyed)send(res,502,{error:'The public page could not be inspected.'});}
      finally{running--;res.removeListener('close',abort);}
    }catch{if(!res.headersSent&&!res.destroyed)send(res,400,{error:'Invalid inspection request.'});}
  });
  server.requestTimeout=25000;server.headersTimeout=10000;return server;
}
if(process.argv[1]&&resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))){
  const server=createInspectorService({secret:process.env.BOB_BROWSER_SECRET,maxConcurrent:Number(process.env.BOB_BROWSER_CONCURRENCY??2)});
  server.listen(Number(process.env.BOB_BROWSER_PORT??3230),process.env.BOB_BROWSER_HOST??'127.0.0.1',()=>console.log('Bob public inspector ready.'));
  process.on('SIGTERM',()=>server.close());process.on('SIGINT',()=>server.close());
}

