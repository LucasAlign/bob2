# Collab server integration

Target source: LucasAlign/sbra (Berks County Collab), Next.js 15 / Auth.js / Drizzle network foundation.

Copy `lib/bob/client.ts` and `app/api/bob/[...path]/route.ts` from this directory to their matching paths in Collab. The proxy uses Collab's `requirePerson()`, canonical person ID and RLS-scoped `withActor()` membership check. It explicitly rejects seed/demo identities and only allows active membership in the SBRA community. It does not issue a paid entitlement simply because a member is signed in.

## Collab server-only secrets

- `BOB_BACKEND_URL`: private service behind HTTPS; non-production localhost HTTP is permitted.
- `BOB_COLLAB_PRIVATE_KEY`: Ed25519 private PEM. NEVER use NEXT_PUBLIC_ or expose it to browser code. Bob receives only the corresponding public PEM.
- `COLLAB_BOB_ORIGIN`: exact Collab public origin, e.g. https://collab.example.com, for mutation origin checks.
- Live Collab database and Auth.js configured. Seed/demo is refused.

## Billing admission and renewal

Wire the server-only `syncBobEntitlement(personId, entitlement)` function to Collab's verified **paid** SBRA subscription authority. The current network schema provides active community membership but an active member row is not proof of payment. The subscription system must provide the verified person ID, monthly window millisecond timestamps, credit limit, monotonically increasing revision, active state and renewable lease (max 24 hours). Persist revisions in that authority. Send updates on purchase, renewal, credit limit change, and suspension/revocation; refresh valid leases in a background job, and send revocation immediately if access is lost. Never call this from the public proxy. No subscription amount or membership tier has been guessed.

## Member UI contract

From Collab's authenticated same-origin interface, call `/api/bob/me` and `/api/bob/usage`. Create a thread with POST `/api/bob/conversations` and JSON `{"agentId":"bob","title":"My assistant"}`. Send a message with POST `/api/bob/conversations/{id}/messages`, JSON `{"text":"Prepare my priorities","mode":"chat"}` and an Idempotency-Key generated once per user submission. Use mode delegate in the Bob conversation for a parallel team assignment. Poll `/api/bob/jobs/{id}` or connect with Accept: text/event-stream to `/api/bob/jobs/{id}/events?after=0`; preserve the cursor across reconnects. The proxy streams the backend response without exposing any assertion or credential. Current frontend route/visual design and paid entitlement source still need integration work.

Error codes: ENTITLEMENT_REQUIRED (inactive/missing paid grant), QUOTA_EXCEEDED (402), MODEL_UNAVAILABLE (503), THREAD_BUSY (409), SBRA_MEMBERSHIP_REQUIRED (403). Existing work can be read in Bob when the paid grant lapses if Collab membership remains active. This adapter is separate from the existing Ask Gary route; it does not replace it or give Bob direct access to Collab's database.

## Member pilot UI and directory excerpt

Install the member page files in app/bob, components/bob-workspace.tsx and public/bob. The UI uses only same-origin /api/bob endpoints; no token or reference to the Bob service URL reaches browser code. Add a navigation link exposed for active SBRA membership when NEXT_PUBLIC_BOB_ENABLED=true (build-time feature flag). The route remains Auth.js authenticated and all compute remains separately entitlement gated.

New member capability: text file attachments with bounded conversation context; explicit conversation deletion and text export; opt-in public research with clickable source citations; team, routines and activity controls. The proxy supports only the exact documented methods and paths, including file routes and conversation deletion. GET /api/bob/context/directory?q=... reads the existing authorized first SBRA directory page through the Collab network action, projects at most 15 matching business listings, and returns a clearly labeled excerpt. The member must explicitly attach this excerpt; it is not an autonomous data feed, comprehensive directory search or a CRM export. No broad DB credential or mutation permission is given to Bob.

