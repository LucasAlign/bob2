// Outlook on the person's own Windows computer (the classic desktop program), read through the Bob helper.
// Bob reads and changes the email and calendar there. Bob's own approval step comes before every change.
// The person agrees on the computer itself, and the helper refuses to read anything until they have.

import { linkedId, parseLinkedId } from './mail-accounts.mjs';

export const outlookPc = 'outlook-pc';
export const outlookHelperVersion = 6;
// The first helper that can change things and use the calendar.
export const outlookFullVersion = 8;
export const readOnlyMessage = 'Bob is only allowed to read email in Outlook on your computer. To let it do more, press “Use Outlook on my computer” in Connections and answer Yes there.';

const reasons = {
  'mail-consent': 'Bob needs your OK to read Outlook on this computer. Connect Outlook on your computer again in Connections.',
  'mail-declined': 'Nobody pressed Yes on the computer, so nothing was connected. You can try again any time.',
  'mail-readonly': readOnlyMessage,
  'mail-noarchive': 'Outlook has no Archive folder for this mailbox, so Bob left the email in your inbox.',
  'mail-recipient': 'Outlook didn’t accept that email address. Nothing was sent.',
  'mail-unsure': 'The Bob helper was interrupted, so Bob isn’t sure this went through. Look in Outlook before you try again.',
  'mail-meeting': 'Bob can’t make that change to a meeting with other people. Change it in Outlook, so everyone gets the update.',
  'mail-guests': 'This event has guests in Outlook who would be emailed, so nothing was changed. Refresh the calendar and try again.',
  'mail-invited': 'Somebody else organizes this event, so Bob can’t change it.',
  'mail-notinvited': 'This event isn’t an invitation, so there is nothing to answer.',
  'mail-folder': 'That folder isn’t there any more. Pick another one.',
  'mail-repeats': 'Bob couldn’t find that day of the repeating event. Change it in Outlook instead.',
  'mail-changed': 'The event changed in Outlook since you opened it. Refresh and try again.',
  'mail-gone': 'That email isn’t there any more. Search again to find it.',
  'outlook-missing': 'Bob couldn’t find the Outlook program on that computer. The “new Outlook” and Outlook in a web browser don’t work this way.',
  'outlook-closed': 'Bob couldn’t reach Outlook on your computer. Open Outlook there, then try again.',
  'outlook-empty': 'Outlook on that computer has no email account set up yet.',
  'outlook-blocked': 'Outlook on your computer refused to let Bob read the email. Try again, and if Outlook asks about a program accessing email, press Allow.',
  'outlook-unreachable': 'Windows couldn’t connect Bob to Outlook on that computer. Outlook may be stuck, or was opened with “Run as administrator”. Close Outlook, restart the computer, open Outlook the normal way, then try again.',
  'outlook-elevated': 'Outlook on that computer is running as administrator, so Windows keeps Bob out. Close Outlook. Right-click its icon, choose Properties, then Compatibility, and untick “Run this program as an administrator”. Open Outlook again, then try again.',
  'outlook-admin': 'The Bob helper is running as administrator, and Outlook won’t talk to it that way. Close its black window, press “Set up my computer” in Bob, and open the new file with a normal double-click.',
  'outlook-repair': 'Outlook isn’t fully set up in Windows on that computer. Open Outlook, then try again. If that doesn’t help, repair Office: Windows Settings, Apps, Microsoft Office, Modify, Quick Repair.',
  'outlook-busy': 'Outlook on your computer is busy, or a window in it is waiting for an answer. Click Outlook there, close any small windows, then try again.',
  'outlook-error': 'Something went wrong reading Outlook on your computer. No question is waiting there.',
};
const noAnswer = 'Outlook on your computer didn’t answer in time. On that computer, click Outlook in the taskbar and look for a small window waiting for an answer, then try again.';

// Errors marked `plain` are already in words for the person, so they are shown as they are.
export const plainProblem = message => Object.assign(new Error(message), { status: 409, plain: true });
// An unexpected failure includes what Windows said, so whoever helps the person can tell what happened.
export function helperProblem(input) {
  if (!input) return noAnswer;
  if (reasons[input.reason] && input.reason !== 'outlook-error') return reasons[input.reason];
  const detail = typeof input.detail === 'string' ? input.detail.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return reasons['outlook-error'] + (detail ? ' Windows said: ' + detail : '');
}

export const unsureProblem = Object.freeze({ message: 'Outlook on your computer didn’t answer, so Bob isn’t sure this went through. Look in Outlook before you try again.' });

const words = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const refPattern = /^[A-Fa-f0-9]{16,1200}-[a-f0-9]{12}$/;
const eventRefPattern = /^[A-Fa-f0-9]{16,1200}-[a-f0-9]{12}(?:-\d{12})?$/;

