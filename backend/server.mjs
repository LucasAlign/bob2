import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertionVerifier, fault, ownerKey, personID } from './auth.mjs';
import { bobEngine } from './engine.mjs';
import { createModel } from './model.mjs';
import { acquireDatabaseLock } from './instance-lock.mjs';

const terminal = new Set(['completed','failed','canceled']);
const send = (res,status,data) => {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(data));
};
async function body(req) {
  if(req.headers['content-type']?.split(';')[0]!=='application/json')throw fault(415,'CONTENT_TYPE','Expected application/json.');
  if(Number(req.headers['content-length'])>80_000)throw fault(413,'BODY_TOO_LARGE','Request is too large.');
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>80_000)throw fault(413,'BODY_TOO_LARGE','Request is too large.');chunks.push(chunk);}
  try{const result=JSON.parse(Buffer.concat(chunks));if(!result||Array.isArray(result)||typeof result!=='object')throw new Error();return result;}
  catch{throw fault(400,'BAD_JSON','Expected a JSON object.');}
}
function cursor(url) {
  const value=Number(url.searchParams.get('after')??'0');
  if(!Number.isSafeInteger(value)||value<0)throw fault(400,'INVALID_CURSOR','Invalid after cursor.');
  return value;
}

export function createBobService({db,engine:providedEngine,workbench,publicKey,model=createModel(),clock=Date.now,tenants=['sbra'],creditsPerCall=1,researchCredits=creditsPerCall*5,concurrency=2,interval=1000}={}) {
  if(!db&&!providedEngine)throw new Error('A database or engine is required.');
  const authenticate=assertionVerifier(publicKey,{clock,tenants});
  const engine=providedEngine??bobEngine(db,{model,clock,creditsPerCall,researchCredits,concurrency});
  const server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://bob.internal'),method=req.method;
      const segments=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if(method==='GET'&&url.pathname==='/healthz')return send(res,200,{status:'ok',service:'bob',apiVersion:'v1',modelConfigured:engine.modelConfigured});
      if(method==='GET'&&url.pathname==='/readyz'){const ready=engine.ready?await engine.ready():engine.modelConfigured;return send(res,ready?200:503,{status:ready?'ready':'compute_unavailable'});}
      if(segments[0]!=='v1')throw fault(404,'NOT_FOUND','Unknown API route.');
      if(segments[1]==='internal'){
        const identity=authenticate(req.headers.authorization,'service');
        if(method==='PUT'&&segments[2]==='entitlements'&&segments.length===4){
          const person=personID(segments[3]),owner=ownerKey({tenant:identity.tenant,sub:person});
          const result=await engine.syncEntitlement(owner,{tenant:identity.tenant,person,body:await body(req)});if(result?.active===false)await workbench?.revoke?.(owner);return send(res,200,result);
        }
        throw fault(404,'NOT_FOUND','Unknown internal API route.');
      }
      const identity=authenticate(req.headers.authorization),owner=ownerKey(identity);
      if(segments[1]==='tools'&&workbench)return send(res,200,await workbench.dispatch({engine,owner,method,path:segments.slice(2).join('/'),body:method==='POST'?await body(req):{}}));
      if(segments.length===2){
        if(segments[1]==='me'&&method==='GET')return send(res,200,{...(engine.info?await engine.info(owner):{personId:identity.sub,tenant:identity.tenant,usage:await engine.usage(owner),assistant:(await engine.agents(owner)).find(a=>a.id==='bob')??null,modelConfigured:engine.modelConfigured,webResearch:engine.webResearch,costs:engine.costs}),...(workbench?.flagsFor?.(owner)??workbench?.flags)});
        if(segments[1]==='usage'&&method==='GET')return send(res,200,await engine.usage(owner));
        if(segments[1]==='agents'){
          if(method==='GET')return send(res,200,{agents:await engine.agents(owner)});
          if(method==='POST')return send(res,201,await engine.saveAgent(owner,await body(req)));
        }
        if(segments[1]==='conversations'){
          if(method==='GET')return send(res,200,{conversations:await engine.conversations(owner)});
          if(method==='POST')return send(res,201,await engine.createConversation(owner,await body(req)));
        }
        if(segments[1]==='jobs'&&method==='GET')return send(res,200,{jobs:await engine.listJobs(owner)});
        if(segments[1]==='routines'){
          if(method==='GET')return send(res,200,{routines:await engine.routines(owner)});
          if(method==='POST')return send(res,201,await engine.createRoutine(owner,await body(req)));
        }
      }
      const [,resource,id,sub,child]=segments;
      if(resource==='conversations'){
        if(segments.length===3&&method==='DELETE')return send(res,200,await engine.deleteConversation(owner,id));
        if(sub==='files'&&segments.length===4){
          if(method==='GET')return send(res,200,{files:await engine.files(owner,id)});
          if(method==='POST')return send(res,201,await engine.addFile(owner,id,await body(req)));
        }
        if(sub==='files'&&segments.length===5&&method==='DELETE')return send(res,200,await engine.removeFile(owner,id,child));
      }
      if(resource==='agents'){
        if(segments.length===3&&method==='PATCH')return send(res,200,await engine.saveAgent(owner,await body(req),id));
        if(sub==='memory'&&segments.length===4){
          if(method==='GET')return send(res,200,{memory:await engine.agentMemory(owner,id)});
          if(method==='POST')return send(res,201,await engine.addMemory(owner,id,(await body(req)).content));
        }
        if(sub==='memory'&&segments.length===5&&method==='DELETE')return send(res,200,await engine.deleteMemory(owner,id,child));
      }
      if(resource==='conversations'&&sub==='messages'&&segments.length===4){
        if(method==='GET')return send(res,200,{messages:await engine.messages(owner,id,cursor(url))});
        if(method==='POST'){
          const input=await body(req);
          if(input.mode==='computer_plan'||(input.mode==='app_action'&&!workbench?.flags.appActionsConfigured))throw fault(400,'INVALID_INPUT','Use a configured workbench action.');
          return send(res,202,await engine.enqueue(owner,id,{text:input.text,mode:input.mode,key:req.headers['idempotency-key']}));
        }
      }
      if(resource==='jobs'){
        if(segments.length===3&&method==='GET')return send(res,200,await engine.detailJob(owner,id));
        if(segments.length===4&&sub==='cancel'&&method==='POST')return send(res,200,await engine.cancel(owner,id));
        if(segments.length===4&&sub==='events'&&method==='GET'){
          let after=cursor(url);
          if(req.headers.accept!=='text/event-stream')return send(res,200,{events:await engine.activity(owner,id,after)});
          // The authenticated server may relay this durable timeline to its user.
          // Bound a single SSE request to 25s; clients can resume using a cursor.
          await engine.detailJob(owner,id);
          res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
          let ended=false,flushing=false;const began=Date.now();
          const stop=()=>{ended=true;clearInterval(timer);};
          const flush=async()=>{
            if(ended||flushing)return;flushing=true;
            try{
              for(const event of await engine.activity(owner,id,after)){
                res.write('id: '+event.seq+'\nevent: activity\ndata: '+JSON.stringify(event)+'\n\n');after=event.seq;
              }
              const job=await engine.detailJob(owner,id);
              if(terminal.has(job.status)||Date.now()-began>25_000){stop();res.end();}
              else res.write(': keepalive\n\n');
            }catch{stop();res.end();}finally{flushing=false;}
          };
          const timer=setInterval(flush,1000);
          res.on('close',stop);flush();return;
        }
      }
      if(resource==='routines'){
        if(segments.length===3&&method==='PATCH')return send(res,200,await engine.toggleRoutine(owner,id,(await body(req)).enabled));
        if(segments.length===4&&sub==='run'&&method==='POST')return send(res,202,await engine.runRoutine(owner,id,req.headers['idempotency-key']));
      }
      throw fault(404,'NOT_FOUND','Unknown API route.');
    }catch(error){
      if(res.headersSent){res.end();return;}
      if(!error.status&&error instanceof URIError)return send(res,400,{error:{code:'BAD_PATH',message:'Invalid route.'}});
      const status=error.status??500;
      if(status===500)console.error('Bob API internal error:',error.code??error.name);
      send(res,status,{error:{code:error.code??'INTERNAL',message:status===500?'Bob encountered an internal error.':error.message}});
    }
  });
  server.requestTimeout=30_000;server.headersTimeout=15_000;
  let timer=null;
  if(interval>0)timer=setInterval(()=>engine.tick().catch(e=>console.error('Bob worker:',e.code??e.name)),interval).unref();
  return {server,engine,close:async()=>{clearInterval(timer);const closing=new Promise((resolve,reject)=>server.close(e=>e&&e.code!=='ERR_SERVER_NOT_RUNNING'?reject(e):resolve()));await engine.close();await closing;}};
}

