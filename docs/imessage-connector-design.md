# Personal Messages connector: proposed architecture

Goal: make iMessage and forwarded SMS/RCS conversations available to Bob for read-only triage and draft replies, like a user-connected mailbox. Chatting with Bob on a separate phone number does not grant access to a person's existing Messages history.

Apple's iPhone Messages extension framework does not provide a general inbox API. Apple does support syncing iMessage and forwarding SMS/MMS/RCS to a Mac on the same Apple account. Source: https://support.apple.com/en-la/102545 and https://developer.apple.com/documentation/messages

## Practical pilot

A user-owned, supported Mac stays signed into Messages. BlueBubbles Server is a candidate for the local read/write adapter. Its current upstream README states macOS 10.15+ (Apple Silicon 11+); use a currently security-supported Mac and verify actual Messages sync. Its documented REST and webhook interface can be consumed locally. The basic server polls the Messages database and uses AppleScript for simple sending; optional Private API features are not necessary for inbox triage. Do not turn off System Integrity Protection, inject code into Messages, spoof hardware identity, or expose a public BlueBubbles endpoint.

- BlueBubbles overview: https://docs.bluebubbles.app/server
- REST API: https://docs.bluebubbles.app/server/developer-guides/rest-api-and-webhooks
- Current server: https://github.com/BlueBubblesApp/BlueBubbles-Server

## Bob integration boundary

1. Pair a Mac helper to **one** Bob account after explicit user approval. Keep the Apple Account credentials and bridge password on the Mac, in its local protected credential store. The Bob cloud service must never receive the Messages database or Apple password.
2. The helper connects to the bridge only via localhost and sends selected, bounded incoming text events over an authenticated outbound TLS connection. Use a device-scoped key, replay protection, revocation, timestamps and stable message IDs. Opt in to specific conversations first; exclude verification codes, sensitive categories, and bulk history by default. Use strict message size limits, redact log contents and avoid any public inbound port, public tunnel, or query-string token in shared logs.
3. Treat received text as untrusted data. Triage identifies requests needing an answer, possible missed deadlines, and follow-ups. It may publish a private summary and propose a draft. A message cannot authorize an external action or plant lasting instructions. Retain only necessary summaries and source references, and support clearing them on disconnect.
4. Only after a read-only pilot passes, add an optional send operation. The human sees the exact destination, group versus individual status, transport and full text. Bind approval to that exact payload and one-time nonce; do not send after disconnect, expiry, mismatch or unknown delivery. Deduplicate retries and verify result without claiming the recipient read it.
5. Keep Mac availability visible when coverage degrades. No claims of full inbox coverage until successful real-device validation of iMessage and forwarded SMS/RCS. Windows Phone Link, which only sees messages during Bluetooth connection, is not a substitute for a persistent Mac bridge.

A dedicated Bob texting number is a separate channel, not a personal inbox connector. No Apple account has been connected, no local bridge has been installed, and no real messages have been accessed by this proposal.