The backend's verified paid-roster reconciliation worker is an interim integration for the real paid source. It is separate from the browser and runs on a trusted billing host. See backend/subscription-runbook.md in bob2. Do not infer payment from active community membership. The $29/month SBRA subscription includes one assigned seat; additional paid seats cost $10/month each. Each assigned paid seat has the same 300-work-credit independent monthly Bob allowance. In production PostgreSQL Bob automatically matches model power and charges variable credits before calls, subject to both the seat and shared cost ledgers. The UI shows minimums as “from” and actual activity charges. See backend/power-matching.md in Bob. Only the canonical person assigned to a verified paid seat receives an entitlement. Unassigned seats do not grant access; same-period seat transfers are blocked until a transferable credit ledger exists. The version 2 roster is the single authoritative entitlement reconciliation path; a real billing/seat management integration still must be connected. Complete the production Next.js build and authenticated staging journey before enabling navigation. The browser acceptance test uses a controlled Collab proxy and model fixture, not production Auth.js or live directory data.

### First approved Collab action

A completed Bob job can be converted to an explicitly reviewed private SBRA request or offer. The member edits the exact kind, title, detail and service area, then confirms the save. The Collab server checks a fresh paid entitlement, signed owner-scoped completed job, origin, active SBRA membership, and RLS. One deterministic private opportunity ID per canonical member and job makes identical retries safe; conflicting edits are rejected. The action will never publish to the community or impersonate an organization. Publication remains a separate action through Collab's existing interface. The browser acceptance test exercises the approval interaction and exact payload against a controlled Collab action fixture; actual PostgreSQL/RLS execution is a staging release gate.

The Collab draft-store integration test is intended for Collab's disposable PostgreSQL CI (COLLAB_TEST_DATABASE_URL, localhost collab_test only). It checks private visibility, outsider denial, deterministic retries, and rejection of conflicting edits under the actual restrictive runtime role. Add lib/bob/draft-store.integration.test.ts to Collab's test:network:integration command.

## PostgreSQL and browser runtime milestone

The separately deployed PostgreSQL API/worker runtime preserves the v1 API. See backend/postgres/README.md in Bob. When the backend reports browserConfigured, the Bob member workspace exposes a read-only public webpage inspection mode; the member explicitly supplies a public HTTPS URL and confirms. Only the page URL reaches the separate browser inspector, not member history, memory or files. No automatic form submissions, sign-ins, interactive controls or arbitrary tools are available.

## Workbench pilot (schema v3)

The distinct interactive browser and app action workspace appears only when `computerConfigured` or `appActionsConfigured` are reported by the standalone API. The exact app/account/payload must be reviewed and confirmed before executing. Install `app/api/bob/google/callback/route.ts` and `app/api/bob/microsoft/callback/route.ts` alongside the existing catchall proxy; register each fixed HTTPS redirect URI with its dedicated OAuth client. The member must be signed in to Collab and the backend verifies their paid seat and owner-bound OAuth state. Never put OAuth client credentials in Collab. See Bob's `backend/workbench/README.md` for staging prerequisites, meter costs, and remaining connector work. Google Gmail and Microsoft Outlook send and both Calendar list/create operations are implemented behind configuration. Drive/Docs/Sheets, OneDrive/Office/Teams, and general SSO/authenticated desktop are planned, not enabled. Production remains gated on real OAuth consent and isolated browser security verification.

Authenticated browser pilot: when `authenticatedComputerConfigured` is true for a named paid pilot member, the Work tools UI supports a temporary reviewed same-origin sign-in and explicit private-control-to-read-assistance handoff. The proxy has exact `tools/auth-browser/*` routes. No private input is sent in a URL, model request, or debit fingerprint. It travels over the authenticated HTTPS request path to the private browser, so disable all request/response capture and third-party scripts/session replay on Bob's workspace; do not use sensitive real credentials until target network isolation, TLS and privacy are verified. Only separately reviewed page text becomes AI context, never login screens, cookies or screenshots. See `backend/production/README.md` in Bob for the pilot release gate. This is not general SSO/MFA, full desktop control or production enrollment.