if(process.argv[1]&&resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))){
  const publicKey=process.env.BOB_COLLAB_PUBLIC_KEY?.replace(/\\n/g,'\n');
  if(!publicKey)throw new Error('Set BOB_COLLAB_PUBLIC_KEY to the Collab Ed25519 public PEM. Bob never accepts unsigned identities.');
  const databasePath=resolve(process.env.BOB_BACKEND_DB??'data/bob-backend.sqlite');
  mkdirSync(dirname(databasePath),{recursive:true,mode:0o700});
  const unlock=acquireDatabaseLock(databasePath);
  process.once('exit',unlock);
  const db=new DatabaseSync(databasePath);
  const creditsPerCall=Number(process.env.BOB_CREDITS_PER_CALL??1);
  const service=createBobService({db,publicKey,tenants:(process.env.BOB_TENANTS??'sbra').split(',').map(s=>s.trim()).filter(Boolean),creditsPerCall,researchCredits:Number(process.env.BOB_RESEARCH_CREDITS??creditsPerCall*5),concurrency:Number(process.env.BOB_WORKER_CONCURRENCY??2)});
  const port=Number(process.env.BOB_BACKEND_PORT??3220),host=process.env.BOB_BACKEND_HOST??'127.0.0.1';
  service.server.once('error',async e=>{console.error('Bob server failed to listen:',e.code??e.name);try{await service.close();}finally{db.close();process.exit(1);}});
  service.server.listen(port,host,()=>console.log('Bob backend ready on '+host+':'+port+' (API v1).'));
  const shutdown=async()=>{try{await service.close();}finally{db.close();process.exit(0);}};
  process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
}
