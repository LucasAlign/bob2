# Bob standalone backend — Collab integration milestone 1

## What is implemented

This is a separately runnable, dependency-free Node 24 HTTP API. It does not serve Bob's legacy Windows UI, depend on its browser cookies, or use its database. Collab owns authentication, canonical person identities, subscription eligibility, and the member-facing interface. Bob owns private assistant profiles, role memory, conversations, queued jobs, specialist handoffs, recurring routines, activity, and work-credit usage.

The service supports OpenAI Responses and Anthropic Messages through configurable server-side adapters. **There is no fake production assistant**: queued AI work is rejected with 503 until a model and credentials are configured. Model requests may include the member's conversation and their explicitly saved agent memory; they do not receive credentials or other members' data. External browsing, tools, action approvals and shared business agents are not part of this milestone.

## Local startup and supported deployment

1. Generate a signing pair using `node backend/generate-collab-keys.mjs <secure-directory-outside-repo>`. Protect both files, especially the private key; do not commit them. Collab holds the **private** Ed25519 PEM; Bob holds only the **public** PEM.
2. Copy `backend/.env.example` to `backend/.env`. Set `BOB_COLLAB_PUBLIC_KEY` (PEM with literal escaped newline sequences if needed), one provider key and model. This database is independent from legacy Bob.
3. From the bob2 root, run `npm run start:backend`. It listens on `127.0.0.1:3220` by default. Check `GET /healthz`.
4. Integrate the Collab adapter in `integrations/collab`. Do not expose member assertions or provider keys to the browser.

The included Dockerfile supports `docker build -f backend/Dockerfile -t lucasalign/bob .`; mount a persistent private volume at /data and configure environment secrets outside the image. Expose it only to Collab through a private network or authenticated TLS reverse proxy. Docker build has not yet been verified on this Windows host.

**Persistence:** SQLite WAL is the verified single-service-instance store for this milestone. Do not run multiple Bob worker processes against the same SQLite DB; recovery assumes a single exclusive worker. Before production enrollment, migrate to PostgreSQL (RLS and transactional queue leases), encrypted tenant-scoped artifact storage, external queue workers, backups, retention/deletion controls, and security review. This is not yet a production-scale deployment.

## Trust contract

- Each request to /v1 uses a short-lived signed Ed25519 JWT (Bearer). Bob pins Collab's public key, issuer collab, audience bob, configured tenant allowlist and kind member/service. Tokens last at most five minutes; the provided adapter mints two-minute tokens.
- Member subject = **canonical Collab person ID**, not email or an arbitrary client-supplied user ID. Tenant = sbra for this rollout. Each record is scoped to that pair; a member cannot select another owner by request body, query, or ID guessing.
- Service assertions additionally require kind service and scope entitlements:write. They can synchronize paid entitlement records only, not read private member conversations.
- A signed-in member is NOT automatically entitled to compute. Collab's billing/verified subscription source must explicitly issue active entitlements. The observed Collab repo has person and organization memberships, but we did not identify an authoritative paid subscription data source. The proxy checks active SBRA person membership; Bob independently checks the paid entitlement. No demo identity is admitted through this proxy.
- Subscription leases are renewable up to 24 hours and fail closed after expiry. Collab must renew paid entitlements via a scheduled server job and immediately sync suspension/cancellation. Renewals use a durable monotonic revision; same-period renewals cannot reset credit usage. Billing periods are nonoverlapping, at most 32 days. A new legitimate month gets a separate ledger. Revocation cancels active work and releases unused reservations.
- The current cap is per canonical person per SBRA community, not a pooled business allowance. All their personal specialists and routines share that cap.

### Metering and execution

Each accepted chat reserves `BOB_CREDITS_PER_CALL` credits. A delegation reserves up to six calls (planner + four specialists + synthesis). Calls atomically move credits from reserved to used **before** the provider request, including ambiguous network failures. Unused reservations are released on completion, cancellation, failure or restart. Model outputs are bounded in length; provider input/output token counts are recorded per call where reported. Credits are fixed call units, not calibrated dollar cost or vendor token charges; pricing needs calibration. Queued jobs are durable. Interrupted jobs fail honestly and retain consumed credits; a fresh job is required for retry.

Routines run hourly, 6-hourly, daily or weekly, coalesce missed runs, are gated by current entitlement and use the same credit ledger. The service never keeps calling a model merely because an agent exists. Each conversation permits one active turn; an accepted job uses a unique idempotency key to prevent retries from duplicating work or cost. Ai calls are bounded globally by concurrent jobs (each delegation can run four specialists in parallel). The worker provides no send/edit/browse/terminal tools in this release.

## REST API v1

All request/response bodies are JSON unless SSE is selected. All times are UTC Unix epoch milliseconds. For asynchronous work, HTTP 202 returns a job ID. Poll job detail or activity, or use SSE. API errors have `{error:{code,message}}`.

