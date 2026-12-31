// Disposable Codex orchestration proof. The fake worker cannot run user-supplied
// commands, repository paths, Git remotes, or model requests. Real worker
// integration must be implemented and reviewed separately before use.
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const execute = promisify(execFile);
const repo = 'demo-counter';
const active = ['queued', 'running', 'cancel_requested'];
const day = 86400000;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const before = 'export const increment = value => value - 1;\n';
const after = 'export const increment = value => value + 1;\n';
const testSource = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { increment } from './counter.mjs';
test('increment adds one', () => assert.equal(increment(4), 5));
`;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const help = 'Try “Codex start demo-counter”, “Codex status”, or “Codex cancel <task ID>”. This is a simulation of the Codex workflow; no model is called.';

function parsed(command) {
  if (typeof command !== 'string' || command.length > 150) fail(400, help);
  const value = command.trim().toLowerCase();
  if (value === 'codex') return { action: 'help' };
  if (value === 'codex start ' + repo) return { action: 'start' };
  if (value === 'codex status') return { action: 'status' };
  const match = value.match(/^codex (status|cancel) ([0-9a-f-]+)$/);
  if (match && idPattern.test(match[2])) return { action: match[1], id: match[2] };
  fail(400, help);
}

// Never pass parent process secrets into the test process. Only fixed code
// authored here is executed. No path or instructions from the request are used.
async function runTest(directory, signal) {
  const args = ['--test', '--test-reporter=tap', 'counter.test.mjs'];
  let code = 0, stdout;
  try {
    ({ stdout } = await execute(process.execPath, args, { cwd: directory, signal, timeout: 5000, maxBuffer: 128000, env: {} }));
  } catch (error) {
    if (signal.aborted) throw error;
    if (!Number.isInteger(error.code) || error.killed || error.signal) throw new Error('Test process did not finish cleanly.');
    code = error.code;
    stdout = error.stdout;
  }
  const count = name => Number(stdout.match(new RegExp('^# ' + name + ' (\\d+)$', 'm'))?.[1] ?? -1);
  if (count('tests') !== 1) throw new Error('Unexpected fixture test count.');
  return { exitCode: code, tests: 1, passed: count('pass'), failed: count('fail') };
}

export async function mockCodexWorker({ signal, progress, pause = 250 }) {
  signal.throwIfAborted();
  // A task-owned scratch directory only; the fixed files stand in for a disposable checkout.
  const directory = await mkdtemp(join(tmpdir(), 'bob-codex-demo-'));
  try {
    await writeFile(join(directory, 'counter.mjs'), before);
    await writeFile(join(directory, 'counter.test.mjs'), testSource);
    progress('Running the baseline test.');
    await delay(pause, undefined, { signal });
    const baseline = await runTest(directory, signal);
    if (baseline.exitCode !== 1 || baseline.failed !== 1) throw new Error('The expected baseline failure was not reproduced.');
    signal.throwIfAborted();
    progress('Baseline failed as expected. Applying the fixed demonstration patch.');
    await delay(pause, undefined, { signal });
    const original = await readFile(join(directory, 'counter.mjs'), 'utf8');
    if (original !== before) throw new Error('Unexpected initial fixture.');
    await writeFile(join(directory, 'counter.mjs'), after);
    const changed = await readFile(join(directory, 'counter.mjs'), 'utf8');
    if (changed !== after) throw new Error('Unexpected patched fixture.');
    signal.throwIfAborted();
    progress('Verifying the patched fixture with the same test.');
    const verified = await runTest(directory, signal);
    if (verified.exitCode !== 0 || verified.passed !== 1 || verified.failed !== 0) throw new Error('Verification failed.');
    return { patch: '--- a/counter.mjs\n+++ b/counter.mjs\n@@ -1 +1 @@\n-' + original + '+' + changed,
      baseline, verified, worker: 'mock', pushed: false };
  } finally {
    // Never remove a user-supplied path. Only this task's mkdtemp directory is cleaned.
    await rm(directory, { recursive: true, force: true });
  }
}

export function codexPilot(db, { worker = mockCodexWorker, clock = Date.now } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS codex_pilot_tasks (
    id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL,
    state TEXT NOT NULL, progress TEXT NOT NULL, result TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL
  );`);
  // This adapter owns no external running session. A killed process has no
  // resumable model turn, and we never silently retry a potentially charged job.
  db.prepare("UPDATE codex_pilot_tasks SET state='interrupted',progress=?,updated=? WHERE state IN ('queued','running','cancel_requested')")
    .run('Bob restarted before finishing. No result was confirmed; start a new demo deliberately.', clock());
  const controllers = new Map();
  const get = id => db.prepare('SELECT * FROM codex_pilot_tasks WHERE id=?').get(id);
  const set = (id, from, state, progress, result = null) => db.prepare(`UPDATE codex_pilot_tasks
    SET state=?,progress=?,result=?,updated=? WHERE id=? AND state IN (${from.map(() => '?').join(',')})`)
    .run(state, progress, result ? JSON.stringify(result) : null, clock(), id, ...from);
  const view = row => row ? ({ id: row.id, repository: repo, sessionId: row.session_id,
    state: row.state, progress: row.progress, result: row.result ? JSON.parse(row.result) : null,
    created: row.created, updated: row.updated, mode: 'mock', cancellable: ['queued', 'running'].includes(row.state) }) : null;
  const latest = () => db.prepare('SELECT * FROM codex_pilot_tasks ORDER BY created DESC,updated DESC LIMIT 1').get();
  const response = row => ({ mode: 'mock', task: view(row), message: row
    ? 'Codex demo (' + row.state.replace('_', ' ') + '): ' + row.progress + '\nTask ' + row.id
    : 'No Codex demo tasks yet. ' + help });

  async function work(id, controller) {
    const signal = controller.signal;
    try {
      signal.throwIfAborted();
      if (!set(id, ['queued'], 'running', 'Preparing the disposable fixture.').changes) return;
      const result = await worker({ signal, progress: progress => {
        if (!signal.aborted) set(id, ['running'], 'running', progress);
      } });
      signal.throwIfAborted();
      set(id, ['running'], 'completed', 'Verified demo patch: baseline test failed, patched test passed. Nothing was pushed.', result);
    } catch {
      if (signal.aborted) set(id, active, 'cancelled', 'Demo worker stopped. No patch was published.');
      else set(id, active, 'failed', 'Demo worker could not verify the patch. No success claimed.');
    } finally { controllers.delete(id); }
  }

  function dispatch(request, requestId) {
      if (request.action === 'help') return { mode: 'mock', message: help };
      if (request.action === 'start') {
        if (typeof requestId !== 'string' || !idPattern.test(requestId)) fail(400, 'Missing a valid request ID.');
        const old = db.prepare('SELECT * FROM codex_pilot_tasks WHERE request_id=?').get(requestId);
        if (old) return response(old);
        if (db.prepare("SELECT 1 FROM codex_pilot_tasks WHERE state IN ('queued','running','cancel_requested')").get()) fail(409, 'A demo is already active. Ask “Codex status”.');
        if (db.prepare('SELECT COUNT(*) AS n FROM codex_pilot_tasks WHERE created>=?').get(clock() - day).n >= 3) fail(429, 'Daily demo limit reached (3).');
        const id = randomUUID();
        db.prepare("INSERT INTO codex_pilot_tasks VALUES (?,?,?,'queued',?,NULL,?,?)")
          .run(id, requestId, 'mock:' + randomUUID(), 'Queued for the demo worker.', clock(), clock());
        const controller = new AbortController();
        controllers.set(id, controller);
        // A bounded turn, not coupled to the browser connection.
        setImmediate(() => { void work(id, controller); });
        return response(get(id));
      }
      if (request.id != null && (typeof request.id !== 'string' || !idPattern.test(request.id))) fail(400, 'Invalid task ID.');
      const row = request.id ? get(request.id) : latest();
      if (!row && request.id) fail(404, 'Unknown Codex demo task.');
      if (request.action === 'status') return response(row);
      if (request.action === 'cancel') {
        if (!request.id) fail(400, 'Specify which task to cancel.');
        if (!row || !active.includes(row.state)) return response(row);
        if (row.state === 'cancel_requested') return response(row);
        const controller = controllers.get(row.id);
        if (!controller) {
          set(row.id, active, 'interrupted', 'No local worker could be confirmed. Not automatically retried.');
        } else {
          set(row.id, ['queued', 'running'], 'cancel_requested', 'Cancellation requested; waiting for the worker to stop.');
          controller.abort();
        }
        return response(get(row.id));
      }
      fail(400, help);
  }

  // Transport-independent service. Call only after authenticating, verifying
  // the exact owner and confirming the requested action on the trusted surface.
  // Never expose these methods directly as anonymous SMS/webhook endpoints.
  return {
    submitDemo({ requestId }) { return dispatch({ action: 'start' }, requestId); },
    status({ taskId } = {}) { return dispatch({ action: 'status', id: taskId }); },
    cancel({ taskId }) { return dispatch({ action: 'cancel', id: taskId }); },
    safeSummary({ taskId } = {}) {
      const { task } = dispatch({ action: 'status', id: taskId });
      return task ? { mode: 'mock', id: task.id, state: task.state, progress: task.progress }
        : { mode: 'mock', state: 'none' };
    },
    command(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(key => !['command', 'requestId'].includes(key))) fail(400, 'Invalid Codex demo request.');
      return dispatch(parsed(input.command), input.requestId);
    },
    clear() {
      // Running promises cannot resurrect their deleted rows.
      for (const controller of controllers.values()) controller.abort();
      db.exec('DELETE FROM codex_pilot_tasks');
    },
  };
}
