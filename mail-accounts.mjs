// Email accounts that aren't Gmail: Outlook/Hotmail (Microsoft sign-in) and any IMAP mailbox
// (Yahoo, iCloud, AOL, and others) with an app password. Each person's accounts live in their own
// database, with passwords and tokens sealed by the server secret.
//
// Every message id Bob hands to the browser looks like  x_<account>_<encoded ref>  so it can be
// routed back to the right mailbox. Sending always goes through the same reviewed Send step as Gmail.

import { randomBytes } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';

export const imapProviders = {
  yahoo: { name: 'Yahoo Mail', imap: ['imap.mail.yahoo.com', 993], smtp: ['smtp.mail.yahoo.com', 465], domains: ['yahoo.', 'ymail.com', 'rocketmail.com'] },
  icloud: { name: 'iCloud Mail', imap: ['imap.mail.me.com', 993], smtp: ['smtp.mail.me.com', 587], domains: ['icloud.com', 'me.com', 'mac.com'] },
  aol: { name: 'AOL Mail', imap: ['imap.aol.com', 993], smtp: ['smtp.aol.com', 465], domains: ['aol.com'] },
  other: { name: 'Email', imap: null, smtp: null, domains: [] },
};

export const microsoftConfigured = Boolean(process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET);
const mailOnlyScopes = 'offline_access User.Read Mail.ReadWrite Mail.Send';
const microsoftScopes = mailOnlyScopes + ' Calendars.ReadWrite';
// Accounts connected before Bob asked for the calendar keep working for email until they are connected again.
export const hasOutlookCalendar = account => /Calendars\.ReadWrite/i.test(account.secret.scope ?? '');
const graph = 'https://graph.microsoft.com/v1.0';

const fail = (status, message) => Object.assign(new Error(message), { status });
export const b64 = value => Buffer.from(String(value)).toString('base64url');
export const unb64 = value => Buffer.from(String(value), 'base64url').toString('utf8');
const hostPattern = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function privateHost(host) {
  if (/(^|\.)(localhost|local|internal|lan|home|corp)$/.test(host)) return true;
  const ip = host.split('.').map(Number);
  if (ip.length !== 4 || ip.some(part => !Number.isInteger(part) || part > 255)) return false;
  return ip[0] === 10 || ip[0] === 127 || ip[0] === 0 || (ip[0] === 169 && ip[1] === 254) ||
    (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127);
}

export const linkedId = (account, ref) => 'x_' + account + '_' + ref;
export function parseLinkedId(id) {
  const match = /^x_([a-f0-9]{16})_([\w-]{1,1400})$/.exec(String(id ?? ''));
  return match ? { account: match[1], ref: match[2] } : null;
}

// ---------- Storage ----------

export function mailAccounts(db, { seal, open }) {
  db.exec(`CREATE TABLE IF NOT EXISTS mail_accounts (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, email TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL)`);
  const row = record => ({ id: record.id, provider: record.provider, email: record.email, secret: open(record.data) });
  return {
    list: () => db.prepare('SELECT * FROM mail_accounts ORDER BY created').all().flatMap(record => {
      try { return [row(record)]; } catch { return []; }
    }),
    get(id) {
      const record = db.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(id);
      return record ? row(record) : null;
    },
    save(provider, email, secret, id = randomBytes(8).toString('hex')) {
      db.prepare(`INSERT INTO mail_accounts VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, data = excluded.data, email = excluded.email`).run(id, provider, email, seal(secret), Date.now());
      return id;
    },
    remove: id => db.prepare('DELETE FROM mail_accounts WHERE id = ?').run(id).changes > 0,
    findByEmail: email => db.prepare('SELECT id FROM mail_accounts WHERE email = ?').get(email)?.id ?? null,
  };
}

// ---------- IMAP (Yahoo, iCloud, AOL, other) ----------

