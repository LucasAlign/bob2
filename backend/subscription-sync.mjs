import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mintAssertion, personID } from './auth.mjs';
import { MONTHLY_SEAT_CREDITS } from './economics.mjs';

const DAY=86400000;
const integer=n=>Number.isSafeInteger(n);
const MAX_SEATS=10000;
export const SBRA_SEAT_PLAN=Object.freeze({currency:'USD',interval:'month',baseCents:2900,includedSeats:1,additionalSeatCents:1000});
export function monthlySubscriptionCents(paidAdditionalSeats){
  if(!integer(paidAdditionalSeats)||paidAdditionalSeats<0||paidAdditionalSeats>=MAX_SEATS)throw Error('Invalid paid additional seat quantity.');
  return SBRA_SEAT_PLAN.baseCents+paidAdditionalSeats*SBRA_SEAT_PLAN.additionalSeatCents;
}

/** The billing authority supplies a complete verified snapshot, with paid
 * quantities and stable assigned seat numbers. A directory membership, flat
 * person allowlist, browser-supplied quantity or invented subscription is
 * never sufficient. The shared per-seat limit comes from trusted policy. */
export function validateRoster(roster,now=Date.now()){
  const creditsPerSeat=roster?.creditsPerSeat??MONTHLY_SEAT_CREDITS;
  if(roster?.version!==2||!integer(roster.verifiedAt)||!integer(roster.expiresAt)||
    roster.verifiedAt>now||roster.expiresAt<=now||roster.expiresAt>roster.verifiedAt+DAY||
    !integer(creditsPerSeat)||creditsPerSeat<1||creditsPerSeat>MONTHLY_SEAT_CREDITS||
    !Array.isArray(roster.subscriptions)||roster.subscriptions.length>MAX_SEATS)
    throw Error('The version 2 verified paid-seat roster is missing, expired or invalid. No grants were renewed.');
  const rows=new Map(),subscriptions=[],references=new Set();
  let purchasedSeats=0,monthlyCents=0,activeSubscriptions=0;
  for(const sub of roster.subscriptions){
    if(!sub||typeof sub.subscriptionRef!=='string'||!sub.subscriptionRef.trim()||sub.subscriptionRef!==sub.subscriptionRef.trim()||sub.subscriptionRef.length>200||
      /[\x00-\x1f\x7f]/.test(sub.subscriptionRef)||references.has(sub.subscriptionRef)||
      typeof sub.active!=='boolean'||![sub.periodStart,sub.periodEnd].every(integer)||
      sub.periodStart<0||sub.periodEnd<=sub.periodStart||sub.periodEnd-sub.periodStart>32*DAY||
      (sub.active&&(sub.periodStart>now||sub.periodEnd<=now))||!Array.isArray(sub.seats))
      throw Error('Invalid or duplicate verified subscription.');
    references.add(sub.subscriptionRef);
    const subscriptionCents=monthlySubscriptionCents(sub.paidAdditionalSeats);
    const capacity=SBRA_SEAT_PLAN.includedSeats+sub.paidAdditionalSeats;
    if(sub.seats.length>capacity)throw Error('Assigned seats exceed the verified paid seat quantity.');
    if(sub.active){
      purchasedSeats+=capacity;monthlyCents+=subscriptionCents;activeSubscriptions++;
      if(purchasedSeats>MAX_SEATS)throw Error('Paid seat roster exceeds supported capacity.');
    }
    const numbers=new Set(),persons=new Set(),seats=[];
    for(const assignment of sub.seats){
      const person=personID(assignment?.personId),seat=assignment?.seatNumber;
      if(!integer(seat)||seat<1||seat>capacity||numbers.has(seat)||persons.has(person)||(sub.active&&rows.has(person)))
        throw Error('Invalid, duplicate or unpaid seat assignment.');
      numbers.add(seat);persons.add(person);
      seats.push({seatNumber:seat,personId:person});
      if(sub.active)rows.set(person,{active:true,periodStart:sub.periodStart,periodEnd:sub.periodEnd,creditLimit:creditsPerSeat,
        validUntil:Math.min(roster.expiresAt,sub.periodEnd)});
    }
    subscriptions.push({subscriptionRef:sub.subscriptionRef,active:sub.active,periodStart:sub.periodStart,periodEnd:sub.periodEnd,
      paidAdditionalSeats:sub.paidAdditionalSeats,seats:seats.sort((a,b)=>a.seatNumber-b.seatNumber)});
  }
  subscriptions.sort((a,b)=>a.subscriptionRef<b.subscriptionRef?-1:a.subscriptionRef>b.subscriptionRef?1:0);
  return {rows,subscriptions,canonical:JSON.stringify({version:2,expiresAt:roster.expiresAt,creditsPerSeat,subscriptions}),
    summary:{verified:rows.size,activeSubscriptions,purchasedSeats,assignedSeats:rows.size,unassignedSeats:purchasedSeats-rows.size,monthlyCents,currency:SBRA_SEAT_PLAN.currency}};
}

