# Bob / Collab — controlled pilot release

## Product contract
Bob is a separate member-private AI service. Collab supplies the signed canonical identity, subscription eligibility and member experience. Bob owns conversations, agents, memory, attached text, work queues, routines, public research citations and usage. Members never receive service credentials. All work is billed to their individual allowance. Do not equate an ordinary SBRA membership row with a verified paid subscription.

## Release scope
- Chat and explicit multi-agent delegation, bounded specialist execution.
- User-defined roles and editable memory, private threads, attach text files, export conversation text, delete conversations and linked routines.
- Optional public web research via a configured OpenAI search-capable model; at most two hosted tool calls and a separate prepaid credit reservation. Only the submitted public question goes to the web-enabled model, never prior private conversation, agent memory or attachments.
- Read-only, member-approved excerpt of Collab's existing SBRA directory. Scoped by canonical actor and active membership; the first page only, at most 15 filtered listings. No person contact details, unrestricted database access, CRM or admin data.
- Routines, status and cancel, credit balance and reset, durable job ledger, explicit membership gating.
- Signed API integration, subscription manifest delivery with repeat-safe revisions, revocations and expiring leases, online backup, exclusive worker startup.
- Original responsive Collab-native member workspace at /bob.

## Activation sequence (do not turn on before gates pass)
1. Select a private container host, TLS ingress, encrypted persistent disk, backups and a secret manager. One worker/process only. The included SQLite backend is a controlled beta, not the horizontal-scaled production design.
2. Set a supported model and provider key; use model credentials only on Bob. Optionally set the search model, enable web research and calibrate a research-inclusive credit price. Determine the SBRA allowance and independent vendor budget before opening registration.
3. Generate an Ed25519 pair outside either repository. Put private PEM only in Collab/trusted subscription worker; public PEM only in Bob. Use separate staging and production credentials. Do not run with a demo or shared user identity.
4. Deploy Bob and verify /healthz and /readyz. HTTPS service URL and exact Collab public origin are server configuration. Check provider calls live with a dedicated test member, not a real customer. Test revocation and hard caps in staging.
5. Set up the authoritative verified paid SBRA roster export. See subscription-runbook.md. Confirm whether a single paid subscription covers one person or multiple staff. The present design treats each canonical person as an individual capped grant.
6. Install the Collab PR, run its complete Next.js build and tests, set NEXT_PUBLIC_BOB_ENABLED=true in the Collab build environment to expose the navigation button, and run an authenticated staging journey. The /bob route and API enforce auth regardless of navigation flag.
7. Configure renewal every few hours and webhook/manual immediate revocation on cancellation. Alert on failed grant delivery, exhausted leases, provider failures and rising cost. Back up and test restoration; privacy and deletion policy must cover backup retention as well as provider data handling.
8. Invite a small explicitly verified cohort. Monitor real cost, latency, reliability, abuse, and feedback before opening general SBRA use.

## Acceptance gate
- All new API, ops, sync and browser tests pass without actual external charges.
- Live provider test, live Auth.js / directory / PostgreSQL membership test, production build, infrastructure and billing verification required before release. Node and browser checks used controlled test model and test directory fixtures.
- Legacy Windows companion test requires properly signed Windows script. Do not disable execution policy. The standalone service does not require Windows/PowerShell.
- Commercial launch beyond controlled beta requires PostgreSQL durable queue leasing and multi-instance isolation, production observability, retention/privacy review, calibrated currency/provider-cost ceilings and usage alerts, disaster recovery, penetration review, and real load testing.
- Full vision remains open: isolated browser/desktop, OAuth connector vault and action approval/execution, voice/audio, larger document/office artifact tools, reliable push notifications and personalized context. No unrestricted tools or computer credentials are given to model in this pilot.

## Working agreements
Release in independent backend and Collab draft pull requests. Don't merge or enroll members until linked gates are verified. The service must fail closed on missing grants, expired access and provider absence. The planned next major version should move the storage contract to PostgreSQL before adding a fleet of autonomous workers.

### First member-approved write

The Collab adapter now includes a deliberately constrained action broker: convert a completed Bob response to a human-reviewed, private SBRA request or offer. It requires a signed owned completed job, active verified entitlement, current SBRA membership, same-origin explicit confirmation and an actor-scoped PostgreSQL write. It is idempotent by owner/job and cannot publish, set arbitrary organization or community IDs, or let the model execute actions. The actual Collab PostgreSQL action is still a staging verification gate; the browser workflow uses a controlled fixture.

