import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { subscriptionSync,validateRoster } from '../backend/subscription-sync.mjs';

test('verified subscription roster sync persists revisions, retries delivery, rejects stale source and revokes omissions',async()=>{
  const db=new DatabaseSync(':memory:');let now=Date.UTC(2026,11,30,12);
  let fail=true;const deliveries=[];
  const send=async(person,body)=>{deliveries.push({person,body});if(fail)throw Error('transport down');};
  const row={personId:'person-a',subscriptionRef:'verified-paid-record',active:true,periodStart:now-1000,periodEnd:now+20*86400000,creditLimit:100};
  const roster={version:1,verifiedAt:now,expiresAt:now+3600000,subscribers:[row]};
  try{
    let sync=subscriptionSync(db,{clock:()=>now,send});
    assert.equal((await sync.sync(roster)).failed,1);
    fail=false;sync=subscriptionSync(db,{clock:()=>now,send});
    assert.equal((await sync.sync(roster)).delivered,1);
    assert.deepEqual(deliveries[0],deliveries[1]);
    assert.equal((await sync.sync(roster)).delivered,0);
    await assert.rejects(()=>sync.sync({...roster,subscribers:[{...row,creditLimit:999}]}),/stale|modified/);
    now+=1000;
    const renewal={...roster,verifiedAt:now,expiresAt:now+3600000};
    await sync.sync(renewal);assert.equal(deliveries.at(-1).body.revision,2);
    now+=1000;
    const removed={...renewal,verifiedAt:now,expiresAt:now+3600000,subscribers:[]};
    await sync.sync(removed);assert.equal(deliveries.at(-1).body.active,false);assert.equal(deliveries.at(-1).body.revision,3);
    await assert.rejects(()=>sync.sync(roster),/stale/);
    assert.throws(()=>validateRoster({...roster,expiresAt:now-1},now),/expired/);
    assert.throws(()=>validateRoster({...roster,subscribers:[row,row]},now),/duplicate/);
  }finally{db.close();}
});