export function imapSettings(provider, input) {
  const preset = imapProviders[provider];
  if (!preset) throw fail(400, 'Choose your email provider.');
  const email = String(input.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email)) throw fail(400, 'Type your full email address.');
  const password = String(input.password ?? '').replace(/\s+/g, '');
  if (password.length < 4 || password.length > 200) throw fail(400, 'Paste the app password.');
  const imapHost = preset.imap?.[0] ?? String(input.imapHost ?? '').trim().toLowerCase();
  const smtpHost = preset.smtp?.[0] ?? String(input.smtpHost ?? '').trim().toLowerCase();
  if (!hostPattern.test(imapHost) || !hostPattern.test(smtpHost)) throw fail(400, 'Type the incoming and outgoing mail server names from your email provider.');
  // Mail servers are on the internet; don't let a typed name point Bob at its own machine or private network.
  if ([imapHost, smtpHost].some(privateHost)) throw fail(400, 'That mail server address isn’t allowed. Use the server names from your email provider.');
  const port = (value, fallback) => Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) < 65536 ? Number(value) : fallback;
  return {
    email,
    secret: {
      user: email, password, imapHost, smtpHost,
      imapPort: preset.imap?.[1] ?? port(input.imapPort, 993),
      smtpPort: preset.smtp?.[1] ?? port(input.smtpPort, 465),
    },
  };
}

function imapClient(secret) {
  return new ImapFlow({
    host: secret.imapHost, port: secret.imapPort, secure: secret.imapPort === 993,
    auth: { user: secret.user, pass: secret.password }, logger: false,
    socketTimeout: 20000, connectionTimeout: 12000, greetingTimeout: 12000,
  });
}

async function withImap(secret, work) {
  const client = imapClient(secret);
  try {
    await client.connect();
  } catch (error) {
    if (error.authenticationFailed || /auth/i.test(error.responseText ?? error.message ?? '')) {
      throw fail(401, 'The email address or app password was not accepted.');
    }
    throw fail(502, 'Bob could not reach that email server.');
  }
  try { return await work(client); }
  finally { await client.logout().catch(() => client.close()); }
}

export const verifyImap = secret => withImap(secret, async () => true);

async function specialFolder(client, use) {
  const folders = await client.list();
  return folders.find(folder => folder.specialUse === use)?.path ?? null;
}

// Turns the assistant's Gmail-style query ("from:alex roof newer_than:7d") into the same plan Find uses,
// so other mailboxes can search for it too.
export function planFromQuery(query, now = Date.now()) {
  // Gmail itself understands the query as it is.
  const plan = { terms: [], person: '', since: null, until: null, sentByMe: false, query: String(query ?? '') };
  const day = value => { const time = Date.parse(value.replaceAll('/', '-')); return Number.isFinite(time) ? new Date(time).toISOString() : null; };
  for (const [, minus, key, quoted, group, word] of String(query ?? '').matchAll(/(-)?(?:(\w+):)?(?:"([^"]*)"|[({]([^)}]*)[)}]|([^\s"(){}]+))/g)) {
    const value = (quoted ?? group ?? word ?? '').trim();
    if (minus || !value || (!key && /^(?:or|and)$/i.test(value))) continue;
    const name = key?.toLowerCase();
    if (!name || name === 'subject') plan.terms.push(...value.split(/\s+/).filter(part => part.length > 2 && !part.includes(':')));
    else if (name === 'from') plan.person = value;
    else if (name === 'to') { if (value !== 'me') { plan.person = value; plan.sentByMe = true; } }
    else if (name === 'after' || name === 'newer') plan.since = day(value);
    else if (name === 'before' || name === 'older') plan.until = day(value);
    else if (name === 'in' && value === 'sent') plan.sentByMe = true;
    else if (name === 'newer_than') {
      const [, count, unit] = /^(\d{1,4})([dmy])$/.exec(value) ?? [];
      if (count) plan.since = new Date(now - count * { d: 1, m: 30, y: 365 }[unit] * 86400000).toISOString();
    }
  }
  return plan;
}

// "What's new": unread or starred, like Gmail's inbox check.
const needsLook = item => item.unread || item.starred;
const nothingAsked = plan => !plan.terms?.length && !plan.person && !plan.since && !plan.until;

// Builds an IMAP search from Bob's find plan: any of the words in subject, sender, or body, within the dates.
export function imapCriteria(plan) {
  const criteria = {};
  if (plan.since) criteria.since = new Date(plan.since);
  if (plan.until) criteria.before = new Date(plan.until);
  const words = [...(plan.terms ?? []), ...(plan.person ? [plan.person] : [])].filter(Boolean).slice(0, 4);
  if (words.length) criteria.or = words.flatMap(word => [{ subject: word }, { [plan.sentByMe ? 'to' : 'from']: word }, { body: word }]);
  if (!Object.keys(criteria).length) criteria.all = true;
  return criteria;
}

const flagState = flags => ({ unread: !flags.has('\\Seen'), starred: flags.has('\\Flagged') });

