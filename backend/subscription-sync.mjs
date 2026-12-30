import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mintAssertion, personID } from './auth.mjs';

const DAY=86400000;
const integer=n=>Number.isSafeInteger(n);

/** A verified export from the actual paid-subscription authority, never
 * an ordinary membership directory or an unverified static allowlist. */
export function validateRoster(roster,now=Date.now()){
  if(roster?.version!==1||!integer(roster.verifiedAt)||!integer(roster.expiresAt)||
    roster.verifiedAt>now||roster.expiresAt<=now||roster.expiresAt>roster.verifiedAt+DAY||
    !Array.isArray(roster.subscribers)||roster.subscribers.length>10000)
    throw Error('The versioned paid roster is missing, expired or invalid. No grants were renewed.');
  const rows=new Map();
  for(const row of roster.subscribers){
    const person=personID(row?.personId);
    if(rows.has(person)||typeof row.subscriptionRef!=='string'||!row.subscriptionRef.trim()||row.subscriptionRef.length>200||
      typeof row.active!=='boolean'||![row.periodStart,row.periodEnd,row.creditLimit].every(integer)||
      row.periodStart<0||row.periodEnd<=row.periodStart||row.periodEnd-row.periodStart>32*DAY||row.creditLimit<0||row.creditLimit>1000000000||
      (row.active&&(row.periodStart>now||row.periodEnd<=now)))throw Error('Invalid or duplicate verified subscription row.');
    rows.set(person,{active:row.active,periodStart:row.periodStart,periodEnd:row.periodEnd,creditLimit:row.creditLimit,
      validUntil:Math.min(roster.expiresAt,row.periodEnd)});
  }
  return rows;
}

export function subscriptionSync(db,{clock=Date.now,send}){
  if(typeof send!=='function')throw Error('Trusted Bob entitlement transport is required.');
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS grant_sync(person TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS grant_sync_meta(id INTEGER PRIMARY KEY CHECK(id=1), verified_at INTEGER NOT NULL, roster TEXT NOT NULL);`);
  async function sync(roster){
    const now=clock(),rows=validateRoster(roster,now);
    const canonical=JSON.stringify([...rows].sort(([a],[b])=>a.localeCompare(b)));
    // Commit the entire intended roster and monotonic revisions before network
    // I/O. After a timeout, identical data is replayed with the same revision.
    db.exec('BEGIN IMMEDIATE');
    try{
      const prior=db.prepare('SELECT * FROM grant_sync_meta WHERE id=1').get();
      if(prior&&(roster.verifiedAt<prior.verified_at||(roster.verifiedAt===prior.verified_at&&canonical!==prior.roster)))throw Error('Refusing a stale or modified paid roster.');
      for(const old of db.prepare('SELECT * FROM grant_sync').all()){
        const existing=JSON.parse(old.body);
        if(!rows.has(old.person)&&existing.active)rows.set(old.person,{...existing,active:false,validUntil:Math.min(now,existing.periodEnd)});
      }
      for(const [person,desired] of rows){
        const old=db.prepare('SELECT * FROM grant_sync WHERE person=?').get(person);
        const previous=old?JSON.parse(old.body):null;
        if(previous && ((desired.periodStart===previous.periodStart&&desired.periodEnd!==previous.periodEnd)||
          (desired.periodStart!==previous.periodStart&&desired.periodStart<previous.periodEnd)))throw Error('The verified roster attempts to reset or overlap a billing period.');
        const next={active:desired.active,periodStart:desired.periodStart,periodEnd:desired.periodEnd,creditLimit:desired.creditLimit,validUntil:desired.validUntil};
        const comparable=previous&&{active:previous.active,periodStart:previous.periodStart,periodEnd:previous.periodEnd,creditLimit:previous.creditLimit,validUntil:previous.validUntil};
        if(comparable&&JSON.stringify(comparable)===JSON.stringify(next))continue;
        const revision=(old?.revision??0)+1;
        db.prepare('INSERT INTO grant_sync VALUES (?,?,?,0) ON CONFLICT(person) DO UPDATE SET revision=excluded.revision,body=excluded.body,delivered=0').run(person,revision,JSON.stringify({...next,revision}));
      }
      db.prepare('INSERT INTO grant_sync_meta VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET verified_at=excluded.verified_at,roster=excluded.roster').run(roster.verifiedAt,canonical);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    // Revocations first. Don't skip an unsuccessful delivery silently; keep it
    // in the durable outbox for the next run. No identity is logged.
    const pending=db.prepare('SELECT * FROM grant_sync WHERE delivered=0').all().sort((a,b)=>Number(JSON.parse(a.body).active)-Number(JSON.parse(b.body).active));
    let delivered=0,failed=0;
    for(const row of pending){
      const body=JSON.parse(row.body);
      if(body.active&&body.validUntil<=clock()){failed++;continue;}
      try{await send(row.person,body);db.prepare('UPDATE grant_sync SET delivered=1 WHERE person=? AND revision=?').run(row.person,row.revision);delivered++;}
      catch{failed++;}
    }
    return {delivered,failed,verified:roster.subscribers.length};
  }
  return {sync};
}

if(process.argv[1]&&resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))){
  const [rosterPath,statePath]=process.argv.slice(2);
  if(!rosterPath||!statePath)throw Error('Usage: node subscription-sync.mjs VERIFIED_ROSTER.json PRIVATE_STATE.sqlite');
  const base=new URL(process.env.BOB_BACKEND_URL||'');
  const loopback=['localhost','127.0.0.1','[::1]'].includes(base.hostname);
  if(base.username||base.password||base.search||base.hash||(base.protocol!=='https:'&&!(base.protocol==='http:'&&loopback&&process.env.NODE_ENV!=='production')))throw Error('Use the private HTTPS Bob service.');
  const key=process.env.BOB_COLLAB_PRIVATE_KEY?.replace(/\\n/g,'\n');
  if(!key)throw Error('Collab signing key is required on the trusted subscription host only.');
  mkdirSync(dirname(resolve(statePath)),{recursive:true});
  const db=new DatabaseSync(statePath);
  try{
    const sync=subscriptionSync(db,{send:async(person,body)=>{
      const token=mintAssertion(key,{sub:'collab-billing',kind:'service',scope:'entitlements:write'});
      const response=await fetch(new URL('/v1/internal/entitlements/'+encodeURIComponent(person),base),{method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(12000)});
      if(!response.ok){console.error('Entitlement update rejected:',response.status);throw Error('Entitlement update failed.');}
    }});
    const result=await sync.sync(JSON.parse(readFileSync(rosterPath,'utf8').replace(/^\uFEFF/,'')));
    console.log(JSON.stringify(result));if(result.failed)process.exitCode=1;
  }finally{db.close();}
}

