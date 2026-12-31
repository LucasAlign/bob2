# Bob: a contact, not a dashboard

The first release focuses the experience on a continuous personal conversation. Bob's stapler avatar and red accent identify the product; mobile and desktop share the same interaction model.

## This change

- A compact contact header, distinct incoming and outgoing bubbles, a pinned composer and readable status indicators.
- Activity, Recent work and existing tools remain available behind the conversation.
- Existing photo input, speech recognition where supported, spoken replies, notifications, reviewable actions, memory, and account-specific history remain unchanged.
- An indicator appears only while the existing request handler is running; switching to a new turn hides the previous reply rather than showing stale content underneath.

## Next implementation phases

1. **Conversation timeline:** persist durable message IDs, attachments, timestamps, delivery and task status. Support targeted replies, copy, and message reactions with explicit semantics; synchronize across devices. Clearly distinguish a proposed action from a completed action.
2. **Activity:** connect background tasks and scheduled routines to a timeline of meaningful progress, blockers, approved actions and completion. Suppress routine or duplicate notifications.
3. **Voice and files:** introduce real conversational audio with interruption and transcription; improve file previews, retrieval and upload limits. Keep microphone, device and file permissions explicit.
4. **Messaging channels:** begin with a dedicated authorized texting transport, then evaluate a user-controlled device bridge separately if personal message inbox triage is needed. Never treat a messaging channel as permission to read someone's existing inbox. Require validation of recipient, exact draft and policy before outbound messages.
5. **Production:** carry the chat-first component system into the standalone multi-tenant backend and Collab pilot, with account isolation, usage metering, approval enforcement and integration tests. Keep the existing deployment intact until migration acceptance is verified.

No claim of feature parity is made: this change is a frontend improvement, not a new provider, live voice or SMS connector.

## Streamlined workspace follow-up

The same palette and contact identity now carry into work screens and sign-in. The main conversation has no visible Tools menu, quick links or Recent drawer. A single Bob avatar opens Connections, which provides an optional fallback tool menu. Each normal work view can be opened through an explicit chat request without losing history. Today's summaries use two columns on desktop, one on mobile. Existing account, data, approval, and workflow behavior stays in place.

**Proactive updates:** the person can explicitly opt in to read-only email and calendar monitoring in the conversation. Existing server alerts are persisted as account-scoped, deduplicated, dismissible chat messages even if device push is not available. Existing push-only users are unchanged; device push is separate. New alerts keep the same quiet hours, important-mail rules and calendar filtering, and never send or change anything on the user's behalf. In-chat notices expire, are limited to 200 retained records, and clear on opt-out, disconnect or forget-all. In-flight reads cannot restore notices after revocation. The normal app polls when visible and clicking an alert opens the existing view. The backend remains a periodic server, not a continuous agent that guarantees immediate delivery.