async function imapSearch(account, plan) {
  return withImap(account.secret, async client => {
    const inboxOnly = plan.inbox || (nothingAsked(plan) && !plan.sentByMe);
    const boxes = plan.sentByMe ? [] : ['INBOX'];
    const extra = inboxOnly ? null : await specialFolder(client, plan.sentByMe ? '\\Sent' : '\\Archive');
    if (extra) boxes.push(extra);
    const items = [];
    for (const box of boxes) {
      const lock = await client.getMailboxLock(box, { readOnly: true });
      try {
        const uids = (await client.search(imapCriteria(plan), { uid: true }) || []).sort((a, b) => b - a).slice(0, plan.inbox ? 40 : 8);
        if (!uids.length) continue;
        for await (const message of client.fetch(uids, { envelope: true, flags: true, internalDate: true }, { uid: true })) {
          const from = message.envelope?.from?.[0];
          items.push({
            id: linkedId(account.id, b64(box) + '_' + message.uid),
            title: (message.envelope?.subject || '(No subject)').slice(0, 250),
            detail: from ? (from.name ? from.name + ' <' + from.address + '>' : from.address) : '',
            date: Date.parse(message.envelope?.date ?? message.internalDate) || 0,
            snippet: '', mailbox: account.email, ...flagState(message.flags ?? new Set()),
          });
        }
      } finally { lock.release(); }
    }
    return items.filter(item => !plan.inbox || needsLook(item)).sort((a, b) => b.date - a.date).slice(0, 8);
  });
}

function imapRef(ref) {
  const match = /^([\w-]+)_(\d{1,10})$/.exec(ref);
  if (!match) throw fail(400, 'Choose an email.');
  return { box: unb64(match[1]), uid: Number(match[2]) };
}

const attached = parsed => (parsed.attachments ?? []).filter(file => !file.related);

async function imapAttachment(account, ref, file) {
  const { box, uid } = imapRef(ref);
  return withImap(account.secret, async client => {
    const lock = await client.getMailboxLock(box, { readOnly: true });
    try {
      const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
      const found = message && attached(await simpleParser(message.source))[Number(file)];
      if (!found) throw fail(404, 'That file is no longer there.');
      return { name: found.filename || 'File', type: found.contentType, content: found.content };
    } finally { lock.release(); }
  });
}

// Subject, sender, and date of several emails, over one connection.
async function imapPeek(account, refs) {
  return withImap(account.secret, async client => {
    const rows = [];
    for (const ref of refs) {
      const { box, uid } = imapRef(ref);
      const lock = await client.getMailboxLock(box, { readOnly: true });
      try {
        const message = await client.fetchOne(String(uid), { envelope: true, internalDate: true }, { uid: true });
        if (!message) throw fail(404, 'That email is no longer there.');
        const from = message.envelope?.from?.[0];
        rows.push({ id: linkedId(account.id, ref), title: (message.envelope?.subject || '(No subject)').slice(0, 250),
          detail: from ? (from.name ? from.name + ' <' + from.address + '>' : from.address) : '', date: Date.parse(message.envelope?.date ?? message.internalDate) || 0 });
      } finally { lock.release(); }
    }
    return rows;
  });
}

const imapPlaces = { inbox: 'INBOX', spam: '\\Junk', trash: '\\Trash' };
async function imapMove(account, ref, folder) {
  const { box, uid } = imapRef(ref);
  return withImap(account.secret, async client => {
    const place = imapPlaces[folder];
    const target = !place ? unb64(folder) : place === 'INBOX' ? place : await specialFolder(client, place);
    if (!target) throw fail(409, folder === 'trash' ? 'This mailbox has no Trash folder, so Bob left the email where it is.' : 'This mailbox has no spam folder, so Bob left the email where it is.');
    if (target === box) return { id: linkedId(account.id, ref), back: b64(box) };
    const lock = await client.getMailboxLock(box);
    try {
      const moved = await client.messageMove(String(uid), target, { uid: true });
      if (!moved) throw fail(502, 'The email was not moved.');
      const newUid = moved.uidMap?.get(uid);
      // Without its new number the email is safe in the folder, but Bob can't offer Undo.
      return newUid ? { id: linkedId(account.id, b64(target) + '_' + newUid), back: b64(box) } : { id: null };
    } finally { lock.release(); }
  });
}