| Method and path | Purpose |
|---|---|
| GET /healthz | Minimal readiness; model configured flag |
| PUT /v1/internal/entitlements/:personId | Collab-only billing synchronization |
| GET /v1/me | Member entitlement, assistant profile and model availability |
| GET /v1/usage | Period, remaining, reserved and used credits |
| GET /v1/agents | List personal agents |
| POST /v1/agents | Create agent (name, instructions, enabled) |
| PATCH /v1/agents/:id | Update profile/availability |
| GET, POST /v1/agents/:id/memory | Read or add explicitly approved role memory (content) |
| DELETE /v1/agents/:id/memory/:memoryId | Forget a memory |
| GET, POST /v1/conversations | List or create (agentId, title) |
| GET /v1/conversations/:id/messages?after=0 | Durable message history by cursor |
| POST /v1/conversations/:id/messages | Queue chat/delegate turn (text, mode); Idempotency-Key required |
| GET /v1/jobs | Recent work |
| GET /v1/jobs/:id | State, result, handoffs, metered model calls |
| GET /v1/jobs/:id/events?after=0 | Durable activity cursor; Accept: text/event-stream for bounded SSE |
| POST /v1/jobs/:id/cancel | Cancel work and release unused quota |
| GET, POST /v1/routines | Create (name, prompt, hours, agentId, mode) or list |
| PATCH /v1/routines/:id | Pause/resume (enabled) |
| POST /v1/routines/:id/run | Queue now; Idempotency-Key required |

Entitlement body supplied by billing server:

```json
{
  "active": true,
  "periodStart": 1796083200000,
  "periodEnd": 1798761600000,
  "creditLimit": 100,
  "revision": 1,
  "validUntil": 1796200000000
}
```

Illustrative only: generate actual period and lease boundaries from verified billing data, not these example timestamps. The lease must be current and at most 24 hours in the future. Never issue an entitlement using a limit requested by a browser. 402 QUOTA_EXCEEDED, 403 ENTITLEMENT_REQUIRED and 503 MODEL_UNAVAILABLE are distinct user-facing states.

## Test

```powershell
node --test test/backend.test.mjs
```

Tests exercise the real HTTP API with generated signing keys and controlled model responses, not live paid requests. They cover member/service authentication, tenant-owner separation, direct-object access denial, durable conversational memory, parallel delegation, idempotency, hard credit reservation, cancellation and revocation, recurring work and model-unconfigured behavior.

## Next release

1. Install and verify the Collab server proxy in the actual app; wire the verified subscription source, authenticated member-facing UI, usage panel, and renewal/revocation worker.
2. PostgreSQL and dedicated queue worker deploy; operational security, data lifecycle and isolation testing.
3. Collab-native scoped tool broker (directory, referrals, events, messages, CRM), read first; approved writes only through Collab's actor-checked modules. No broad DB credentials in Bob.
4. Connector vault and isolated cloud browser/terminal/artifact workspaces, action approval and file delivery.
5. Learned workflows, notifications, personal assistant voice, shared business agents and agent-to-agent tools. Build towards feature equivalence through original Collab UI rather than copying another product.

## Collab pilot release update

The member workspace, attachments, public research, subscription sync, and operational controls are now in the pilot. See [release checklist](RELEASE.md) and [verified subscription reconciliation](subscription-runbook.md). The initial milestone description above is retained for the original architecture and trust contract; the updates below supersede its missing-feature lists.

- GET /readyz: readiness (503 without configured model).
- GET /v1/me additionally returns costs (chat, delegate, research) and webResearch availability.
- GET/POST /v1/conversations/:id/files; DELETE /v1/conversations/:id/files/:fileId. Member-provided plain text, Markdown, CSV, JSON or log, six files and 24 KB total per conversation. No arbitrary URL fetching or binary extraction. Changes are blocked during active work.
- DELETE /v1/conversations/:id: remove conversation, its files, messages, jobs, activity, sources and linked routines once idle. Consumed aggregate credits remain; backup retention must be handled separately.
- mode research: explicitly selected public-only web search (default disabled), bounded to two hosted tool calls and a configurable upfront work-credit charge. Only the current question is supplied to the search-enabled model. Responses include structured citations; there is no search without actual annotated sources. Configure a supported OpenAI model and BOB_WEB_RESEARCH_ENABLED=true. See OpenAI Responses web search docs: https://developers.openai.com/api/docs/guides/tools-web-search
- The single-worker process acquires an exclusive lock alongside its SQLite database. A crash leaves an intentional lock; verify all old workers are stopped before manually removing it. Use the same canonical database path and private encrypted persistent storage.
- Online backup: node backend/backup.mjs SOURCE.sqlite NEW_PRIVATE_BACKUP.sqlite. Includes committed WAL data and verifies SQLite integrity. Store on separate encrypted storage; verify restore in staging periodically.
- Test: node --test test/backend.test.mjs test/backend-ops.test.mjs test/subscription-sync.test.mjs test/collab-ui.test.mjs. Browser acceptance needs Chrome, Edge or Playwright Chromium.

## SBRA paid seat policy

A $29 monthly subscription includes one assigned seat; each additional paid seat costs $10/month. Every assigned paid seat receives 300 independent monthly work credits by default (a lower equal pilot limit is configurable by the verified billing authority). Production PostgreSQL automatically matches model power and budgets up to $3 of conservative compute commitments per seat. See [automatic power matching](power-matching.md). Unassigned seats and unpaid community memberships confer no compute access. The v2 paid-seat roster checks purchased quantity, canonical assignments, stable billing periods and same-period reassignment locks. See the [seat reconciliation runbook](subscription-runbook.md). Actual billing/checkout is not connected yet.

## Production-candidate runtime

See [separate PostgreSQL API and worker deployment](postgres/README.md). It adds forced owner RLS, distributed leases, shared queue capacity and a configurable conservative daily provider commitment limit. The existing SQLite pilot remains available for development. The optional read-only public-page inspector is isolated from the API, databases and member credentials. Full interactive browsing/authenticated sessions are not yet available.

