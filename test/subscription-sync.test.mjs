import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { subscriptionSync,validateRoster,monthlySubscriptionCents,SBRA_SEAT_PLAN } from '../backend/subscription-sync.mjs';
import { createBobService } from '../backend/server.mjs';
import { mintAssertion,ownerKey } from '../backend/auth.mjs';

const DAY=86400000,START=Date.UTC(2026,11,1),END=Date.UTC(2027,0,1),NOW=Date.UTC(2026,11,30,12);
const seat=(seatNumber,personId)=>({seatNumber,personId});
const sub=(ref='verified-paid-record',paidAdditionalSeats=0,seats=[seat(1,'person-a')],extra={})=>
  ({subscriptionRef:ref,active:true,periodStart:START,periodEnd:END,paidAdditionalSeats,seats,...extra});
const roster=(now=NOW,subscriptions=[sub()],creditsPerSeat=100)=>({version:2,verifiedAt:now,expiresAt:now+3600000,creditsPerSeat,subscriptions});

test('SBRA pricing includes one seat at $29 and charges $10 for each additional paid seat',()=>{
  assert.deepEqual(SBRA_SEAT_PLAN,{currency:'USD',interval:'month',baseCents:2900,includedSeats:1,additionalSeatCents:1000});
  assert.equal(monthlySubscriptionCents(0),2900);
  assert.equal(monthlySubscriptionCents(1),3900);
  assert.equal(monthlySubscriptionCents(4),6900);
  assert.equal(monthlySubscriptionCents(9),11900);
  for(const invalid of [-1,1.5,'1',undefined,10000])assert.throws(()=>monthlySubscriptionCents(invalid),/quantity/);
  const result=validateRoster(roster(NOW,[sub('company-a',4,[seat(1,'a'),seat(3,'b')]),sub('company-b',0,[])]),NOW);
  assert.deepEqual(result.summary,{verified:2,activeSubscriptions:2,purchasedSeats:6,assignedSeats:2,unassignedSeats:4,monthlyCents:9800,currency:'USD'});
  assert.equal(result.rows.get('a').creditLimit,100);
  assert.equal(result.rows.get('b').creditLimit,100);
  assert.equal(result.rows.size,2,'Unassigned seats do not grant access');
});

test('verifies paid seat quantity, canonical member assignment and rejects a legacy person allowlist',()=>{
  for(const subscriptions of [
    [sub('company',0,[seat(1,'a'),seat(2,'b')])],
    [sub('company',1,[seat(1,'a'),seat(1,'b')])],
    [sub('company',1,[seat(1,'a'),seat(2,'a')])],
    [sub('company',1,[seat(3,'a')])],
    [sub('company',0,[seat(1,'a')]),sub('other',0,[seat(1,'a')])],
    [sub('company'),sub('company')],
  ])assert.throws(()=>validateRoster(roster(NOW,subscriptions),NOW),/duplicate|unpaid|exceed/);
  assert.throws(()=>validateRoster({version:1,verifiedAt:NOW,expiresAt:NOW+3600000,subscribers:[]},NOW),/version 2/);
  assert.throws(()=>validateRoster(roster(NOW,[],0),NOW),/invalid/);assert.throws(()=>validateRoster(roster(NOW,[],301),NOW),/invalid/);const standard=roster(NOW);delete standard.creditsPerSeat;assert.equal(validateRoster(standard,NOW).rows.get('person-a').creditLimit,300);
  const canceled=validateRoster(roster(NOW,[sub('canceled',2,[seat(1,'a')],{active:false})]),NOW);
  assert.equal(canceled.rows.size,0);assert.equal(canceled.summary.monthlyCents,0);
});

test('verified paid-seat roster sync persists revisions, retries delivery, rejects stale source and revokes omissions',async()=>{
  const db=new DatabaseSync(':memory:');let now=NOW;
  let fail=true;const deliveries=[];
  const send=async(person,body)=>{deliveries.push({person,body});if(fail)throw Error('transport down');};
  const initial=roster(now);
  try{
    let sync=subscriptionSync(db,{clock:()=>now,send});
    assert.equal((await sync.sync(initial)).failed,1);
    fail=false;sync=subscriptionSync(db,{clock:()=>now,send});
    assert.equal((await sync.sync(initial)).delivered,1);
    assert.deepEqual(deliveries[0],deliveries[1]);
    assert.equal((await sync.sync(initial)).delivered,0);
    await assert.rejects(()=>sync.sync({...initial,creditsPerSeat:101}),/stale|modified/);
    // Same assigned person, but an altered paid quantity is also a modified source.
    await assert.rejects(()=>sync.sync(roster(now,[sub('verified-paid-record',1)])),/stale|modified/);
    now+=1000;
    const renewal=roster(now);
    await sync.sync(renewal);assert.equal(deliveries.at(-1).body.revision,2);
    now+=1000;
    await sync.sync(roster(now,[]));assert.equal(deliveries.at(-1).body.active,false);assert.equal(deliveries.at(-1).body.revision,3);
    await assert.rejects(()=>sync.sync(initial),/stale/);
    assert.throws(()=>validateRoster({...initial,expiresAt:now-1},now),/expired/);
  }finally{db.close();}
});