const imapFolders = account => withImap(account.secret, async client => (await client.list())
  .filter(folder => !folder.specialUse && folder.path !== 'INBOX' && !folder.flags?.has('\\Noselect')).slice(0, 200)
  .map(folder => ({ id: b64(folder.path), name: folder.path })));

async function imapRead(account, ref) {
  const { box, uid } = imapRef(ref);
  return withImap(account.secret, async client => {
    const lock = await client.getMailboxLock(box, { readOnly: true });
    try {
      const message = await client.fetchOne(String(uid), { source: true, flags: true, uid: true }, { uid: true });
      if (!message) throw fail(404, 'That email is no longer there.');
      const parsed = await simpleParser(message.source);
      return {
        id: linkedId(account.id, ref), threadId: undefined, mailbox: account.email, account: account.id,
        subject: (parsed.subject || '(No subject)').slice(0, 300),
        from: (parsed.from?.text || '').slice(0, 300), to: (parsed.to?.text || '').slice(0, 2000), cc: (parsed.cc?.text || '').slice(0, 2000),
        attachments: attached(parsed).slice(0, 30).map(({ filename, contentType, size }, index) => ({ ref: String(index), name: (filename || 'File').slice(0, 200), type: contentType, size })),
        date: parsed.date?.getTime() || 0,
        messageId: (parsed.messageId || '').replace(/[\r\n]/g, '').slice(0, 500),
        references: [].concat(parsed.references ?? []).join(' ').replace(/[\r\n]/g, ' ').slice(0, 2000),
        body: (parsed.text || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000),
        inInbox: box === 'INBOX', ...flagState(message.flags ?? new Set()),
      };
    } finally { lock.release(); }
  });
}

async function imapModify(account, ref, add, remove) {
  const { box, uid } = imapRef(ref);
  return withImap(account.secret, async client => {
    let currentBox = box;
    let currentUid = uid;
    const lock = await client.getMailboxLock(box);
    try {
      const set = async (flag, on) => on ? client.messageFlagsAdd(String(uid), [flag], { uid: true }) : client.messageFlagsRemove(String(uid), [flag], { uid: true });
      if (add.includes('STARRED')) await set('\\Flagged', true);
      if (remove.includes('STARRED')) await set('\\Flagged', false);
      if (add.includes('UNREAD')) await set('\\Seen', false);
      if (remove.includes('UNREAD')) await set('\\Seen', true);
      const target = remove.includes('INBOX') && box === 'INBOX' ? await specialFolder(client, '\\Archive')
        : add.includes('INBOX') && box !== 'INBOX' ? 'INBOX' : null;
      if ((remove.includes('INBOX') || add.includes('INBOX')) && !target && box === 'INBOX' && remove.includes('INBOX')) {
        throw fail(409, 'This mailbox has no Archive folder, so Bob left the email in your inbox.');
      }
      if (target) {
        const moved = await client.messageMove(String(uid), target, { uid: true });
        const newUid = moved?.uidMap?.get(uid);
        if (!newUid) throw fail(502, 'The email moved, but Bob lost track of it. Search again to find it.');
        currentBox = target;
        currentUid = newUid;
      }
    } finally { lock.release(); }
    const lock2 = await client.getMailboxLock(currentBox, { readOnly: true });
    try {
      const message = await client.fetchOne(String(currentUid), { flags: true }, { uid: true });
      return { id: linkedId(account.id, b64(currentBox) + '_' + currentUid), inInbox: currentBox === 'INBOX', ...flagState(message?.flags ?? new Set()) };
    } finally { lock2.release(); }
  });
}

const mailOptions = (account, { recipient, cc, bcc, subject, body, inReplyTo, references, messageId, files = [] }) => ({
  from: account.email, to: recipient, cc, bcc, subject, text: body, ...(messageId ? { messageId } : {}),
  ...(inReplyTo ? { inReplyTo, references: references || inReplyTo } : {}),
  ...(files.length ? { attachments: files.map(({ name, type, content }) => ({ filename: name, contentType: type, content })) } : {}),
});

async function imapDraft(account, message) {
  const composed = new MailComposer(mailOptions(account, message)).compile();
  composed.keepBcc = true;
  const raw = await composed.build();
  return withImap(account.secret, async client => {
    const drafts = await specialFolder(client, '\\Drafts') ?? 'Drafts';
    const result = await client.append(drafts, raw, ['\\Draft', '\\Seen']);
    return linkedId(account.id, b64(drafts) + '_' + (result?.uid ?? 0));
  });
}

