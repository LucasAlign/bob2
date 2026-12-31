import { mintAssertion } from '../auth.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
/** Read-only, operator-authorized staging smoke; no secrets or member content printed. */
export async function smoke({base,privateKey,person,fetcher=fetch}={}){
  const root=new URL(base);if(root.protocol!=='https:'||root.username||root.password||root.search||root.hash||!person||!privateKey)throw Error('Set trusted HTTPS backend and explicit test member signing configuration.');
  const read=async(path,auth=false)=>{const r=await fetcher(new URL(path,root),{headers:auth?{Authorization:'Bearer '+mintAssertion(privateKey,{sub:person})}:{},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('Smoke request failed: '+path+' HTTP '+r.status);return r.json();};
  const health=await read('/healthz'),ready=await read('/readyz'),me=await read('/v1/me',true);
  if(health.status!=='ok'||ready.status!=='ready'||me.personId!==person||!me.usage?.active||me.usage.creditLimit<1||me.usage.creditLimit>300||!me.modelConfigured)throw Error('Staging health, readiness, or paid test seat verification failed.');
  const tools=await read('/v1/tools/status',true);return {ok:true,health:true,ready:true,paidSeat:true,configured:{connectors:!!tools.appActionsConfigured,publicBrowser:!!tools.computerConfigured,authenticatedBrowser:!!tools.authenticatedComputerConfigured},readOnly:true};
}
if(process.argv[1]&&resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))){try{console.log(JSON.stringify(await smoke({base:process.env.BOB_BACKEND_URL,privateKey:process.env.BOB_COLLAB_PRIVATE_KEY?.replace(/\\n/g,'\n'),person:process.env.BOB_SMOKE_TEST_PERSON_ID}),null,2));}catch{console.error('Read-only staging smoke failed. Check trusted endpoint, test paid seat, service health, and configuration without exposing credentials.');process.exitCode=1;}}
