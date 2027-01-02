// Protocol-only adapter for an operator-provisioned, isolated Codex App Server.
// This is deliberately not imported by server.mjs or exposed to Bob's routes.
// It does not spawn a real executable, install software, select credentials,
// approve permissions, or transfer existing ChatGPT task history.
import { isAbsolute } from 'node:path';

const approvals = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']);
const maxLine = 512_000;
const terminal = new Set(['completed', 'failed', 'interrupted']);

export function connectAppServer(child, { requestTimeoutMs = 10_000 } = {}) {
  const pending = new Map(), listeners = new Set(), closeListeners = new Set();
  let buffer = '', nextId = 1, closed = false;
  // Never log provider stderr or raw failure payloads in the Bob web process.
  child.stderr?.resume();
  child.stdout.setEncoding('utf8');

  function close() {
    if (closed) return;
    closed = true;
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error('Codex protocol disconnected; reconcile before retrying.')); }
    pending.clear();
    for (const notify of closeListeners) notify();
  }
  function send(value) {
    if (closed) throw new Error('Codex protocol is disconnected.');
    child.stdin.write(JSON.stringify(value) + '\n');
  }
  function receive(message) {
    if (!message || typeof message !== 'object') return close();
    if (Object.hasOwn(message, 'id') && message.method) {
      // Deny elevated permissions or web/MCP/user-input requests; there is
      // intentionally no approval UI on this adapter's initial staging turn.
      if (approvals.has(message.method)) send({ id: message.id, result: { decision: 'decline' } });
      else if (message.method === 'item/permissions/requestApproval') send({ id: message.id, result: { permissions: {}, scope: 'turn' } });
      else if (message.method === 'mcpServer/elicitation/request') send({ id: message.id, result: { action:'cancel', content:null } });
      else send({ id: message.id, error: { code: -32601, message: 'Client does not expose this operation.' } });
      for (const notify of listeners) notify({ method:'bob/approvalDeclined', params:{ threadId:message.params?.threadId, turnId:message.params?.turnId } });
      return;
    }
    if (Object.hasOwn(message, 'id')) {
      const entry = pending.get(message.id);
      if (!entry) return; // Duplicate/late reply isn't a new operation.
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error || !Object.hasOwn(message, 'result')) entry.reject(new Error('Codex RPC failed; reconcile before retrying.'));
      else entry.resolve(message.result);
      return;
    }
    if (typeof message.method === 'string') for (const notify of listeners) notify(message);
  }
  child.stdout.on('data', chunk => {
    if (closed) return;
    buffer += chunk;
    for (let split; (split = buffer.indexOf('\n')) !== -1;) {
      const line = buffer.slice(0, split);
      buffer = buffer.slice(split + 1);
      if (line.length > maxLine) return close();
      try { if (line.trim()) receive(JSON.parse(line)); }
      catch { return close(); }
    }
    if (buffer.length > maxLine) close();
  });
  child.once('exit', close);
  child.once('error', close);
  child.stdout.once('end', close);
  child.stdin.once('error', close);
  return {
    request(method, params) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Codex RPC timed out; reconcile before retrying.')); }, requestTimeoutMs);
        pending.set(id, { resolve, reject, timer });
        try { send({ method, params, id }); }
        catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
      });
    },
    notify(method, params = {}) { send({ method, params }); },
    subscribe(handler) { listeners.add(handler); return () => listeners.delete(handler); },
    onClose(handler) { if (closed) handler(); else closeListeners.add(handler); return () => closeListeners.delete(handler); },
    stopListening() { close(); child.stdin.end(); },
  };
}