// Some providers keep a copy of what goes out and some leave that to the mail program.
async function keepSentCopy(account, message) {
  const composed = new MailComposer(mailOptions(account, message)).compile();
  composed.keepBcc = true;
  const raw = await composed.build();
  await withImap(account.secret, async client => {
    const sent = await specialFolder(client, '\\Sent');
    if (!sent) return;
    const lock = await client.getMailboxLock(sent);
    try {
      const there = await client.search({ header: { 'message-id': message.messageId } }, { uid: true });
      if (!there?.length) await client.append(sent, raw, ['\\Seen']);
    } finally { lock.release(); }
  });
}

async function imapSend(account, message) {
  message = { ...message, messageId: '<' + randomBytes(16).toString('hex') + '@' + account.email.split('@')[1] + '>' };
  const transport = nodemailer.createTransport({
    host: account.secret.smtpHost, port: account.secret.smtpPort, secure: account.secret.smtpPort === 465,
    auth: { user: account.secret.user, pass: account.secret.password },
    connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: message.files?.length ? 120000 : 20000,
  });
  try { await transport.sendMail(mailOptions(account, message)); }
  catch (error) {
    if (error.code === 'EAUTH') throw fail(401, 'The email server did not accept the app password.');
    if (error.code === 'EMESSAGE' || error.responseCode === 552) {
      throw Object.assign(fail(413, 'Your email account doesn’t take files that big. Nothing was sent. Try fewer or smaller files.'), { plain: true });
    }
    // Refused outright, or never reached: nothing went out. Anything else (such as a timeout) is uncertain.
    if (error.responseCode || ['ECONNECTION', 'EDNS', 'ETLS'].includes(error.code)) throw fail(502, 'The email server did not send the message.');
    throw fail(504, 'The email server did not confirm the message.');
  }
  // The email is out. A missing copy in Sent must not look like a failed send.
  await keepSentCopy(account, message).catch(error => console.error('Sent copy:', error.message));
}

// ---------- Microsoft (Outlook, Hotmail, Live, Microsoft 365) ----------

export function microsoftAuthorizationUrl(origin, state, challenge) {
  const url = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  url.search = new URLSearchParams({
    client_id: process.env.MICROSOFT_CLIENT_ID, response_type: 'code', redirect_uri: origin + '/auth/microsoft/callback',
    scope: microsoftScopes, state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  });
  return url.href;
}

async function microsoftToken(params) {
  const response = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST', signal: AbortSignal.timeout(12000),
    body: new URLSearchParams({ client_id: process.env.MICROSOFT_CLIENT_ID, client_secret: process.env.MICROSOFT_CLIENT_SECRET, ...params }),
  });
  const result = await response.json().catch(() => ({}));
  // A busy or failing Microsoft server is not the same as a sign-in that has ended.
  if (response.status >= 500 || response.status === 429) throw fail(502, 'Microsoft did not answer.');
  if (!response.ok || !result.access_token) throw fail(401, 'Microsoft sign-in did not finish.');
  return { access: result.access_token, expires: Date.now() + Number(result.expires_in) * 1000, refresh: result.refresh_token, scope: result.scope || params.scope };
}

export async function microsoftExchange(origin, code, verifier) {
  const token = await microsoftToken({ grant_type: 'authorization_code', scope: microsoftScopes, code, redirect_uri: origin + '/auth/microsoft/callback', code_verifier: verifier });
  const me = await graphRequest(token.access, '/me?$select=mail,userPrincipalName');
  return { email: String(me.mail || me.userPrincipalName || '').toLowerCase(), secret: token };
}

