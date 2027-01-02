# Bob 2.0: audit and first milestone

Audited 2026-12-15 on `main` at `0a11f65`. Before this branch: 81 of 83 tests passed, 1 failed because of a hard-coded past date (now fixed), and 1 is skipped because it needs real Windows PowerShell. With this branch: 85 passed, 0 failed, 1 skipped.

**Labels.** *Verified* means an automated test runs the feature against a real Bob process. *Partial* means some of it exists, or it exists but was never tested with the real service or device. *Missing* means it isn't built. *Blocked* means it needs a login, a device, or a deployment decision from you. Per your rule, a mocked connector does not count as proof that a live workflow works.

## Code and deployment map

- `server.mjs` (about 1,300 lines) does HTTP routing, sessions, the paired-PC job queue, the proposal follow-up flow, and Google calls. It is a monolith.
- Each person has their own SQLite file (`accounts.mjs`, `data/users/<key>/bob.sqlite`). Logins last 30 days. Access is invite-only (`access.mjs`, `/admin`).
- `google.mjs` handles Google sign-in, Gmail, Calendar, and Drive. `token-vault.mjs` stores Google tokens encrypted with AES-256-GCM.
- `agent.mjs`, `ai.mjs`, `model.mjs`, and `router.mjs` run the agent loop. Claude is the default, OpenAI is the fallback, and it picks a quick or deeper model per request.
- `companion.mjs` holds memory and topics. `checkins.mjs` holds reminders and follow-ups.
- `companion/BobCompanion.ps1` and `/helper/BobHelper.cmd` are the Windows helper. It polls Bob over HTTPS (outbound only), and pairing is stored as a token hash.
- **New in this branch:** `push.mjs` and `delivery.mjs` (server-side reminder delivery), `public/sw.js` and `public/push.js` (the phone side), and `manifest.webmanifest` (so Bob can be installed on an iPhone).
- **Deployment:** Replit app `bob2`, published from `main`, at the custom domain bob.lucasalign.com. It currently runs on **Autoscale**, so `data/` (every SQLite file and key) is not guaranteed to survive a redeploy or scale-down.

## Capability status

| # | Capability | Status | Notes |
|---|---|---|---|
| 1 | Mobile-friendly chat at bob.lucasalign.com | Partial | Works on a phone (checked in a Pixel 7 emulation). Not tested on a real iPhone. |
| 1 | Photo attachments | Verified | Covered by `photos-links.test`. Photos are used only for that one answer and are not stored. |
| 1 | File attachments (PDF, DOCX) in chat | Missing | Grants can read files in the browser. Chat can't. |
| 1 | Voice input and spoken replies | Partial | Uses the browser's own speech features, so it varies by browser. There are no automated tests. |
| 1 | Conversation synced across devices | Partial | The ongoing conversation is stored on the server. Projects, notes, and tasks live in the browser, with a backup on the server and "Linked devices" to move them. |
| 1 | SMS, Slack, live voice | Partial | Texting Bob on a Twilio number is built (`sms.mjs`, `test/sms.test.mjs`). Slack and live voice are missing. |
| 1 | Private vs shared-channel separation | Missing | There are no shared channels yet. |
| 2 | Web search | Missing | Bob can read a pasted public link, but it can't search the web. |
| 2 | Gmail search and reading | Partial | Built and tested with mocks only. The Google app is in Testing mode, so tokens expire after 7 days. |
| 2 | Non-Google email (Outlook, IMAP) | Partial | Open PR #7, untested against real providers. |
| 2 | Calendar | Partial | It reads, and asks before writing, but the permission it requests can also change events (`calendar.events.owned`). Making it truly read-only means changing the requested permission. |
| 2 | Drive | Partial | Can see file names only (metadata-only permission). |
| 2 | PC folder search | Partial | The protocol is verified with a simulated helper. The real PowerShell helper has never been run on Windows. |
| 2 | Sources cited, verified vs. inferred | Partial | "What I checked" lists the tools it used. Answers don't mark which claims were verified. |
| 2 | Making files (quotes, spreadsheets, PDFs) | Missing | Only email drafts and grant answers today. |
| 3 | Paired Windows helper, outbound-only | Partial | The pairing survives a restart (**Verified** in the new test). There is no real-Windows run yet. |
| 3 | Read-only search and opening a file | Partial | Same as above. |
| 3 | Browser or desktop tasks on the PC, visible takeover | Missing | Browser tasks run on the server, in practice mode only. |
| 3 | PC offline shown, cloud work continues | Verified | New test: the PC shows offline after a restart, PC jobs are refused, and it shows online again when the helper reconnects. |
| 4 | Memory with source and date; view, correct, delete | Verified | `companion.test`. Things that look like passwords or PINs are never saved. |
| 4 | Export memory | Missing | |
| 4 | Separate Rivco Lucas, Lucas Align, and personal | Missing | There's one memory space per person. |
| 5 | One-time reminders, server-side, browser closed | **Verified (server side)** | **New.** Delivered with Web Push from the server. |
| 5 | Retry, dedupe, snooze, pause, cancel | **Verified** | **New:** retry, dedupe, and pause. Snooze and cancel already existed. |
| 5 | Recurring checks | Partial | **New:** daily and weekly reminders. There are no recurring checks of connected sources yet. |
| 5 | Events from connected apps | Missing | |
| 5 | Never claim delivery just because a job ran | **Verified** | Bob says "Sent to N devices" only after the push service accepts. It shows "trying again", "not sent", or "missed" otherwise. |
| 5 | Activity view with evidence, blockers, approvals | Partial | An Activity page exists for workspace edits. It doesn't track tasks, evidence, or approvals yet. |
| 6 | Watching business sources for leads, estimates, unbilled work | Missing | |
| 7 | Durable background jobs with progress, cancel, resume | Partial | The grant job queue is durable. PC jobs and the follow-up flow live in memory, so an unfinished one is lost on restart (saved tasks are kept). |
| 7 | Replaceable model providers | Verified | Claude or OpenAI (`claude.test`). |
| — | Approvals enforced in the backend (exact, single-use, expiring) | **Done** | `approvals.mjs`: sending, deleting, and anything that emails event guests only run from a stored approval. See "How approval works" in the README. |
| — | Encrypted secrets | Verified | Google tokens are encrypted. |
| — | Per-user access checks | Verified | Each person has their own database. Cross-user checks are in `accounts.test` and the new test. |
| — | Device revocation | Partial | You can unpair the PC and remove push devices. Google connections can be disconnected. |
| — | Audit log | Missing | |
| — | Login | Partial | The code is tested. Google OAuth is in Testing mode (7-day tokens, 100 test users). |
| — | Persistent storage and backups | **Blocked** | Autoscale can lose `data/`. This needs a Reserved VM, or a move to Replit's Postgres or Object Storage. Your call. |