export function subscriptionSync(db,{clock=Date.now,send}){
  if(typeof send!=='function')throw Error('Trusted Bob entitlement transport is required.');
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS grant_sync(person TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS grant_sync_meta(id INTEGER PRIMARY KEY CHECK(id=1), verified_at INTEGER NOT NULL, roster TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS subscription_period(subscription_ref TEXT PRIMARY KEY, period_start INTEGER NOT NULL, period_end INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS seat_binding(subscription_ref TEXT NOT NULL, seat_number INTEGER NOT NULL, period_start INTEGER NOT NULL,
      period_end INTEGER NOT NULL, person TEXT NOT NULL, PRIMARY KEY(subscription_ref,seat_number));`);
  let syncing=false;
  async function sync(roster){
    if(syncing)throw Error('A paid-seat reconciliation is already running.');
    syncing=true;
    try{return await reconcile(roster);}finally{syncing=false;}
  }
  async function reconcile(roster){
    const now=clock(),{rows,subscriptions,canonical,summary}=validateRoster(roster,now);
    // Commit the entire intended roster, seat locks and monotonic revisions
    // before network I/O. Never discard private sync state on retries.
    db.exec('BEGIN IMMEDIATE');
    try{
      const prior=db.prepare('SELECT * FROM grant_sync_meta WHERE id=1').get();
      if(prior&&(roster.verifiedAt<prior.verified_at||(roster.verifiedAt===prior.verified_at&&canonical!==prior.roster)))throw Error('Refusing a stale or modified paid roster.');
      for(const sub of subscriptions){
        const ref=sub.subscriptionRef,period=db.prepare('SELECT * FROM subscription_period WHERE subscription_ref=?').get(ref);
        if(period&&((sub.periodStart===period.period_start&&sub.periodEnd!==period.period_end)||
          (sub.periodStart!==period.period_start&&sub.periodStart<period.period_end)))
          throw Error('The verified subscription attempts to reset or overlap a billing period.');
        db.prepare('INSERT INTO subscription_period VALUES(?,?,?) ON CONFLICT(subscription_ref) DO UPDATE SET period_start=excluded.period_start,period_end=excluded.period_end')
          .run(ref,sub.periodStart,sub.periodEnd);
        if(!sub.active)continue;
        for(const seat of sub.seats){
          const old=db.prepare('SELECT * FROM seat_binding WHERE subscription_ref=? AND seat_number=?').get(ref,seat.seatNumber);
          // Usage is tracked per canonical person. Until transferable seat
          // balances exist, reassigning capacity within the same paid period
          // would create a new allowance. Preserve the lock even when removed.
          if(old&&old.period_start===sub.periodStart&&old.person!==seat.personId)
            throw Error('A paid seat cannot be reassigned until its next billing period.');
          db.prepare('INSERT INTO seat_binding VALUES(?,?,?,?,?) ON CONFLICT(subscription_ref,seat_number) DO UPDATE SET period_start=excluded.period_start,period_end=excluded.period_end,person=excluded.person')
            .run(ref,seat.seatNumber,sub.periodStart,sub.periodEnd,seat.personId);
        }
      }
      for(const old of db.prepare('SELECT * FROM grant_sync').all()){
        const existing=JSON.parse(old.body);
        if(!rows.has(old.person)&&existing.active)rows.set(old.person,{...existing,active:false,validUntil:Math.min(now,existing.periodEnd)});
      }
      for(const [person,desired] of rows){
        const old=db.prepare('SELECT * FROM grant_sync WHERE person=?').get(person);
        const previous=old?JSON.parse(old.body):null;
        if(previous && ((desired.periodStart===previous.periodStart&&desired.periodEnd!==previous.periodEnd)||
          (desired.periodStart!==previous.periodStart&&desired.periodStart<previous.periodEnd)))throw Error('The verified roster attempts to reset or overlap a member billing period.');
        const next={active:desired.active,periodStart:desired.periodStart,periodEnd:desired.periodEnd,creditLimit:desired.creditLimit,validUntil:desired.validUntil};
        const comparable=previous&&{active:previous.active,periodStart:previous.periodStart,periodEnd:previous.periodEnd,creditLimit:previous.creditLimit,validUntil:previous.validUntil};
        if(comparable&&JSON.stringify(comparable)===JSON.stringify(next))continue;
        const revision=(old?.revision??0)+1;
        db.prepare('INSERT INTO grant_sync VALUES (?,?,?,0) ON CONFLICT(person) DO UPDATE SET revision=excluded.revision,body=excluded.body,delivered=0').run(person,revision,JSON.stringify({...next,revision}));
      }
      db.prepare('INSERT INTO grant_sync_meta VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET verified_at=excluded.verified_at,roster=excluded.roster').run(roster.verifiedAt,canonical);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    // Revocations first. If an unpaid seat cannot be revoked, hold active
    // grants/renewals until the durable revocation outbox is delivered.
    const pending=db.prepare('SELECT * FROM grant_sync WHERE delivered=0').all().sort((a,b)=>Number(JSON.parse(a.body).active)-Number(JSON.parse(b.body).active));
    let delivered=0,failed=0,blocked=0,revocationFailed=false;
    for(const row of pending){
      const body=JSON.parse(row.body);
      if(body.active&&revocationFailed){failed++;blocked++;continue;}
      if(body.active&&body.validUntil<=clock()){failed++;continue;}
      try{await send(row.person,body);db.prepare('UPDATE grant_sync SET delivered=1 WHERE person=? AND revision=?').run(row.person,row.revision);delivered++;}
      catch{failed++;if(!body.active)revocationFailed=true;}
    }
    return {delivered,failed,blocked,...summary};
  }
  return {sync};
}

if(process.argv[1]&&resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))){
  const [rosterPath,statePath]=process.argv.slice(2);
  if(!rosterPath||!statePath)throw Error('Usage: node subscription-sync.mjs VERIFIED_SEAT_ROSTER.json PRIVATE_STATE.sqlite');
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