export async function graphRequest(access, path, { method = 'GET', body, headers = {}, raw = false, timeout = raw ? 60000 : 15000 } = {}) {
  const response = await fetch(graph + path, {
    method, signal: AbortSignal.timeout(timeout),
    headers: { Authorization: 'Bearer ' + access, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw Object.assign(fail(response.status === 401 ? 401 : 502, 'Outlook did not answer.'), { answer: response.status });
  if (raw) return Buffer.from(await response.arrayBuffer());
  return response.status === 202 || response.status === 204 ? {} : response.json();
}

// Refreshes the Outlook token when needed; `save` stores the new one in the person's database.
export async function graphAccess(account, save) {
  if (account.secret.expires > Date.now() + 60000) return account.secret.access;
  const token = await microsoftToken({ grant_type: 'refresh_token', refresh_token: account.secret.refresh,
    // Asking for more than the person agreed to would end the sign-in.
    scope: hasOutlookCalendar(account) ? microsoftScopes : mailOnlyScopes });
  account.secret = { ...token, refresh: token.refresh || account.secret.refresh };
  save(account);
  return account.secret.access;
}

const graphFields = 'id,subject,from,receivedDateTime,bodyPreview,isRead,flag,webLink,isDraft,parentFolderId';
const graphItem = (account, message) => ({
  id: linkedId(account.id, b64(message.id)),
  title: (message.subject || '(No subject)').slice(0, 250),
  detail: message.from?.emailAddress ? (message.from.emailAddress.name ? message.from.emailAddress.name + ' <' + message.from.emailAddress.address + '>' : message.from.emailAddress.address) : '',
  date: Date.parse(message.receivedDateTime) || 0, snippet: (message.bodyPreview || '').slice(0, 300),
  unread: message.isRead === false, starred: message.flag?.flagStatus === 'flagged', url: message.webLink, mailbox: account.email,
});

// Junk and deleted email is left out, as in Gmail, so a scam in the junk folder is never offered as a match.
async function graphHiddenFolders(access) {
  const folders = await Promise.all(['junkemail', 'deleteditems'].map(name =>
    graphRequest(access, '/me/mailFolders/' + name + '?$select=id').then(folder => folder.id, () => null)));
  return new Set(folders.filter(Boolean));
}

// The Outlook search for a find plan: its folder, words, and dates.
export function graphQuery(plan) {
  const folder = plan.sentByMe ? '/me/mailFolders/sentitems/messages' : plan.inbox || nothingAsked(plan) ? '/me/mailFolders/inbox/messages' : '/me/messages';
  const params = new URLSearchParams({ $top: '50', $select: graphFields });
  const tidy = word => word.replace(/["\\():<>=*]/g, ' ').trim();
  const words = (plan.terms ?? []).map(tidy).filter(Boolean).slice(0, 4);
  const person = tidy(plan.person ?? '');
  const who = person && (plan.sentByMe ? 'to:' : 'from:') + (/\s/.test(person) ? '(' + person + ')' : person);
  if (words.length || who) {
    // Whole days with a day to spare on each side; graphSearch then applies the exact times.
    const day = (value, shift) => new Date(Date.parse(value) + shift * 86400000).toISOString().slice(0, 10);
    const dates = [plan.since && 'received>=' + day(plan.since, -1), plan.until && 'received<=' + day(plan.until, 1)].filter(Boolean);
    params.set('$search', '"' + ['(' + [...words, who].filter(Boolean).join(' OR ') + ')', ...dates].join(' AND ') + '"');
  } else {
    // Microsoft refuses $search together with $filter or $orderby, so these are only for searches without words.
    const dates = [plan.since && 'receivedDateTime ge ' + new Date(plan.since).toISOString(), plan.until && 'receivedDateTime lt ' + new Date(plan.until).toISOString()].filter(Boolean);
    if (dates.length) params.set('$filter', dates.join(' and '));
    params.set('$orderby', 'receivedDateTime desc');
  }
  return folder + '?' + params;
}

async function graphSearch(account, plan, save) {
  const access = await graphAccess(account, save);
  const [{ value = [] }, hidden] = await Promise.all([graphRequest(access, graphQuery(plan)), graphHiddenFolders(access)]);
  const since = plan.since ? Date.parse(plan.since) : 0;
  const until = plan.until ? Date.parse(plan.until) : Infinity;
  return value.filter(message => !message.isDraft && !hidden.has(message.parentFolderId)).map(message => graphItem(account, message))
    .filter(item => item.date >= since && item.date < until && (!plan.inbox || needsLook(item)))
    .sort((a, b) => b.date - a.date).slice(0, 8);
}

async function graphRead(account, ref, save) {
  const access = await graphAccess(account, save);
  const message = await graphRequest(access, '/me/messages/' + encodeURIComponent(unb64(ref)) +
    '?$select=' + graphFields + ',toRecipients,ccRecipients,hasAttachments,body,internetMessageId', { headers: { Prefer: 'outlook.body-content-type="text"' } });
  const inbox = await graphRequest(access, '/me/mailFolders/inbox?$select=id');
  const files = message.hasAttachments ? (await graphRequest(access, '/me/messages/' + encodeURIComponent(unb64(ref)) + '/attachments?$select=id,name,contentType,size,isInline')).value ?? [] : [];
  const addresses = rows => (rows ?? []).map(row => row.emailAddress?.address).filter(Boolean).join(', ').slice(0, 2000);
  const item = graphItem(account, message);
  return {
    id: item.id, threadId: undefined, mailbox: account.email, account: account.id, subject: item.title, from: item.detail,
    to: addresses(message.toRecipients), cc: addresses(message.ccRecipients),
    attachments: files.filter(file => !file.isInline).slice(0, 30).map(file => ({ ref: b64(file.id), name: String(file.name ?? 'File').slice(0, 200), type: file.contentType, size: file.size ?? 0 })),
    date: item.date, messageId: (message.internetMessageId || '').slice(0, 500), references: '',
    body: String(message.body?.content ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000),
    unread: item.unread, starred: item.starred, inInbox: message.parentFolderId === inbox.id, url: item.url,
  };
}

async function graphModify(account, ref, add, remove, save) {
  const access = await graphAccess(account, save);
  let id = unb64(ref);
  const patch = {};
  if (add.includes('UNREAD')) patch.isRead = false;
  if (remove.includes('UNREAD')) patch.isRead = true;
  if (add.includes('STARRED')) patch.flag = { flagStatus: 'flagged' };
  if (remove.includes('STARRED')) patch.flag = { flagStatus: 'notFlagged' };
  if (Object.keys(patch).length) await graphRequest(access, '/me/messages/' + encodeURIComponent(id), { method: 'PATCH', body: patch });
  if (remove.includes('INBOX') || add.includes('INBOX')) {
    const moved = await graphRequest(access, '/me/messages/' + encodeURIComponent(id) + '/move', { method: 'POST', body: { destinationId: add.includes('INBOX') ? 'inbox' : 'archive' } });
    id = moved.id;
  }
  const message = await graphRequest(access, '/me/messages/' + encodeURIComponent(id) + '?$select=isRead,flag,parentFolderId');
  const inbox = await graphRequest(access, '/me/mailFolders/inbox?$select=id');
  return { id: linkedId(account.id, b64(id)), unread: message.isRead === false, starred: message.flag?.flagStatus === 'flagged', inInbox: message.parentFolderId === inbox.id };
}

// Moves an email to a folder and says where it was, for Undo.
async function graphMove(account, ref, folder, save) {
  const access = await graphAccess(account, save);
  const path = '/me/messages/' + encodeURIComponent(unb64(ref));
  const { parentFolderId } = await graphRequest(access, path + '?$select=parentFolderId');
  const moved = await graphRequest(access, path + '/move', { method: 'POST', body: { destinationId: folder } });
  return { id: linkedId(account.id, b64(moved.id)), back: b64(parentFolderId) };
}

async function graphFolders(account, save) {
  const access = await graphAccess(account, save);
  const [{ value = [] }, ...known] = await Promise.all([
    graphRequest(access, '/me/mailFolders?$top=100&$select=id,displayName'),
    ...['inbox', 'drafts', 'sentitems', 'outbox', 'junkemail', 'deleteditems'].map(name =>
      graphRequest(access, '/me/mailFolders/' + name + '?$select=id').then(folder => folder.id, () => null)),
  ]);
  return value.filter(folder => !known.includes(folder.id)).map(folder => ({ id: b64(folder.id), name: folder.displayName }));
}

async function graphAttachment(account, ref, file, save) {
  const access = await graphAccess(account, save);
  const path = '/me/messages/' + encodeURIComponent(unb64(ref)) + '/attachments/' + encodeURIComponent(unb64(file));
  const { name, contentType: type } = await graphRequest(access, path + '?$select=name,contentType');
  return { name, type, content: await graphRequest(access, path + '/$value', { raw: true }) };
}

// Outlook takes files under 3 MB in one request and bigger ones in pieces.
const graphPiece = 10 * 320 * 1024;
async function graphAttach(access, id, { name, type, content }) {
  const path = '/me/messages/' + encodeURIComponent(id) + '/attachments';
  if (content.length < 3 * 1024 * 1024) {
    await graphRequest(access, path, { method: 'POST', timeout: 60000,
      body: { '@odata.type': '#microsoft.graph.fileAttachment', name, contentType: type, contentBytes: content.toString('base64') } });
    return;
  }
  const { uploadUrl } = await graphRequest(access, path + '/createUploadSession', { method: 'POST',
    body: { AttachmentItem: { attachmentType: 'file', name, contentType: type, size: content.length } } });
  for (let start = 0; start < content.length; start += graphPiece) {
    const piece = content.subarray(start, start + graphPiece);
    // The address itself is the permission here. Outlook refuses the usual sign-in header.
    const response = await fetch(uploadUrl, { method: 'PUT', body: piece, signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Range': 'bytes ' + start + '-' + (start + piece.length - 1) + '/' + content.length } });
    if (!response.ok) throw fail(502, 'Outlook did not take the file.');
  }
}

const graphPeople = addresses => (addresses ?? []).map(address => ({ emailAddress: { address } }));
async function graphDraft(account, message, save) {
  const access = await graphAccess(account, save);
  const content = { subject: message.subject, body: { contentType: 'Text', content: message.body }, toRecipients: graphPeople([message.recipient]),
    ccRecipients: graphPeople(message.cc), bccRecipients: graphPeople(message.bcc) };
  let draft;
  if (message.replyTo) {
    draft = await graphRequest(access, '/me/messages/' + encodeURIComponent(unb64(message.replyTo)) + '/createReply', { method: 'POST', body: {} });
    await graphRequest(access, '/me/messages/' + encodeURIComponent(draft.id), { method: 'PATCH', body: content });
  } else draft = await graphRequest(access, '/me/messages', { method: 'POST', body: content });
  try { for (const file of message.files ?? []) await graphAttach(access, draft.id, file); }
  catch (error) {
    // Nothing was sent. Don't leave a draft behind that is missing a file.
    await graphRequest(access, '/me/messages/' + encodeURIComponent(draft.id), { method: 'DELETE' }).catch(() => {});
    throw error.status === 401 ? error : fail(502, 'Outlook did not take the file.');
  }
  return draft.id;
}

// ---------- One interface for the server ----------

export function mailbox(account, save) {
  const microsoft = account.provider === 'microsoft';
  return {
    search: plan => microsoft ? graphSearch(account, plan, save) : imapSearch(account, plan),
    read: ref => microsoft ? graphRead(account, ref, save) : imapRead(account, ref),
    modify: (ref, add, remove) => microsoft ? graphModify(account, ref, add, remove, save) : imapModify(account, ref, add, remove),
    peek: async refs => {
      if (!microsoft) return imapPeek(account, refs);
      const access = await graphAccess(account, save);
      return Promise.all(refs.map(async ref => {
        const { id, title, detail, date } = graphItem(account, await graphRequest(access, '/me/messages/' + encodeURIComponent(unb64(ref)) + '?$select=' + graphFields));
        return { id, title, detail, date };
      }));
    },
    // A folder is 'inbox', 'spam', 'trash', or an id from folders(). `back` is the folder it came from, for Undo.
    move: (ref, folder) => microsoft ? graphMove(account, ref, { inbox: 'inbox', spam: 'junkemail', trash: 'deleteditems' }[folder] ?? unb64(folder), save) : imapMove(account, ref, folder),
    trash(ref) { return this.move(ref, 'trash'); },
    restore(ref) { return this.move(ref, 'inbox'); },
    folders: () => microsoft ? graphFolders(account, save) : imapFolders(account),
    attachment: (ref, file) => microsoft ? graphAttachment(account, ref, file, save) : imapAttachment(account, ref, file),
    canAttach: true,
    // Saves a draft and returns its id. `files` are { name, type, content }. The server only calls send() and trash() from an approval (approvals.mjs).
    draft: message => microsoft ? graphDraft(account, message, save).then(id => linkedId(account.id, b64(id))) : imapDraft(account, message),
    async send(message, draftId) {
      if (!microsoft) return imapSend(account, message);
      const access = await graphAccess(account, save);
      const id = draftId ? unb64(parseLinkedId(draftId).ref) : await graphDraft(account, message, save);
      await graphRequest(access, '/me/messages/' + encodeURIComponent(id) + '/send', { method: 'POST' });
    },
  };
}

export function guessProvider(email) {
  const domain = String(email).split('@')[1] ?? '';
  if (/^(outlook|hotmail|live|msn)\./.test(domain)) return 'microsoft';
  for (const [key, preset] of Object.entries(imapProviders)) {
    if (preset.domains.some(part => part.endsWith('.') ? domain.startsWith(part) : domain === part)) return key;
  }
  return 'other';
}
