# Personal Bob: Codex worker pilot

## What works now (local, owner-only, mock mode)

This is a tested *orchestration* pilot, **not a live Codex integration**. It
calls no model, has no provider credentials or real repository access, and
does not send texts. Bob's existing chat, not a new dashboard, is the entry
point. The feature defaults off and is limited to loopback hosting and a
single exact, signed-in Google owner already configured as a server owner.
A regular account, guest, or even another owner-admin is denied.

For a local development instance only, configure your existing Google sign-in
with a loopback redirect, set `BOB_ADMIN_EMAILS` to the authorized test
owner, and add these server-side environment variables:

```dotenv
BOB_HOST=127.0.0.1
BOB_ORIGIN=http://127.0.0.1:3210
BOB_CODEX_PILOT=mock
BOB_CODEX_PILOT_OWNER=owner@example.com
```

Replace the example with the *one* verified Google owner's address. Do not add
any production keys, OAuth permissions, or real repository paths for this
demonstration. Use a fresh local Bob data directory, not a production database.
Sign in as that owner and type:

1. **Codex start demo-counter** — queue the one permitted disposable fixture.
2. **Codex status** — read the latest task and actual verification result.
   The status response includes the task UUID; use `Codex status <UUID>`
   to review a specific task after signing out/in or restarting Bob.
3. **Codex cancel <UUID>** — explicitly request cancellation of that task.
   The receipt is *cancel requested*; only after the local worker has stopped
   is the state *cancelled*. A finished task cannot be cancelled.

The worker creates a new task-owned temporary directory with a two-file
counter fixture (not an actual Git checkout), reproduces the one failing
test, applies a fixed patch, and runs the same test again. The patch is
checked against the actual file contents and both exit codes/test counts are
recorded (1 failing test before, 1 passing test after). The browser shows a
text-only patch and verification. Nothing is committed, pushed, or retained
from the disposable working directory. No arbitrary command, shell, path,
repository, or model input is accepted. A failed or disconnected worker
cannot claim success. The synthetic session ID is clearly marked `mock:`.

One active job at a time, maximum three starts per owner per rolling 24
hours, capped request/output lengths, deduplication of a repeated
request UUID. Each job/status/result lives in the authenticated owner's
existing Bob SQLite database; the result survives browser reconnect and
server restart under the same data directory. In-flight jobs are marked
interrupted after a server restart, never silently replayed. Forget-all or
revocation aborts and clears this pilot's tasks. This is single-process
staging, not a multi-worker distributed queue.

## Shared contract for web and future texting

`codexPilot(db)` is a transport-independent service over the **already
authenticated owner's** database. Internal methods:

- `submitDemo({requestId})` queues the fixed fixture, deduplicating a
  UUID supplied by the trusted transport. Returns the task and receipt.
- `status({taskId})` returns current state, timestamps, progress, actual
  test evidence and patch, or latest task if omitted; **private authenticated
  web only**.
- `cancel({taskId})` requests cancellation of the exact task; poll for the
  terminal state. It doesn't revoke or modify other work.
- `safeSummary({taskId})` returns only mode, task UUID, state and fixed
  progress, with no patch, session ID, prompt, logs or credentials.
- `command({command,requestId})` is the explicit web chat parser around the
  same operations. It has one POST route, authenticated by Bob's session
  and same-origin checks; no anonymous API or device endpoint exists.

These methods do **not** authenticate the caller themselves; transport
must enforce the same exact owner identity, consent, verified pairing,
idempotency and authorization. Don't expose the service to inbound raw
messages, a model tool, or a phone number alone. The existing separate
Messages signal helper and SMS connectivity prototype are not enabled or
merged by this change.