test('seat assignment stays bound through unassignment and downgrade until a non-overlapping paid renewal',async()=>{
  const db=new DatabaseSync(':memory:');let now=NOW;
  const deliveries=[],send=async(person,body)=>{deliveries.push({person,body});};
  try{
    let sync=subscriptionSync(db,{clock:()=>now,send});
    await sync.sync(roster(now,[sub('company',1,[seat(1,'a'),seat(2,'b')])]));
    now+=1000;
    await assert.rejects(()=>sync.sync(roster(now,[sub('company',1,[seat(1,'a'),seat(2,'c')])])),/reassigned/);
    assert.equal(deliveries.length,2,'Failed roster grants nothing');
    await sync.sync(roster(now,[sub('company',0,[seat(1,'a')])]));
    assert.ok(deliveries.some(x=>x.person==='b'&&!x.body.active));
    now+=1000;
    sync=subscriptionSync(db,{clock:()=>now,send});
    await assert.rejects(()=>sync.sync(roster(now,[sub('company',1,[seat(1,'a'),seat(2,'c')])])),/reassigned/);
    await assert.rejects(()=>sync.sync(roster(now,[sub('company',0,[seat(1,'a')],{periodStart:START+DAY})])),/overlap/);
    await sync.sync(roster(now,[sub('company',1,[seat(1,'a'),seat(2,'b')])]));
    assert.equal(deliveries.at(-1).body.periodStart,START,'Restoring a same-period seat cannot reset usage');
    now=END+1000;
    const renewed=sub('company',1,[seat(1,'a'),seat(2,'c')],{periodStart:END,periodEnd:END+31*DAY});
    const result=await sync.sync(roster(now,[renewed]));
    assert.equal(result.assignedSeats,2);
    assert.ok(deliveries.some(x=>x.person==='c'&&x.body.active&&x.body.periodStart===END));
  }finally{db.close();}
});

test('a failed revocation blocks new grants until the durable outbox can be delivered',async()=>{
  const db=new DatabaseSync(':memory:');let now=NOW,fail=false;
  const deliveries=[],send=async(person,body)=>{deliveries.push({person,body});if(fail&&!body.active)throw Error('unavailable');};
  try{
    const sync=subscriptionSync(db,{clock:()=>now,send});
    await sync.sync(roster(now,[sub('company',1,[seat(1,'a'),seat(2,'b')])]));
    now+=1000;fail=true;
    const next=roster(now,[sub('company',0,[seat(1,'a')]),sub('new-company',0,[seat(1,'c')])]);
    const blocked=await sync.sync(next);assert.equal(blocked.failed,3);assert.equal(blocked.blocked,2);
    assert.ok(!deliveries.some(x=>x.person==='c'));
    fail=false;const retried=await sync.sync(next);assert.equal(retried.failed,0);assert.equal(retried.delivered,3);
    assert.ok(deliveries.some(x=>x.person==='c'&&x.body.active));
  }finally{db.close();}
});

test('signed Bob API gives each assigned paid seat its own equal independent cap',async()=>{
  const state=new DatabaseSync(':memory:'),db=new DatabaseSync(':memory:');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const pub=publicKey.export({type:'spki',format:'pem'}),priv=privateKey.export({type:'pkcs8',format:'pem'});
  const service=createBobService({db,publicKey:pub,clock:()=>NOW,interval:0,model:{configured:true,async run(){return {text:'Controlled response',provider:'test',model:'test',usage:{input:1,output:1}};}}});
  service.server.listen(0,'127.0.0.1');await once(service.server,'listening');
  const base='http://127.0.0.1:'+service.server.address().port;
  try{
    const sync=subscriptionSync(state,{clock:()=>NOW,send:async(person,body)=>{
      const token=mintAssertion(priv,{sub:'billing',kind:'service',scope:'entitlements:write',clock:()=>NOW});
      const r=await fetch(base+'/v1/internal/entitlements/'+person,{method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.equal(r.status,200);
    }});
    const result=await sync.sync(roster(NOW,[sub('company',2,[seat(1,'a'),seat(2,'b')])],1));
    assert.equal(result.purchasedSeats,3);assert.equal(result.unassignedSeats,1);assert.equal(result.failed,0);
    const a=ownerKey({tenant:'sbra',sub:'a'}),b=ownerKey({tenant:'sbra',sub:'b'}),c=ownerKey({tenant:'sbra',sub:'c'});
    assert.equal(service.engine.usage(a).remaining,1);assert.equal(service.engine.usage(b).remaining,1);
    assert.equal(service.engine.usage(c).active,false);
    const at=service.engine.createConversation(a,{}),bt=service.engine.createConversation(b,{});
    service.engine.enqueue(a,at.id,{text:'Only A spends this allowance',key:'seat-a-001'});
    await service.engine.tick();
    assert.equal(service.engine.usage(a).remaining,0);
    assert.equal(service.engine.usage(b).remaining,1);
    assert.throws(()=>service.engine.enqueue(a,at.id,{text:'No extra credit',key:'seat-a-002'}),/credit/i);
    service.engine.enqueue(b,bt.id,{text:'B can still use their seat',key:'seat-b-001'});
    await service.engine.tick();
    assert.equal(service.engine.usage(b).remaining,0);
  }finally{await service.close();db.close();state.close();}
});

