# Verified SBRA paid-seat reconciliation

## Subscription plan

| Monthly subscription | Included seats | Additional seats | Monthly subtotal |
| --- | ---: | ---: | ---: |
| Base | 1 | 0 | $29 |
| Two people | 1 | 1 | $39 |
| Five people | 1 | 4 | $69 |
| Ten people | 1 | 9 | $119 |

The plan is USD $29/month for one assigned seat, plus $10/month for each paid additional seat. Subtotals exclude taxes or other adjustments; the real billing authority determines actual payment, renewal, and cancellation. Every assigned paid seat receives the same independent monthly Bob work-credit allowance. There is no company-wide pooled usage and no credit transfer between members. The launch allowance is 300 monthly work credits per assigned seat, with an internal $3/month provider/inspection commitment ceiling. The trusted billing operator may configure a lower equal pilot allowance, but the production API rejects grants above 300. See [automatic power matching](power-matching.md).

A subscription can have unassigned paid seats; they confer no Bob access until assigned to canonical Collab people. No ordinary community/directory membership or flat person allowlist implies payment. A member may occupy at most one active seat across the roster. A seat number is stable within a subscription: seat 1 is included; seat 2 onward represents a paid additional seat. A seat cannot be reassigned to a different person in the same billing period, even after unassignment, downgrade or cancellation. This conservative policy prevents one purchased seat from minting successive independent monthly allowances. Reassignment is allowed at the next non-overlapping paid billing period. If mid-cycle transfer is needed later, build a transferable remaining-credit ledger rather than resetting usage.

## Authoritative input

No existing paid-billing ledger was identified in the Collab source. An authorized SBRA billing operator or existing billing system must supply an explicitly verified complete snapshot from actual paid subscriptions, paid additional quantities and seat assignments. Do not use a mock roster for real member access.

The reconciliation worker runs on the trusted Collab/billing host, not on Bob and never in the browser. It takes a private JSON snapshot (format below), a private SQLite delivery-state path and server-only BOB_BACKEND_URL / BOB_COLLAB_PRIVATE_KEY. Use one worker and preserve and back up the private state database. Do not reset state over existing grants, as it stores both monotonic revisions and seat bindings. If the endpoint rejects a stale revision, pause and reconcile the authoritative revision rather than overriding it.

Example structure (timestamps, IDs and credit amount are placeholders; generate from the actual verified paid source and approved policy):

```json
{
  "version": 2,
  "verifiedAt": 1798632000000,
  "expiresAt": 1798635600000,
  "creditsPerSeat": 300,
  "subscriptions": [
    {
      "subscriptionRef": "verified-paid-subscription-reference",
      "active": true,
      "periodStart": 1796083200000,
      "periodEnd": 1798761600000,
      "paidAdditionalSeats": 2,
      "seats": [
        { "seatNumber": 1, "personId": "canonical-person-a" },
        { "seatNumber": 2, "personId": "canonical-person-b" }
      ]
    }
  ]
}
```

This example pays $49/month for three seats, two assigned and one unassigned. The creditsPerSeat setting defaults to 300 if omitted; never infer payment or increase a paid seat allowance from client input.

The version 2 format replaces the old flat person roster. Version 1 is rejected. If there is prior pilot sync state, retain it and use a newly verified, strictly newer v2 snapshot; do not silently reset person revisions or usage. The worker creates the seat/subscription period tables on existing state. A trusted operator must backfill/verify original paid seat history before migration if pilot members had real prior access.

A roster is a **complete** verified snapshot, not a partial delta. Missing previously active members, unassigned seats and canceled subscriptions are revoked. Leases cannot extend beyond roster freshness or paid period end (max freshness 24h). Repeated snapshots preserve revisions and delivered updates. Newer verified snapshots with the same period renew leases without resetting credits. Network failures stay in a durable outbox; retry with the same file and state. Revocations are attempted first; a failed revocation blocks all pending active grants and renewals until delivery succeeds. Expired or stale snapshots cannot renew access. Use trusted fresh snapshots every few hours and immediate refresh at cancellation, quantity, assignment or cap change.

The sync result reports verified / assigned seats, purchased and unassigned seats, active subscriptions, nominal aggregate monthly cents in USD, delivery failures and blocked active updates. It does not charge customers, create subscriptions, verify payment itself, or grant any seat not present in the authoritative paid source.

```powershell
node backend/subscription-sync.mjs <private-verified-seat-roster.json> <private-sync-state.sqlite>
```

Never put a roster, private PEM, billing reference or delivery database in git. If a provider billing webhook is integrated directly, choose one authoritative writer, enforce these seat and period rules, and preserve monotonic revisions. The internal signed Bob entitlement endpoint is trusted; a billing integration must never bypass the paid-seat reconciliation policy.