function cleanItem(row) {
  const date = Date.parse(row?.date);
  if (!refPattern.test(row?.ref ?? '')) return [];
  return [{ ref: row.ref, title: words(row.subject, 250) || '(No subject)', detail: words(row.from, 300), date: Number.isFinite(date) ? date : 0,
    snippet: words(row.snippet, 300), mailbox: words(row.mailbox, 254), unread: row.unread === true, starred: row.starred === true }];
}

function cleanEvent(row) {
  if (!eventRefPattern.test(row?.ref ?? '')) return [];
  const day = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') ? value : null;
  const time = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  const times = day(row.date) && day(row.endDate) ? { date: row.date, endDate: row.endDate } :
    time(row.dateTime) && time(row.endDateTime) ? { dateTime: time(row.dateTime), endDateTime: time(row.endDateTime) } : null;
  return times ? [{ ref: row.ref, version: words(row.version, 40), title: words(row.title, 180) || 'Untitled event', notes: words(row.notes, 4000),
    location: words(row.location, 300), color: 'sky', invited: row.invited === true,
    guests: (Array.isArray(row.guests) ? row.guests : []).slice(0, 100).map(guest => ({ email: words(guest?.email, 254).toLowerCase(), name: words(guest?.name, 120), response: words(guest?.response, 20) })),
    repeats: row.repeats === true, series: refPattern.test(row.series ?? '') ? row.series : '', editable: row.editable === true, removable: row.removable === true,
    ...(row.invited === true ? { organizer: words(row.organizer, 200), response: words(row.response, 20) } : {}), ...(row.free === true ? { free: true } : {}), ...times }] : [];
}

const broken = { error: 'Outlook on your computer sent an answer Bob couldn’t read. Look in Outlook before you try again.' };

