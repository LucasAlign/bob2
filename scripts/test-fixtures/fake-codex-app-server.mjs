// A synthetic JSON-RPC protocol peer, never a real Codex binary/model.
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
const scenario = process.argv[2] ?? 'complete';
const output = message => process.stdout.write(JSON.stringify(message)+'\n');
let handshake = false, initialized = false;
const threadId = 'thread-fake', turnId = 'turn-fake';
const respond = (id,result) => output({id,result});
const notify = (method,params) => output({method,params});
function completed(status) { notify('turn/completed',{threadId,turn:{id:turnId,status}}); }
const rl = createInterface({input:process.stdin});
for await (const line of rl) {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    assert.equal(msg.params.clientInfo.name,'lucasalign_bob');
    handshake = true;
    respond(msg.id,{});
  } else if (msg.method === 'initialized') {
    assert.ok(handshake);
    initialized = true;
  } else if (msg.method === 'thread/start') {
    assert.ok(initialized);
    assert.equal(msg.params.approvalPolicy,'never');
    assert.equal(msg.params.sandbox,'workspace-write');
    respond(msg.id,{thread:{id:threadId}});
  } else if (msg.method === 'thread/resume') {
    assert.ok(initialized);
    assert.equal(msg.params.threadId,threadId);
    assert.equal(msg.params.excludeTurns,true);
    respond(msg.id,{thread:{id:threadId,status:{type:scenario === 'busy' ? 'active' : 'idle'}}});
  } else if (msg.method === 'turn/start') {
    assert.equal(msg.params.approvalPolicy,'never');
    assert.equal(msg.params.sandboxPolicy.networkAccess,false);
    assert.deepEqual(msg.params.sandboxPolicy.writableRoots,[msg.params.cwd]);
    assert.ok(msg.params.input[0].text.includes('fixture'));
    if (scenario === 'busy') throw new Error('Must not start another turn on active resume.');
    // This early event and the foreign terminal event deliberately test scoping.
    notify('item/agentMessage/delta',{threadId,turnId,delta:'Working on fixture. '});
    respond(msg.id,{turn:{id:turnId,status:'inProgress'}});
    notify('turn/completed',{threadId:'other',turn:{id:turnId,status:'completed'}});
    if (scenario === 'disconnected') process.exit(1);
    if (scenario === 'complete') output({method:'item/commandExecution/requestApproval',id:991,params:{threadId,turnId,command:'fake-unsafe'}});
    if (scenario === 'failed') completed('failed');
  } else if (msg.id === 991) {
    assert.equal(msg.result.decision,'decline');
    notify('item/agentMessage/delta',{threadId,turnId,delta:'Done.'});
    completed('completed');
  } else if (msg.method === 'turn/interrupt') {
    assert.deepEqual(msg.params,{threadId,turnId});
    respond(msg.id,{});
    if (scenario !== 'unconfirmed') completed('interrupted');
  } else throw new Error('Unexpected protocol message: ' + msg.method);
}
