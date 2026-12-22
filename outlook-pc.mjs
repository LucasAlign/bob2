// Outlook on the person's own Windows computer (the classic desktop program), read through the Bob helper.
// Read only: Bob can search, read, and open an email there. It never sends, changes, moves, or deletes one.
// The person agrees on the computer itself, and the helper refuses to read anything until they have.

import { linkedId } from './mail-accounts.mjs';

export const outlookPc = 'outlook-pc';
export const outlookHelperVersion = 6;
export const readOnlyMessage = 'Bob can only read Outlook on your computer. To reply or make changes, open the email in Outlook.';

const reasons = {
  'mail-consent': 'Bob needs your OK to read Outlook on this computer. Connect Outlook on your computer again in Connections.',
  'mail-declined': 'Nobody pressed Yes on the computer, so Bob is not reading Outlook. You can try again any time.',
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

const words = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const refPattern = /^[A-Fa-f0-9]{16,1200}-[a-f0-9]{12}$/;

function cleanItem(row) {
  const date = Date.parse(row?.date);
  if (!refPattern.test(row?.ref ?? '')) return [];
  return [{ ref: row.ref, title: words(row.subject, 250) || '(No subject)', detail: words(row.from, 300), date: Number.isFinite(date) ? date : 0,
    snippet: words(row.snippet, 300), mailbox: words(row.mailbox, 254), unread: row.unread === true, starred: row.starred === true }];
}

// Checks what the helper sent back before Bob uses it.
export function helperAnswer(action, input) {
  if (input.error) return { error: helperProblem(input) };
  const mail = input.mail ?? {};
  if (action === 'mail-search') return { items: (Array.isArray(mail.items) ? mail.items : []).slice(0, 10).flatMap(cleanItem), partial: mail.partial === true };
  if (action === 'mail-read') {
    const { ref, title, snippet, detail, ...rest } = cleanItem({ ...mail, ref: '0'.repeat(16) + '-' + '0'.repeat(12) })[0];
    return { message: { ...rest, subject: title, from: detail, to: words(mail.to, 500),
      body: (typeof mail.body === 'string' ? mail.body : '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000) } };
  }
  if (action === 'mail-connect') {
    const addresses = (Array.isArray(input.addresses) ? input.addresses : []).slice(0, 10).map(value => words(value, 254).toLowerCase()).filter(value => /^[^\s@]+@[^\s@]+$/.test(value));
    return { addresses };
  }
  return { opened: input.opened === true };
}

// The same interface as the other mailboxes in mail-accounts.mjs. `ask` sends one job to the helper.
export function outlookPcBox(account, ask) {
  const refuse = async () => { throw plainProblem(readOnlyMessage); };
  return {
    async search(plan) {
      const asked = plan.terms?.length || plan.person || plan.since || plan.until || plan.sentByMe;
      const { items, partial } = await ask('mail-search', { mode: plan.inbox ? 'new' : asked ? 'search' : 'recent',
        terms: plan.terms ?? [], person: plan.person ?? '', sentByMe: plan.sentByMe === true, since: plan.since ?? null, until: plan.until ?? null });
      return Object.assign(items.map(({ ref, ...item }) => ({ id: linkedId(account.id, ref), ...item })),
        partial ? { note: 'There is a lot of email in Outlook, so Bob didn’t get through all of it. Adding a name or a date helps.' } : {});
    },
    async read(ref) {
      const { message } = await ask('mail-read', { ref });
      return { id: linkedId(account.id, ref), account: account.id, readOnly: true, messageId: '', references: '', ...message };
    },
    open: ref => ask('mail-open', { ref }),
    modify: refuse, draft: refuse, send: refuse,
  };
}
