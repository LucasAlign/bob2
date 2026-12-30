import { createPublicKey,createPrivateKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { parsePilotOwners } from '../workbench/protocol.mjs';
import { parseSitePolicy } from '../workbench/authenticated-policy.mjs';
const present=v=>typeof v==='string'&&v.trim()&&v.trim()!=='CHANGE_ME'&&!v.includes('<');
const secret=v=>present(v)&&v.length>=32;
const pem=(v,which)=>{try{return (which==='public'?createPublicKey:createPrivateKey)(v.replace(/\\n/g,'\n')).asymmetricKeyType==='ed25519'&&(which!=='public'||!v.includes('PRIVATE KEY'));}catch{return false;}};
const https=(v,path)=>{try{const u=new URL(v);return u.protocol==='https:'&&!['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&!u.username&&!u.password&&!u.search&&!u.hash&&(!path||u.pathname===path);}catch{return false;}};
const pg=v=>{try{const u=new URL(v);return ['postgres:','postgresql:'].includes(u.protocol)&&!!u.hostname&&!!u.username&&!!u.password&&!!u.pathname.slice(1)&&!u.hash&&(!u.searchParams.has('sslmode')||u.searchParams.get('sslmode')==='verify-full')&&['ssl','sslcert','sslkey','sslrootcert','options'].every(k=>!u.searchParams.has(k));}catch{return false;}};
const valid=(fn,v)=>{try{return !!fn(v);}catch{return false;}};
export function evaluateProductionConfig(role,env=process.env){
  const errors=[],require=(key,check=present)=>{if(!valid(check,env[key]))errors.push(key+' is missing or invalid.');},forbid=(...keys)=>{for(const k of keys)if(present(env[k]))errors.push(k+' must not be present in this role.');};
  const pair=(url,key)=>{if(present(env[url])||present(env[key])){require(url,https);require(key,secret);}};
  if(role==='api'){
    require('BOB_DATABASE_URL',pg);require('BOB_COLLAB_PUBLIC_KEY',v=>pem(v,'public'));forbid('BOB_WORKER_DATABASE_URL','BOB_MIGRATION_DATABASE_URL','OPENAI_API_KEY','ANTHROPIC_API_KEY','BOB_COLLAB_PRIVATE_KEY','BOB_GOOGLE_CLIENT_SECRET','BOB_MICROSOFT_CLIENT_SECRET','BOB_CONNECTOR_VAULT_KEY');
    pair('BOB_CONNECTOR_URL','BOB_CONNECTOR_SECRET');pair('BOB_COMPUTER_URL','BOB_COMPUTER_SECRET');
    if(env.BOB_AUTH_BROWSER_ENABLED==='true'){require('BOB_AUTH_BROWSER_URL',https);require('BOB_AUTH_BROWSER_SECRET',secret);require('BOB_AUTH_BROWSER_PILOT_OWNERS',parsePilotOwners);}
    const values=['BOB_CONNECTOR_SECRET','BOB_COMPUTER_SECRET','BOB_AUTH_BROWSER_SECRET'].map(k=>env[k]).filter(present);if(new Set(values).size!==values.length)errors.push('Tool service secrets must be distinct.');
  }else if(role==='worker'){
    require('BOB_WORKER_DATABASE_URL',pg);require('OPENAI_API_KEY');pair('BOB_BROWSER_URL','BOB_BROWSER_SECRET');forbid('BOB_DATABASE_URL','BOB_MIGRATION_DATABASE_URL','BOB_COLLAB_PRIVATE_KEY','BOB_CONNECTOR_SECRET','BOB_COMPUTER_SECRET','BOB_AUTH_BROWSER_SECRET','BOB_CONNECTOR_VAULT_KEY','BOB_GOOGLE_CLIENT_SECRET','BOB_MICROSOFT_CLIENT_SECRET');
  }else if(role==='authenticated-browser'){
    require('BOB_AUTH_BROWSER_ENABLED',v=>v==='true');require('BOB_AUTH_BROWSER_SECRET',secret);require('BOB_AUTH_BROWSER_PILOT_OWNERS',parsePilotOwners);require('BOB_AUTH_BROWSER_SITES',v=>parseSitePolicy(v).length>0);
    forbid('BOB_DATABASE_URL','BOB_WORKER_DATABASE_URL','BOB_MIGRATION_DATABASE_URL','OPENAI_API_KEY','ANTHROPIC_API_KEY','BOB_COLLAB_PRIVATE_KEY','BOB_COLLAB_PUBLIC_KEY','BOB_CONNECTOR_SECRET','BOB_COMPUTER_SECRET','BOB_BROWSER_SECRET','BOB_GOOGLE_CLIENT_SECRET','BOB_MICROSOFT_CLIENT_SECRET','BOB_CONNECTOR_VAULT_KEY');
  }else if(role==='connector'){
    require('BOB_CONNECTOR_SECRET',secret);require('BOB_CONNECTOR_VAULT_KEY',v=>present(v)&&Buffer.from(v,'base64').length===32);require('BOB_GOOGLE_CLIENT_ID');require('BOB_GOOGLE_CLIENT_SECRET');require('BOB_GOOGLE_REDIRECT_URI',v=>https(v,'/api/bob/google/callback'));
    if(['BOB_MICROSOFT_CLIENT_ID','BOB_MICROSOFT_CLIENT_SECRET','BOB_MICROSOFT_REDIRECT_URI'].some(k=>present(env[k]))){require('BOB_MICROSOFT_CLIENT_ID');require('BOB_MICROSOFT_CLIENT_SECRET');require('BOB_MICROSOFT_REDIRECT_URI',v=>https(v,'/api/bob/microsoft/callback'));}
    forbid('BOB_DATABASE_URL','BOB_WORKER_DATABASE_URL','BOB_MIGRATION_DATABASE_URL','OPENAI_API_KEY','BOB_COLLAB_PRIVATE_KEY','BOB_COMPUTER_SECRET','BOB_AUTH_BROWSER_SECRET','BOB_BROWSER_SECRET');
  }else if(role==='collab'||role==='billing'){
    require('BOB_BACKEND_URL',https);require('BOB_COLLAB_PRIVATE_KEY',v=>pem(v,'private'));if(role==='collab')require('COLLAB_BOB_ORIGIN',v=>https(v)&&new URL(v).origin===v);forbid('BOB_WORKER_DATABASE_URL','BOB_MIGRATION_DATABASE_URL','BOB_AUTH_BROWSER_SECRET','BOB_CONNECTOR_SECRET','BOB_CONNECTOR_VAULT_KEY','BOB_GOOGLE_CLIENT_SECRET','BOB_MICROSOFT_CLIENT_SECRET');
  }else if(role==='operator'){
    require('BOB_MIGRATION_DATABASE_URL',pg);require('BOB_DAILY_MAX_MICROS',v=>Number.isSafeInteger(Number(v))&&Number(v)>0);forbid('BOB_DATABASE_URL','BOB_WORKER_DATABASE_URL','OPENAI_API_KEY','BOB_COLLAB_PRIVATE_KEY');
  }else errors.push('Unknown role: use api, worker, authenticated-browser, connector, collab, billing or operator.');
  if(env.BOB_PG_ALLOW_LOCAL_INSECURE==='true')errors.push('Insecure PostgreSQL mode must be disabled.');
  if(env.NODE_TLS_REJECT_UNAUTHORIZED==='0')errors.push('TLS certificate verification must be enabled.');
  return {role,ok:errors.length===0,errors,configurationOnly:true};
}
if(process.argv[1]&&resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))){const report=evaluateProductionConfig(process.argv[2]);console.log(JSON.stringify(report,null,2));if(!report.ok)process.exitCode=1;}