A future paired SMS flow should accept a verified owner request as a
**proposal** only, send its short non-sensitive status and a link to the
signed-in web review (not a bearer link), and submit only after precise
authenticated approval. Show proposed repository, task, model/effort,
budget and scope there. Sensitive patches, prompts, tool approvals,
credentials, and detailed logs stay in the signed-in app. SMS cannot
grant escalation, new data access, execution permissions, production
pushes, deployments or approvals. Do not reuse consent to triage email
as consent to run code. Opt-out, number ownership changes and re-pairing
must revoke pending link/transport permissions. See [official Twilio
signature verification](https://www.twilio.com/docs/usage/webhooks/webhooks-security)
if using Twilio; phone-provider data and charges need separate authorization.

## Real Codex: selected integration, not activated

Use the officially documented [Codex App Server](https://developers.openai.com/codex/app-server/)
on an isolated coding worker, not inside Bob's public web server. The App
Server is a client protocol for persistent threads, streamed activity,
approval requests and explicit interruption. [OpenAI's integration guide](https://developers.openai.com/blog/codex-as-a-platform)
explains the tradeoff against the SDK and one-shot CLI. Bob should control
the task queue, identity/approvals, messages and review UI, using this
official engine for coding.

The checked-in `codex-app-server.mjs` is the protocol seam, **not wired into
Bob's user routes**. It accepts the stdio of an operator-managed child
process. It has no spawn/install/token logic; the program is chosen only by the isolated worker's trusted deployment configuration.
`connectAppServer(child)` bounds RPC waiting and line sizes, does not log
raw provider output, declines additional command/file/permission requests,
and rejects unsupported operations. `runAppServerTurn` requires explicit
operator-approved isolated-worker context, trusted absolute checkout path
and model, and scoped inputs. These booleans are a contract guard, not a
substitute for actual process isolation or a trusted scheduler.

It initializes the protocol, opens a new thread or resumes only a thread
confirmed idle, starts one turn under workspace-write and network-disabled
sandbox policies, scopes notifications to that thread and turn, and emits
fixed progress labels. It requests `turn/interrupt` using the exact current
turn ID on cancellation/timeout, then waits for terminal confirmation.
Disconnected/ambiguous outcomes require reconciliation; the adapter does
not start another turn automatically. A provider-completed turn still
requires independent patch/test verification. The fake JSON-RPC child tests
cover handshake, resume, streaming, declined approval, foreign event IDs,
confirmed/unconfirmed interrupt, failure and transport loss. They never
run the real App Server, access a live repo or incur inference usage.

Remaining gates before the first **real** run:

- Provision a separately isolated, no-production-credentials VM/container
  with a fresh disposable approved checkout and no shared Bob mail, files,
  browser, API key database or cloud/GitHub secrets. Use a read-only checkout
  credential scoped to one repository, or a synthetic fixture prepared outside
  the worker. No write or remote push credential. Pin Codex version and use
  its generated JSON schema for validation against the exact deployed release.
  The worker operator, not chat/SMS, resolves the project alias and
  executable path; use official, pinned Codex binary, stdio transport only,
  no arbitrary args. Configure and independently test OS sandbox/egress.
- Obtain Bryant's specific approval for the repo, bounded task, credential
  method and spend cap. Keep a dedicated supported OpenAI project/credential
  in the worker-only secret store, no keys in text/chat or logs. Model
  entitlement, rate limits, expected per-turn spend and a hard worker-side
  usage/time limit must be confirmed. Normal API inference/hosting cost is
  not a ChatGPT subscription entitlement. If eligible and explicitly approved,
  [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server)
  is documented as a separate OAuth integration with limitations; do not
  borrow the user's local Codex auth directory or assume this integration has
  plan access. No credential setup or real billing occurred here.
- Persist provider thread, session and turn identifiers **as soon as issued**;
  implement durable task claims/leases, heartbeat, timeouts, terminal status,
  reconciliation with thread state after reconnect, and explicit approved
  resume. Distinguish a provider completion from verified success. Never
  treat a disconnect, idle state, request acknowledgement or deletion as a
  confirmed cancellation or completion. For the initial run use
  `approvalPolicy: never` and reject permission expansion rather than
  permitting it automatically. Later approval prompts require the precise
  owner-scoped authenticated review surface; no persistent broad approval.
- Verify the actual diff against the pristine base and run allowlisted tests in
  the worker independent of the model's summary. Add a patch artifact and
  bounded/private test output; prevent secret leakage; show evidence on Bob web
  after reconnect. The owner reviews/merges manually; no deployment. Prove
  reject paths, abort, network isolation, restart reconciliation and cost cap
  on the disposable repo before considering any real project or provider
  expansion.
- Connect the already reviewed secure texting adapter to this shared queue.
  Measure usage, latency and alert delivery; keep other accounts excluded.

Existing ChatGPT/Codex tasks, account connectors, memory, cloud workspaces,
and authorization are not automatically transferable. Treat Bob as a new
independent client and leave existing tasks running until separately reviewed.
Incrementally configure authorized connectors and new tasks; never scrape or
copy tokens from another assistant's session.

## Verification

```sh
BOB_BROWSER_PATH=/path/to/approved/chromium node --test test/codex-pilot.test.mjs test/codex-app-server.test.mjs
```

With Chromium installed, this exercises the actual signed-in Bob chat at
desktop width, persists and reloads status, and verifies the patch evidence.
The same API test also verifies denial of the second admin, unauthenticated
requests, cross-origin posts, arbitrary repository/command fields, default-off,
cancellation and restart recovery. All identities and repositories are synthetic.
