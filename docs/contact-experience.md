# Bob: a contact, not a dashboard

The first release focuses the experience on a continuous personal conversation. Bob's stapler avatar and red accent identify the product; mobile and desktop share the same interaction model.

## This change

- A compact contact header, distinct incoming and outgoing bubbles, a pinned composer and readable status indicators.
- A direct Activity link, Recent drawer, and existing Tools menu keep work close without interrupting the conversation.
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

The same palette and contact identity now carry into work screens and sign-in. The Tools menu is organized by Your day, Work, and Your Bob; no routes were removed. Recent work is available on demand and remembers desktop preference. Today's daily summaries use two columns on desktop, one on mobile. All current account, data, approval, and workflow behavior stays in place.
