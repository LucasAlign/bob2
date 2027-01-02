import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connectAppServer, runAppServerTurn } from '../codex-app-server.mjs';

const fake = (t, scenario='complete') => {
  const child = spawn(process.execPath,['scripts/test-fixtures/fake-codex-app-server.mjs',scenario],{ env:{}, stdio:['pipe','pipe','pipe'] });
  const client = connectAppServer(child, { requestTimeoutMs:1000 });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      const done = once(child,'exit');
      client.stopListening();
      await done;
    }
  });
  return client;
};
const task = { approved:true, isolatedWorker:true, cwd:'/disposable/demo-counter', model:'test-model', prompt:'Fix the fixture', turnTimeoutMs:1000, interruptGraceMs:300 };

test('App Server seam scopes streamed events, denies approval, resumes idle thread, and requires independent verification', async t => {
  const states = [], progress = [];
  const result = await runAppServerTurn(fake(t),{...task,onState:state=>states.push(state),onProgress:event=>progress.push(event.activity)});
  assert.deepEqual(states.map(x=>x.state),['ready','running','completed']);
  assert.equal(result.threadId,'thread-fake');
  assert.equal(result.turnId,'turn-fake');
  assert.equal(result.assistantText,'Working on fixture. Done.');
  assert.equal(result.verificationRequired,true);
  assert.ok(progress.includes('Additional permission declined'));
  assert.equal(result.status,'completed');
  const resumed = await runAppServerTurn(fake(t),{...task,resumeThreadId:'thread-fake'});
  assert.equal(resumed.status,'completed');
  await assert.rejects(runAppServerTurn(fake(t,'busy'),{...task,resumeThreadId:'thread-fake'}),/not confirmed idle/);
});

test('App Server seam interrupts actual scoped turn and distinguishes an unconfirmed interruption from success', async t => {
  const controller = new AbortController();
  const result = await runAppServerTurn(fake(t,'cancel'),{...task,signal:controller.signal,onState:s=>{if(s.state==='running')controller.abort();}});
  assert.equal(result.status,'interrupted');
  assert.equal(result.cancelRequested,true);
  const second = new AbortController();
  await assert.rejects(runAppServerTurn(fake(t,'unconfirmed'),{...task,signal:second.signal,onState:s=>{if(s.state==='running')second.abort();}}),/not confirmed/);
  await assert.rejects(runAppServerTurn(fake(t,'disconnected'),task),/reconcile/);
  const failed = await runAppServerTurn(fake(t,'failed'),task);
  assert.equal(failed.status,'failed');
  assert.equal(failed.verificationRequired,true);
});

test('App Server seam will not begin a turn without the operator-approved isolated-worker contract', async t => {
  const client = fake(t);
  await assert.rejects(runAppServerTurn(client,{...task,approved:false}),/approved isolated/);
  await assert.rejects(runAppServerTurn(client,{...task,isolatedWorker:false}),/approved isolated/);
  await assert.rejects(runAppServerTurn(client,{...task,cwd:'./untrusted'}),/approved isolated/);
});