// Checks what the helper sent back before Bob uses it.
export function helperAnswer(action, input) {
  if (input.error) return { error: helperProblem(input) };
  const mail = input.mail ?? {};
  if (action === 'mail-search') return { items: (Array.isArray(mail.items) ? mail.items : []).slice(0, 10).flatMap(cleanItem), partial: mail.partial === true };
  if (action === 'mail-peek') return { items: (Array.isArray(mail.items) ? mail.items : []).slice(0, 20).flatMap(cleanItem) };
  if (action === 'mail-read') {
    const { ref, title, snippet, detail, ...rest } = cleanItem({ ...mail, ref: '0'.repeat(16) + '-' + '0'.repeat(12) })[0];
    return { message: { ...rest, subject: title, from: detail, to: words(mail.to, 500), cc: words(mail.cc, 500), inInbox: mail.inInbox === true,
      body: (typeof mail.body === 'string' ? mail.body : '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000) } };
  }
  if (action === 'mail-connect') {
    const addresses = (Array.isArray(input.addresses) ? input.addresses : []).slice(0, 10).map(value => words(value, 254).toLowerCase()).filter(value => /^[^\s@]+@[^\s@]+$/.test(value));
    return { addresses };
  }
  if (action === 'mail-calendar') return { events: (Array.isArray(mail.events) ? mail.events : []).slice(0, 300).flatMap(cleanEvent), partial: mail.partial === true };
  if (['mail-modify', 'mail-trash', 'mail-restore', 'mail-move'].includes(action)) {
    return refPattern.test(mail.ref ?? '') ? { message: { ref: mail.ref, unread: mail.unread === true, starred: mail.starred === true, inInbox: mail.inInbox === true, ...(refPattern.test(mail.back ?? '') ? { back: mail.back } : {}) } } : broken;
  }
  if (action === 'mail-draft') return refPattern.test(mail.ref ?? '') ? { ref: mail.ref } : broken;
  if (action === 'mail-folders') return { folders: (Array.isArray(mail.folders) ? mail.folders : []).slice(0, 200).filter(row => refPattern.test(row?.ref ?? '')).map(row => ({ ref: row.ref, name: words(row.name, 200) })) };
  if (action === 'mail-event-answer') return mail.sent === true ? { sent: true } : broken;
  if (action === 'mail-send') return mail.sent === true ? { sent: true, waiting: mail.waiting === true } : broken;
  if (action === 'mail-event-save' || action === 'mail-event-get') {
    const [event] = cleanEvent(mail.event);
    return event ? { event } : broken;
  }
  if (action === 'mail-event-delete') return mail.deleted === true ? { deleted: true } : broken;
  return { opened: input.opened === true };
}

// Everything that changes something in Outlook. Needs the newer helper and the person's Yes to the wider question.
export const outlookChanges = new Set(['mail-modify', 'mail-trash', 'mail-restore', 'mail-draft', 'mail-send', 'mail-event-save', 'mail-event-delete', 'mail-move', 'mail-event-answer']);
// What the older, read-only helper can still do.
export const outlookBasics = new Set(['mail-search', 'mail-read', 'mail-open', 'mail-forget']);

// The same interface as the other mailboxes in mail-accounts.mjs, plus the calendar. `ask` sends one job to the helper.
// The methods that change something expect that the person has already approved that exact change in Bob.
export function outlookPcBox(account, ask) {
  const canWrite = account.secret?.write === true;
  const change = (action, input) => {
    if (!canWrite) return Promise.reject(plainProblem(readOnlyMessage));
    return ask(action, input);
  };
  const id = ref => linkedId(account.id, ref);
  const moved = ({ message: { ref, back, ...state } }) => ({ id: id(ref), ...state, ...(back ? { back: id(back) } : {}) });
  const event = ({ ref, series, ...row }) => ({ id: id(ref), calendar: account.email, account: account.id, ...row, ...(series ? { series: id(series) } : {}) });
  const message = ({ recipient, cc = [], bcc = [], subject, body, replyTo }) => ({ recipient, cc, bcc, subject, body, replyTo, mailbox: account.email });
  const refOf = value => value ? parseLinkedId(value)?.ref : undefined;
  return {
    canWrite,
    async search(plan) {
      const asked = plan.terms?.length || plan.person || plan.since || plan.until || plan.sentByMe;
      const { items, partial } = await ask('mail-search', { mode: plan.inbox ? 'new' : asked ? 'search' : 'recent',
        terms: plan.terms ?? [], person: plan.person ?? '', sentByMe: plan.sentByMe === true, since: plan.since ?? null, until: plan.until ?? null });
      return Object.assign(items.map(({ ref, ...item }) => ({ id: id(ref), ...item })),
        partial ? { note: 'There is a lot of email in Outlook, so Bob didn’t get through all of it. Adding a name or a date helps.' } : {});
    },
    async read(ref) {
      const { message } = await ask('mail-read', { ref });
      return { id: id(ref), account: account.id, readOnly: !canWrite, onComputer: true, messageId: '', references: '', ...message };
    },
    async peek(refs) {
      return (await ask('mail-peek', { refs })).items.map(({ ref, title, detail, date }) => ({ id: id(ref), title, detail, date }));
    },
    open: ref => ask('mail-open', { ref }),
    modify: (ref, add, remove) => change('mail-modify', { ref, add, remove }).then(moved),
    // Moves to Deleted Items; nothing is erased. restore() puts it back where it was.
    trash: ref => change('mail-trash', { ref }).then(moved),
    restore: ref => change('mail-restore', { ref }).then(moved),
    async folders() {
      if (!canWrite) throw plainProblem(readOnlyMessage);
      return (await ask('mail-folders', {})).folders.map(row => ({ id: id(row.ref), name: row.name }));
    },
    // `folder` is one of folders(), 'inbox', or 'spam'. `back` in the answer is the folder it came from.
    move: (ref, folder) => change('mail-move', { ref, folder: ['inbox', 'spam'].includes(folder) ? folder : refOf(folder) }).then(moved),
    draft: input => change('mail-draft', message(input)).then(result => id(result.ref)),
    send: (input, draftId) => change('mail-send', { ...message(input), draft: refOf(draftId) })
      .then(result => result.waiting ? { note: 'It’s in the Outbox in Outlook on your computer and goes out once Outlook is online.' } : {}),
    // Reading the calendar needs the wider Yes too, so there is none before that.
    calendar: canWrite ? {
      // Everything between two times (milliseconds).
      async events({ start, end }) {
        const { events, partial } = await ask('mail-calendar', { start: new Date(start).toISOString(), end: new Date(end).toISOString() });
        return Object.assign(events.map(event), partial ? { note: 'There are more events in Outlook than Bob can show at once.' } : {});
      },
      async get(ref) {
        return event((await ask('mail-event-get', { ref })).event);
      },
      // `input` is Bob's usual event. With an id (the ref on its own), it changes that event, and only that day of a
      // repeating one. Guests are only emailed with `notify`, which stands for the person's approval. Without it,
      // the helper refuses to change an event that has guests.
      save(input, { move = false } = {}) {
        const { title, notes, location, date, endDate, dateTime, endDateTime, version, guests, notify } = input;
        return change('mail-event-save', { move, mailbox: account.email,
          event: { ref: input.id || undefined, version, notify: notify === true, guests: guests?.map(guest => guest.email ?? guest), title, notes, location, date, endDate, dateTime, endDateTime } }).then(result => event(result.event));
      },
      // The ref of a series deletes every date of it.
      remove: (ref, version, { notify = false } = {}) => change('mail-event-delete', { ref, version, notify }).then(() => ({ removed: true })),
      // 'accepted', 'tentative', or 'declined'. Emails the organizer. Once that is done, failing to read the event
      // again is not a problem to report.
      async respond(ref, answer) {
        await change('mail-event-answer', { ref, answer });
        return answer === 'declined' ? null : this.get(ref).catch(() => null);
      },
    } : undefined,
  };
}