// One approved turn on one disposable checkout. This is only a protocol seam;
// an actual worker must independently provision/validate isolation and allowlist,
// track budget, persist identifiers, validate patch/test results, and supervise children.
// Never pass untrusted paths, model names, permissions or provider tokens to it.
export async function runAppServerTurn(client, {
  approved, isolatedWorker, cwd, model, prompt, resumeThreadId, signal,
  onState = () => {}, onProgress = () => {}, turnTimeoutMs = 120_000, interruptGraceMs = 10_000,
}) {
  if (approved !== true || isolatedWorker !== true || typeof cwd !== 'string' || !isAbsolute(cwd) ||
    typeof model !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,80}$/i.test(model) ||
    typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) throw new Error('Only an approved isolated Codex task is allowed.');
  signal?.throwIfAborted();
  await client.request('initialize', { clientInfo:{name:'lucasalign_bob', title:'Bob', version:'0.1.0'} });
  client.notify('initialized');
  signal?.throwIfAborted();
  const opened = resumeThreadId
    ? await client.request('thread/resume', { threadId:resumeThreadId, excludeTurns:true })
    : await client.request('thread/start', { model, cwd, approvalPolicy:'never', sandbox:'workspace-write', serviceName:'lucasalign_bob' });
  const threadId = opened.thread?.id;
  if (typeof threadId !== 'string' || !threadId || (resumeThreadId && threadId !== resumeThreadId)) throw new Error('Unexpected Codex thread; reconcile before retrying.');
  onState({ threadId, turnId:null, state:'ready' });
  if (resumeThreadId && opened.thread?.status?.type !== 'idle') throw new Error('Thread is not confirmed idle; reconcile before another turn.');
  signal?.throwIfAborted();

  let turnId = null, early = [], assistantText = '', cancelRequested = false, interrupted = false, settled = false, timeout, grace;
  let finish, rejectFinish;
  const completion = new Promise((resolve,reject) => { finish = resolve; rejectFinish = reject; });
  // Prevent an early transport failure from becoming an unhandled rejection.
  completion.catch(() => {});
  const fail = () => { if (!settled) { settled = true; rejectFinish(new Error('Codex turn outcome not confirmed; reconcile before retrying.')); } };
  const unsubscribeClose = client.onClose(fail);

  function event(message) {
    const params = message.params;
    if (settled || params?.threadId !== threadId) return;
    if (!turnId) {
      // A notification may precede the turn/start RPC response.
      if (early.length >= 100 || message.method === 'turn/completed' && !params.turn?.id) return fail();
      early.push(message);
      return;
    }
    if ((params.turnId ?? params.turn?.id) !== turnId) return;
    if (message.method === 'item/agentMessage/delta') {
      if (typeof params.delta === 'string') assistantText = (assistantText + params.delta).slice(0,16_000);
      onProgress({ activity: 'Agent replying' });
    } else if (message.method === 'item/completed') {
      onProgress({ activity: 'Agent completed an item' });
    } else if (message.method === 'turn/diff/updated') {
      onProgress({ activity: 'Patch updated; verification required' });
    } else if (message.method === 'bob/approvalDeclined') {
      onProgress({ activity: 'Additional permission declined' });
    } else if (message.method === 'turn/completed') {
      const status = params.turn?.status;
      if (!terminal.has(status)) return fail();
      settled = true;
      finish({ threadId, turnId, status, cancelRequested, assistantText, verificationRequired:true });
    }
  }
  const unsubscribe = client.subscribe(event);
  function interrupt() {
    if (settled) return;
    if (!cancelRequested) {
      cancelRequested = true;
      onState({ threadId, turnId, state:'cancel_requested' });
      grace = setTimeout(fail, interruptGraceMs);
    }
    if (!turnId || interrupted) return;
    interrupted = true;
    // RPC acknowledgement is NOT cancellation. Wait for matching terminal
    // turn/completed interrupted; if absent, report unconfirmed state.
    void client.request('turn/interrupt', { threadId, turnId }).catch(fail);
  }

  signal?.addEventListener('abort', interrupt, { once:true });
  try {
    signal?.throwIfAborted();
    timeout = setTimeout(interrupt, turnTimeoutMs);
    const result = await client.request('turn/start', {
      threadId, input:[{type:'text',text:prompt}], cwd, model,
      approvalPolicy:'never', sandboxPolicy:{type:'workspaceWrite',writableRoots:[cwd],
        readOnlyAccess:{type:'restricted',includePlatformDefaults:true,readableRoots:[cwd]},networkAccess:false},
    });
    turnId = result.turn?.id;
    if (typeof turnId !== 'string' || !turnId) throw new Error('No Codex turn ID; reconcile before retrying.');
    onState({ threadId, turnId, state: cancelRequested ? 'cancel_requested' : 'running' });
    for (const message of early) event(message);
    early = [];
    if (cancelRequested || signal?.aborted) interrupt();
    const outcome = await completion;
    onState({ threadId, turnId, state:outcome.status });
    return outcome;
  } finally {
    settled = true;
    clearTimeout(timeout);
    clearTimeout(grace);
    signal?.removeEventListener('abort', interrupt);
    unsubscribe();
    unsubscribeClose();
  }
}
