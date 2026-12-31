import { pgPool } from './pool.mjs';
import { pgBobEngine,verifyPgRole } from './engine.mjs';
import { createBobService } from '../server.mjs';
import { createPowerMatchedModel } from '../model-router.mjs';
import { createBrowserClient } from '../browser-client.mjs';
import { createToolClient } from '../workbench/transport.mjs';
import { createWorkbench } from '../workbench/api.mjs';
import { parsePilotOwners } from '../workbench/protocol.mjs';

const role=process.env.BOB_PROCESS_ROLE;
if(!['api','worker'].includes(role))throw Error('Set BOB_PROCESS_ROLE=api or worker. Run them separately.');
const db=pgPool(role==='api'?process.env.BOB_DATABASE_URL:process.env.BOB_WORKER_DATABASE_URL,{max:Number(process.env.BOB_PG_POOL_SIZE??8)});
try{await verifyPgRole(db,role);}catch(error){await db.end({timeout:5});throw error;}
let service,interval,engine;
if(role==='api'){
  const publicKey=process.env.BOB_COLLAB_PUBLIC_KEY?.replace(/\\n/g,'\n');
  if(!publicKey)throw Error('Collab public signing key is required.');
  engine=pgBobEngine({api:db});
  const authEnabled=process.env.BOB_AUTH_BROWSER_ENABLED==='true',authenticated=authEnabled?createToolClient({url:process.env.BOB_AUTH_BROWSER_URL,secret:process.env.BOB_AUTH_BROWSER_SECRET}):{configured:false};
  if(authEnabled&&!authenticated.configured)throw Error('An explicitly enabled authenticated pilot needs a private service URL and secret.');
  const workbench=createWorkbench({connector:createToolClient({url:process.env.BOB_CONNECTOR_URL,secret:process.env.BOB_CONNECTOR_SECRET}),computer:createToolClient({url:process.env.BOB_COMPUTER_URL,secret:process.env.BOB_COMPUTER_SECRET}),authenticated,authenticatedPilotOwners:authEnabled?parsePilotOwners(process.env.BOB_AUTH_BROWSER_PILOT_OWNERS):null});
  service=createBobService({engine,workbench,publicKey,tenants:(process.env.BOB_TENANTS??'sbra').split(',').map(x=>x.trim()).filter(Boolean),interval:0});
  const port=Number(process.env.BOB_BACKEND_PORT??3220),host=process.env.BOB_BACKEND_HOST??'127.0.0.1';
  service.server.listen(port,host,()=>console.log('Bob PostgreSQL API ready on '+host+':'+port));
}else{
  engine=pgBobEngine({worker:db,model:createPowerMatchedModel(),browser:createBrowserClient(),concurrency:Number(process.env.BOB_WORKER_CONCURRENCY??2)});
  await engine.tick();interval=setInterval(()=>engine.tick().catch(e=>console.error('Bob worker tick failed:',e.code??e.name)),1000);
  console.log('Bob PostgreSQL worker started.');
}
let closing=false;
async function shutdown(){
  if(closing)return;closing=true;clearInterval(interval);
  try{if(service)await service.close();else await engine.close();}finally{await db.end({timeout:10});}
}
process.on('SIGTERM',()=>shutdown().catch(()=>process.exitCode=1));process.on('SIGINT',()=>shutdown().catch(()=>process.exitCode=1));
