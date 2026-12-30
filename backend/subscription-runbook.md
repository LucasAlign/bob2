# Verified paid-subscription reconciliation

No existing paid-billing ledger was identified in the Collab source. Active directory/community membership is **not** evidence of payment. An authorized SBRA billing operator or existing billing system must supply an explicitly verified full roster keyed by canonical Collab person IDs. Do not use a mock roster for real member access.

The included reconciliation worker runs on the trusted Collab/billing host, not on Bob and never in the browser. It takes a private JSON snapshot of the paid source (format below), a private SQLite delivery-state path and server-only BOB_BACKEND_URL / BOB_COLLAB_PRIVATE_KEY. Use a single worker and preserve the state database. Do not run multiple billing authorities or reset the state over existing grants. If the endpoint rejects a stale revision, pause and reconcile the authoritative revision rather than overriding it.

Example structure (timestamps and identities are placeholders; generate from the actual paid source):

```json
{
  "version": 1,
  "verifiedAt": 1798632000000,
  "expiresAt": 1798718400000,
  "subscribers": [
    {
      "personId": "canonical-person-id",
      "subscriptionRef": "verified-paid-subscription-reference",
      "active": true,
      "periodStart": 1796083200000,
      "periodEnd": 1798761600000,
      "creditLimit": 100
    }
  ]
}
```

A roster is a **complete** verified snapshot, not a partial delta. Missing previously active members are revoked. Leases can never extend past the roster freshness deadline or billing period; maximum freshness is 24h. Repeated snapshots preserve exact revisions and delivered updates. A newer verified snapshot with the same billing period changes the lease without resetting credits. Network failures stay in an outbox; retry with the same file and state. Revocations are attempted before grants. Expired or stale snapshots cannot renew access. Use trusted fresh snapshots every few hours, and immediate refresh at cancellation or cap change. The worker cannot fetch or verify payment by itself; the source of truth is the real verified paid roster.

```powershell
node backend/subscription-sync.mjs <private-verified-roster.json> <private-sync-state.sqlite>
```

Do not put any roster, private PEM, billing reference or delivery database in git. If a provider billing webhook is later integrated directly, choose one authoritative writer, ensure monotonically increasing revisions and preserve existing billing-period boundaries.