## What this branch adds: reminders that reach your phone with Bob closed

- The server checks every 15 seconds for due reminders and sends each one, encrypted, through the phone's own push service (Apple, Google, Mozilla, or Microsoft). It doesn't need a Bob tab open.
- Everything is stored in your own database. If Bob restarts or crashes before a reminder is due, the reminder still goes out when Bob comes back. If Bob was down more than 12 hours, it's marked "missed while Bob was offline" and isn't pushed late.
- Each reminder goes to each device at most once. If the push service is down, Bob retries after 1, 5, 15, then 60 minutes. A phone the push service reports as gone is removed.
- You can pause and resume reminders, and set them to repeat daily or weekly. Done moves a repeating reminder to its next time.
- Bob only sends to real push-service addresses, so a forged subscription can't make it post somewhere else.
- **Memory → Reminders on your phone** has one big button, a test button, and the list of devices with Remove. Setting a reminder also offers **Send it to my phone too**.

## Try it

1. Pull this branch in the Replit workspace and press Run. **Don't publish yet.**
2. Optionally, add a Replit Secret `BOB_VAPID_PRIVATE_KEY` so phones stay subscribed across redeploys. Generate one with: `node -e "const e=require('crypto').createECDH('prime256v1');e.generateKeys();console.log(e.getPrivateKey('base64url'))"`
3. **iPhone:** open Bob in Safari, tap Share, then Add to Home Screen. Open Bob from the new icon. **Android or PC:** use Chrome or Edge.
4. Go to Tools → Notifications → **Turn on notifications**, and allow them. Then press **Send a test**.
5. Say "remind me to test Bob in 3 minutes", then close Bob completely. The reminder should pop up.

## Tests

- `test/milestone.test.mjs` runs end to end against a real Bob process:
  - It pairs a simulated PC, finds the proposal from the phone, gets demo calendar times, and saves the draft **unsent**.
  - It sets a reminder, crashes Bob (SIGKILL) before the reminder is due, and restarts.
  - Checks: the reminder is pushed after the restart, decrypted by an independent library (`http_ece`), and its VAPID signature verifies. The draft task and the PC pairing survive. There's no duplicate after a second restart. Retry works after a 503, pause and resume work, a 410 removes the device, and other people never receive your reminders.
- `test/reminder-delivery.test.mjs` covers the push-address allowlist, repeating reminders, and missed-while-offline.

## Still needs you (not proven yet)

- **A real phone.** The tests use a local stand-in for Apple and Google's push services. Real delivery needs one run of the "Try it" steps.
- **A real Windows PC.** The helper's PowerShell has never run on Windows. The PC part of the milestone is proven only against a simulated helper.
- **A real calendar.** The test used demo calendar times. A real calendar needs your Google login, and "read-only" needs the permission change above.
- **Deployment decision.** On Autoscale, a redeploy can wipe reminders, the pairing, and logins. The "survives redeploy" goal needs a Reserved VM, or moving storage to Replit Postgres or Object Storage.

## Next, in order

1. Approvals enforced in the backend: exact action, single-use, expiring, re-asked when anything changes. Contract tests for replay, expired approval, changed recipient, and misleading approval text.
2. Storage that survives a redeploy, plus server-side backup and restore (after your deployment decision).
3. A durable job table for PC and follow-up work, so an unfinished job resumes after a restart. A real Activity view.
4. A read-only calendar permission option, and a first run of the helper on real Windows.
