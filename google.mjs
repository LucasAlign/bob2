// Read and change events on every calendar the person can use, see which calendars those are, and see when people are free.

import { randomBytes } from 'node:crypto';

export const calendarScope = 'https://www.googleapis.com/auth/calendar.events';
const calendarListScope = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const calendarScopes = ['https://www.googleapis.com/auth/calendar.events.freebusy', calendarListScope, calendarScope];
// Read, organize, draft, send, and move to Trash. It can't erase email for good.
export const mailScope = 'https://www.googleapis.com/auth/gmail.modify';

export const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

const scopes = {
  // Sign in with Google only asks who the person is. Gmail, Calendar, and Drive are connected separately.
  signin: ['openid', 'email', 'profile'],
  calendar: calendarScopes,
  combined: [mailScope, ...calendarScopes],
  mail: [mailScope],
  drive: ['https://www.googleapis.com/auth/drive.metadata.readonly'],
};
const scopesFor = service => scopes[service] ?? scopes.combined;

// `email` suggests which Google account to use. `choose` always lets the person pick one.
export function authorizationUrl(origin, state, challenge, service, { email, choose = false } = {}) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: origin + '/auth/callback',
    response_type: 'code', scope: scopesFor(service).join(' '), state,
    code_challenge: challenge, code_challenge_method: 'S256',
    ...(service === 'signin' ? { prompt: 'select_account' } : { access_type: 'offline', prompt: choose ? 'select_account consent' : 'consent' }),
    ...(email ? { login_hint: email } : {}),
  });
  return url.href;
}

async function googleRequest(url, { timeout = 12000, ...options }) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) {
    const error = new Error('Google returned HTTP ' + response.status + '.');
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? {} : response.json();
}

export async function exchangeCode(origin, code, verifier, service) {
  const token = await googleRequest('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: origin + '/auth/callback', code, code_verifier: verifier, grant_type: 'authorization_code',
    }),
  });
  if (service === 'signin') return signedInPerson(token.id_token);
  if (!scopesFor(service).every(scope => token.scope?.split(' ').includes(scope))) {
    throw new Error('Approve the requested Google permissions to connect.');
  }
  return { value: token.access_token, expires: Date.now() + Number(token.expires_in) * 1000, refresh: token.refresh_token || undefined, scope: token.scope };
}

// The ID token comes straight from Google's token endpoint over TLS, so its claims can be read directly.
export function signedInPerson(idToken) {
  let claims;
  try { claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')); }
  catch { throw new Error('Google sign-in did not return who you are.'); }
  const issuer = ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss);
  if (!issuer || claims.aud !== process.env.GOOGLE_CLIENT_ID || !claims.sub || claims.exp * 1000 < Date.now()) {
    throw new Error('Google sign-in could not be confirmed.');
  }
  if (claims.email && claims.email_verified === false) throw new Error('Verify your Google email address first.');
  return { sub: String(claims.sub), email: String(claims.email ?? '').toLowerCase(), name: String(claims.name ?? ''), picture: String(claims.picture ?? '') };
}

// Exchanges a saved refresh token for a new access token.
export async function refreshAccess(token) {
  const result = await googleRequest('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: token.refresh, grant_type: 'refresh_token',
    }),
  });
  return { value: result.access_token, expires: Date.now() + Number(result.expires_in) * 1000, refresh: result.refresh_token || token.refresh, scope: result.scope || token.scope, ...(token.email ? { email: token.email } : {}) };
}

// Which Gmail address a connection belongs to.
export async function gmailAddress(token) {
  const { emailAddress: email } = await googleRequest('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: 'Bearer ' + token } });
  if (!email) throw new Error('Google did not say which account this is.');
  return email.toLowerCase();
}

// Opens an email in the right account when the person is signed in to several in their browser.
export const gmailLink = (url, email) => email ? url.replace('/mail/u/0/', '/mail/?authuser=' + encodeURIComponent(email)) : url;

function post(url, token, payload) {
  return googleRequest(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

const halfHour = 30 * 60 * 1000;

export function findSlots({ now, end, timeZone, busy }) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  });
  const slots = [];
  for (let start = Math.ceil(now / 900000) * 900000; start + halfHour <= end; start += 900000) {
    const parts = Object.fromEntries(format.formatToParts(start).map(({ type, value }) => [type, value]));
    if (['Sat', 'Sun'].includes(parts.weekday) || +parts.hour < 9 || +parts.hour > 16 ||
        !['00', '30'].includes(parts.minute)) continue;
    if (busy.some(range => Date.parse(range.start) < start + halfHour && Date.parse(range.end) > start)) continue;
    slots.push(new Date(start).toISOString());
    if (slots.length === 2) break;
  }
  return slots;
}

export async function availability({ token, recipient, timeZone, demo, busy: otherBusy = [] }) {
  const now = Date.now();
  const end = now + 7 * 86400000;
  let busy = [];
  let kind = 'demo';
  if (!demo && !token) {
    busy = otherBusy;
    kind = 'own';
  } else if (!demo) {
    const query = {
      timeMin: new Date(now).toISOString(), timeMax: new Date(end).toISOString(),
    };
    const url = 'https://www.googleapis.com/calendar/v3/freeBusy';
    const response = await post(url, token, { ...query, items: [{ id: 'primary' }, { id: recipient }] });
    let ownId = 'primary';
    let own = response.calendars?.[ownId];
    if (!own) {
      const primary = await post(url, token, { ...query, items: [{ id: 'primary' }] });
      const entries = Object.entries(primary.calendars ?? {});
      if (entries.length === 1) [ownId, own] = entries[0];
    }
    const client = response.calendars?.[recipient];
    if (!own || own.errors?.length || !Array.isArray(own.busy)) throw new Error('Your primary calendar could not be checked.');
    const shared = client && ownId !== recipient && !client.errors?.length && Array.isArray(client.busy);
    busy = [...own.busy, ...otherBusy, ...(shared ? client.busy : [])];
    kind = shared ? 'mutual' : 'own';
  }
  return { slots: findSlots({ now, end, timeZone, busy }), kind };
}

const base64Lines = data => Buffer.from(data).toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? '';
const encodedName = name => encodeURIComponent(name).replace(/['()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase());

// The whole email as it travels, with any attached files ({ name, type, content }).
export function emailSource({ recipient, cc = [], bcc = [], subject, body, inReplyTo, references, files = [] }) {
  const words = [];
  let chunk = '';
  for (const character of subject) {
    if (Buffer.byteLength(chunk + character) > 42) {
      words.push(chunk);
      chunk = '';
    }
    chunk += character;
  }
  if (chunk) words.push(chunk);
  const encodedSubject = words.map(word => '=?UTF-8?B?' + Buffer.from(word).toString('base64') + '?=').join('\r\n ');
  const message = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', base64Lines(body.replace(/\r?\n/g, '\r\n'))];
  const boundary = 'bob-' + randomBytes(18).toString('hex');
  const content = !files.length ? message : ['Content-Type: multipart/mixed; boundary="' + boundary + '"', '',
    '--' + boundary, ...message,
    ...files.flatMap(file => ['--' + boundary, 'Content-Type: ' + file.type, "Content-Disposition: attachment; filename*=UTF-8''" + encodedName(file.name),
      'Content-Transfer-Encoding: base64', '', base64Lines(file.content)]),
    '--' + boundary + '--', ''];
  return [
    'To: ' + recipient, ...(cc.length ? ['Cc: ' + cc.join(', ')] : []), ...(bcc.length ? ['Bcc: ' + bcc.join(', ')] : []), 'Subject: ' + encodedSubject,
    ...(inReplyTo ? ['In-Reply-To: ' + inReplyTo, 'References: ' + (references ? references + ' ' : '') + inReplyTo] : []), 'MIME-Version: 1.0',
    ...content,
  ].join('\r\n');
}

export const draftMessage = message => Buffer.from(emailSource(message)).toString('base64url');

// With files the email is too big for the ordinary request, so it goes to Gmail's upload address: the
// conversation it belongs to first, then the email itself.
function uploadDraft(token, message) {
  const boundary = 'bob-upload-' + randomBytes(18).toString('hex');
  return googleRequest('https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart', {
    method: 'POST', timeout: 120000,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary="' + boundary + '"' },
    body: Buffer.from(['--' + boundary, 'Content-Type: application/json; charset=UTF-8', '',
      JSON.stringify({ message: message.threadId ? { threadId: message.threadId } : {} }),
      '--' + boundary, 'Content-Type: message/rfc822', '', emailSource(message), '--' + boundary + '--', ''].join('\r\n')),
  });
}

export async function saveDraft(token, message) {
  const draft = message.files?.length ? await uploadDraft(token, message) : await post('https://gmail.googleapis.com/gmail/v1/users/me/drafts', token, {
    message: { raw: draftMessage(message), ...(message.threadId ? { threadId: message.threadId } : {}) },
  });
  if (!draft.id) throw new Error('Gmail returned no draft ID.');
  return draft.id;
}

// Sends a draft the user has reviewed and approved.
export async function sendDraft(token, draftId) {
  const sent = await post('https://gmail.googleapis.com/gmail/v1/users/me/drafts/send', token, { id: draftId });
  if (!sent.id) throw new Error('Gmail did not confirm the message was sent.');
  return sent.id;
}

const messageBase = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/';
const decode = data => Buffer.from(String(data ?? '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const stripHtml = html => html.replace(/<(?:style|script)[\s\S]*?<\/(?:style|script)>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');

function bodyText(part) {
  if (!part) return '';
  if (part.mimeType === 'text/plain' && part.body?.data) return decode(part.body.data);
  for (const child of part.parts ?? []) {
    const text = bodyText(child);
    if (text) return text;
  }
  if (part.mimeType === 'text/html' && part.body?.data) return stripHtml(decode(part.body.data));
  return '';
}

// Files attached to an email: what they are called and where to fetch them.
function attachedFiles(part, found = []) {
  if (part?.filename && part.body?.attachmentId) found.push({ ref: part.partId, name: part.filename.slice(0, 200), type: part.mimeType, size: part.body.size ?? 0, fetch: part.body.attachmentId });
  for (const child of part?.parts ?? []) attachedFiles(child, found);
  return found;
}

export function emailAddress(header = '') {
  return header.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ?? header.match(/[\w.!#$%&'*+/=?^{}|~-]+@[\w-]+(?:\.[\w-]+)+/)?.[0] ?? '';
}

export async function readMessage(token, id) {
  const url = new URL(messageBase + encodeURIComponent(id));
  url.searchParams.set('format', 'full');
  const message = await googleRequest(url, { headers: { Authorization: 'Bearer ' + token } });
  const headers = new Map((message.payload?.headers ?? []).map(row => [row.name.toLowerCase(), row.value]));
  const labels = message.labelIds ?? [];
  return {
    id: message.id, threadId: message.threadId,
    subject: (headers.get('subject') || '(No subject)').slice(0, 300),
    from: (headers.get('from') || '').slice(0, 300), to: (headers.get('to') || '').slice(0, 2000), cc: (headers.get('cc') || '').slice(0, 2000), me: emailAddress(headers.get('delivered-to')),
    date: Number(message.internalDate) || 0,
    messageId: (headers.get('message-id') || '').replace(/[\r\n]/g, '').slice(0, 500),
    references: (headers.get('references') || '').replace(/[\r\n]/g, ' ').slice(0, 2000),
    body: bodyText(message.payload).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000),
    attachments: attachedFiles(message.payload).slice(0, 30).map(({ ref, name, type, size }) => ({ ref, name, type, size })),
    unread: labels.includes('UNREAD'), starred: labels.includes('STARRED'), inInbox: labels.includes('INBOX'),
    url: 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(message.threadId || message.id),
  };
}

// Unread inbox email from the last two days that isn't `known` yet, for sorting. Gmail's own Promotions and
// Social tabs are included: those are the easy ones to skip.
export async function unreadMail(token, known, limit) {
  const url = new URL(messageBase.replace(/\/$/, ''));
  url.search = new URLSearchParams({ q: 'in:inbox is:unread newer_than:2d', maxResults: '50', fields: 'messages(id)' });
  const { messages = [] } = await googleRequest(url, { headers: { Authorization: 'Bearer ' + token } });
  const fresh = messages.filter(({ id }) => !known(id)).slice(0, limit);
  return Promise.all(fresh.map(({ id }) => readMessage(token, id)));
}

const allowedLabels = new Set(['STARRED', 'UNREAD', 'INBOX', 'IMPORTANT']);
export async function modifyMessage(token, id, add = [], remove = []) {
  const addLabelIds = add.filter(label => allowedLabels.has(label));
  const removeLabelIds = remove.filter(label => allowedLabels.has(label));
  if (!addLabelIds.length && !removeLabelIds.length) throw Object.assign(new Error('Nothing to change.'), { status: 400 });
  const result = await post(messageBase + encodeURIComponent(id) + '/modify', token, { addLabelIds, removeLabelIds });
  const labels = result.labelIds ?? [];
  return { unread: labels.includes('UNREAD'), starred: labels.includes('STARRED'), inInbox: labels.includes('INBOX') };
}

export async function readAttachment(token, id, ref) {
  const url = new URL(messageBase + encodeURIComponent(id));
  url.searchParams.set('format', 'full');
  const headers = { Authorization: 'Bearer ' + token };
  // Google gives attachments a new id on every read, so it is looked up here.
  const file = attachedFiles((await googleRequest(url, { headers })).payload).find(row => row.ref === ref);
  if (!file) throw Object.assign(new Error('That file is no longer there.'), { status: 404 });
  const { data } = await googleRequest(messageBase + encodeURIComponent(id) + '/attachments/' + encodeURIComponent(file.fetch), { headers, timeout: 60000 });
  return { name: file.name, type: file.type, content: Buffer.from(data ?? '', 'base64url') };
}

// Subject, sender, and date only: enough to name an email in a question.
export async function peekMessage(token, id) {
  const url = new URL(messageBase + encodeURIComponent(id));
  url.search = new URLSearchParams([['format', 'metadata'], ['metadataHeaders', 'Subject'], ['metadataHeaders', 'From']]);
  const message = await googleRequest(url, { headers: { Authorization: 'Bearer ' + token } });
  const header = name => message.payload?.headers?.find(row => row.name.toLowerCase() === name)?.value ?? '';
  return { id, title: header('subject').slice(0, 250) || '(No subject)', detail: header('from').slice(0, 250), date: Number(message.internalDate) || 0 };
}

export const trashMessage = (token, id) => post(messageBase + encodeURIComponent(id) + '/trash', token, {}).then(() => ({ id }));

// Out of Trash (or spam) and back in the inbox.
export async function restoreMessage(token, id) {
  await post(messageBase + encodeURIComponent(id) + '/untrash', token, {});
  await post(messageBase + encodeURIComponent(id) + '/modify', token, { addLabelIds: ['INBOX'], removeLabelIds: ['SPAM'] });
  return { id };
}

// Gmail's folders are labels.
export async function mailFolders(token) {
  const { labels = [] } = await googleRequest('https://gmail.googleapis.com/gmail/v1/users/me/labels', { headers: { Authorization: 'Bearer ' + token } });
  return labels.filter(label => label.type === 'user').map(({ id, name }) => ({ id, name }));
}

// Puts an email in a folder: 'spam', 'inbox', or a label id. `back` undoes it: "<label to add>|<label to remove>".
export async function moveMessage(token, id, folder) {
  let addLabelIds = [];
  let removeLabelIds = [];
  if (folder.includes('|')) [addLabelIds, removeLabelIds] = folder.split('|').map(label => label ? [label] : []);
  else if (folder === 'inbox') { addLabelIds = ['INBOX']; removeLabelIds = ['SPAM']; }
  else { addLabelIds = [folder === 'spam' ? 'SPAM' : folder]; removeLabelIds = ['INBOX']; }
  const url = new URL(messageBase + encodeURIComponent(id));
  url.search = new URLSearchParams({ format: 'minimal', fields: 'labelIds' });
  const before = (await googleRequest(url, { headers: { Authorization: 'Bearer ' + token } })).labelIds ?? [];
  await post(messageBase + encodeURIComponent(id) + '/modify', token, { addLabelIds, removeLabelIds });
  return { id, back: (removeLabelIds.find(label => before.includes(label)) ?? '') + '|' + (addLabelIds.find(label => !before.includes(label)) ?? '') };
}

export async function searchMail(token, query, inbox = false) {
  const base = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
  const url = new URL(base);
  url.search = new URLSearchParams({
    q: inbox ? 'in:inbox {is:unread is:starred}' : query,
    maxResults: '8', fields: 'messages(id,threadId)',
  });
  const options = { headers: { Authorization: 'Bearer ' + token } };
  const { messages = [] } = await googleRequest(url, options);
  const results = await Promise.allSettled(messages.slice(0, 8).map(async ({ id, threadId }) => {
    const detail = new URL(base + '/' + encodeURIComponent(id));
    detail.search = new URLSearchParams([
      ['format', 'metadata'], ['metadataHeaders', 'Subject'], ['metadataHeaders', 'From'],
      ['fields', 'internalDate,payload(headers),labelIds,snippet'],
    ]);
    const result = await googleRequest(detail, options);
    const headers = new Map((result.payload?.headers ?? []).map(row => [row.name.toLowerCase(), row.value]));
    return {
      title: (headers.get('subject') || '(No subject)').slice(0, 250),
      detail: (headers.get('from') || '').slice(0, 250),
      date: Number(result.internalDate) || 0,
      url: 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(threadId || id),
      id, threadId, snippet: String(result.snippet ?? '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').slice(0, 300),
      unread: (result.labelIds ?? []).includes('UNREAD'), starred: (result.labelIds ?? []).includes('STARRED'),
    };
  }));
  const failures = results.filter(result => result.status === 'rejected');
  if (failures.length) throw failures[0].reason;
  return results.map(result => result.value);
}

export async function searchDrive(token, query, { since, until } = {}) {
  const value = query.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const url = new URL('https://www.googleapis.com/drive/v3/files');
  const filters = ['trashed = false'];
  if (value) filters.push("(name contains '" + value + "' or fullText contains '" + value + "')");
  if (since) filters.push("modifiedTime > '" + new Date(since).toISOString() + "'");
  if (until) filters.push("modifiedTime < '" + new Date(until).toISOString() + "'");
  url.search = new URLSearchParams({
    q: filters.join(' and '),
    pageSize: '12', orderBy: 'modifiedTime desc', includeItemsFromAllDrives: 'true', supportsAllDrives: 'true',
    fields: 'files(id,name,description,modifiedTime,webViewLink,mimeType)',
  });
  const { files = [] } = await googleRequest(url, { headers: { Authorization: 'Bearer ' + token } });
  return files.map(file => {
    const fallback = 'https://drive.google.com/open?id=' + encodeURIComponent(file.id);
    let link = fallback;
    try {
      const original = new URL(file.webViewLink);
      if (original.protocol === 'https:' && ['drive.google.com', 'docs.google.com'].includes(original.hostname)) link = original.href;
    } catch { /* Some Drive results omit a viewer link. */ }
    return { title: (file.name || 'Untitled file').slice(0, 250), detail: (file.description || '').slice(0, 300),
      date: Date.parse(file.modifiedTime) || 0, url: link, mime: String(file.mimeType ?? '').slice(0, 100) };
  });
}

export function calendarWindow(period, timeZone, now = Date.now(), anchor, length = 30) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = anchor ?? date.format(now);
  function midnight(days) {
    const target = new Date(Date.parse(today + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
    let low = Date.parse(target + 'T00:00:00Z') - 86400000;
    let high = low + 172800000;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (date.format(mid) < target) low = mid;
      else high = mid;
    }
    return high;
  }
  const start = period === 'tomorrow' ? midnight(1) : period === 'home' ? midnight(0) : now;
  const end = midnight(period === 'home' ? length : period === 'today' ? 1 : period === 'tomorrow' ? 2 : 7);
  return { start, end };
}

// When an event starts, for putting all-day and timed events in order.
export const eventStart = (event, timeZone) => event.date ? calendarWindow('home', timeZone, Date.now(), event.date).start : Date.parse(event.dateTime);
const eventEnd = (event, timeZone) => event.date ? calendarWindow('home', timeZone, Date.now(), event.endDate).start : Date.parse(event.endDateTime);

// The events for a period from a list of events (the demo calendar, or everything read from the connected ones).
export function eventsIn({ start, end, timeZone, events, limit = Infinity }) {
  return events.map(event => ({ event, start: eventStart(event, timeZone), end: eventEnd(event, timeZone) }))
    .filter(row => row.start < end && row.end > start).sort((a, b) => a.start - b.start).slice(0, limit).map(row => row.event);
}

const eventColors = { grape: '3', mint: '2', sky: '9', amber: '6', rose: '4' };
const calendarsUrl = 'https://www.googleapis.com/calendar/v3/calendars/';

// Events on the main calendar keep Google's own id. Others carry their calendar: g.<calendar>.<event>
const eventRef = (calendar, id) => calendar === 'primary' ? id : 'g.' + Buffer.from(calendar).toString('base64url') + '.' + id;
function parseEventRef(ref) {
  const [mark, calendar, id] = String(ref).split('.');
  return mark === 'g' && calendar ? { calendar: Buffer.from(calendar, 'base64url').toString('utf8'), id: id ?? '' } : { calendar: 'primary', id: String(ref) };
}

function normalizeEvent(item, { ref = 'primary', name, writable = true } = {}) {
  const guests = (item.attendees ?? []).filter(row => !row.resource);
  const invited = Boolean(guests.some(row => row.self) && !item.organizer?.self);
  const plain = !item.eventType || item.eventType === 'default';
  return {
    id: eventRef(ref, item.id), version: item.etag, title: item.summary?.slice(0, 180) || 'Untitled event',
    notes: item.description, location: item.location,
    color: Object.keys(eventColors).find(key => eventColors[key] === item.colorId) ?? 'grape',
    editable: Boolean(writable && item.organizer?.self && !item.locked && plain),
    removable: Boolean(writable && !item.locked && plain),
    dateTime: item.start.dateTime, date: item.start.date, endDateTime: item.end?.dateTime, endDate: item.end?.date,
    ...(name ? { calendar: name } : {}),
    guests: guests.filter(row => !row.self && row.email).slice(0, 200).map(row => ({ email: row.email, name: row.displayName ?? '', response: row.responseStatus ?? '' })),
    ...(invited ? { invited, organizer: item.organizer?.displayName || item.organizer?.email || '', response: guests.find(row => row.self)?.responseStatus ?? '' } : {}),
    repeats: Boolean(item.recurringEventId || item.recurrence), ...(item.recurringEventId ? { series: eventRef(ref, item.recurringEventId) } : {}), uid: item.iCalUID,
  };
}

export async function writeCalendarEvent(token, event, timeZone, move = false, attendees) {
  const { calendar, id } = event.id ? parseEventRef(event.id) : { calendar: event.calendar || 'primary', id: '' };
  const url = new URL(calendarsUrl + encodeURIComponent(calendar) + '/events' + (id ? '/' + encodeURIComponent(id) : ''));
  // Guests hear about it only when the person approved that (see approvals.mjs).
  url.searchParams.set('sendUpdates', event.notify ? 'all' : 'none');
  const payload = {
    ...(move ? {} : { summary: event.title, description: event.notes, location: event.location,
      ...(event.color ? { colorId: eventColors[event.color] } : {}), ...(attendees ? { attendees } : {}) }),
    // Patching merges, so switching between all-day and timed has to clear the other kind of date.
    start: event.date ? { date: event.date, ...(id && !move ? { dateTime: null } : {}) } : { dateTime: event.dateTime, timeZone, ...(id && !move ? { date: null } : {}) },
    end: event.date ? { date: event.endDate, ...(id && !move ? { dateTime: null } : {}) } : { dateTime: event.endDateTime, timeZone, ...(id && !move ? { date: null } : {}) },
  };
  const result = await googleRequest(url, {
    method: id ? 'PATCH' : 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(event.version ? { 'If-Match': event.version } : {}) },
    body: JSON.stringify(payload),
  });
  return normalizeEvent(result, { ref: calendar });
}

// Google Calendar behind the same methods as the other calendars (see outlook-calendar.mjs).
// `name` is what the main calendar is called, and `prefix` goes before the names of the others.
export function googleCalendar({ value: token, scope = '' }, { name = 'Google Calendar', prefix = '' } = {}) {
  const headers = { Authorization: 'Bearer ' + token };
  const main = { ref: 'primary', name, writable: true, main: true };
  // Sign-ins from before Bob asked for the calendar list only reach the main calendar.
  async function calendars() {
    if (!String(scope).split(' ').includes(calendarListScope)) return [main];
    const url = new URL('https://www.googleapis.com/calendar/v3/users/me/calendarList');
    url.search = new URLSearchParams({ minAccessRole: 'reader', maxResults: '100', fields: 'items(id,summary,summaryOverride,primary,selected,accessRole)' });
    const { items = [] } = await googleRequest(url, { headers });
    const rows = items.filter(row => row.primary || row.selected).slice(0, 15).map(row => ({ ref: row.primary ? 'primary' : row.id,
      name: row.primary ? main.name : prefix + (row.summaryOverride || row.summary || 'Calendar').slice(0, 80), writable: ['owner', 'writer'].includes(row.accessRole), main: Boolean(row.primary) }));
    return rows.some(row => row.main) ? rows : [main, ...rows];
  }
  async function eventsOn(calendar, start, end) {
    const url = new URL(calendarsUrl + encodeURIComponent(calendar.ref) + '/events');
    url.search = new URLSearchParams({
      timeMin: new Date(start).toISOString(), timeMax: new Date(end).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
      fields: 'nextPageToken,items(id,iCalUID,etag,status,transparency,summary,start,end,description,location,colorId,locked,eventType,recurringEventId,organizer,attendees(email,displayName,self,resource,responseStatus))',
    });
    const items = [];
    do {
      const result = await googleRequest(url, { headers });
      items.push(...(result.items ?? []));
      if (!result.nextPageToken) break;
      url.searchParams.set('pageToken', result.nextPageToken);
    } while (items.length < 2000);
    return items.filter(item => item.start?.date || item.start?.dateTime)
      .map(item => ({ ...normalizeEvent(item, calendar), ...(item.transparency === 'transparent' ? { free: true } : {}) }));
  }
  const raw = ref => {
    const { calendar, id } = parseEventRef(ref);
    return googleRequest(calendarsUrl + encodeURIComponent(calendar) + '/events/' + encodeURIComponent(id), { headers });
  };
  const gone = item => { if (item.status === 'cancelled') throw Object.assign(new Error('That event is no longer there.'), { status: 404 }); return item; };
  return {
    calendars: async () => (await calendars()).filter(row => row.writable).map(row => ({ id: row.main ? '' : row.ref, name: row.name })),
    async events({ start, end }) {
      const list = await calendars();
      const results = await Promise.allSettled(list.map(calendar => eventsOn(calendar, start, end)));
      // One shared calendar that can't be read shouldn't hide the rest, but the main one must work.
      const failed = results.find((result, index) => result.status === 'rejected' && (list[index].main || result.reason.status === 401));
      if (failed) throw failed.reason;
      return results.flatMap(result => result.value ?? []);
    },
    async get(ref) {
      const { calendar } = parseEventRef(ref);
      const [item, list] = await Promise.all([raw(ref), calendar === 'primary' ? [main] : calendars()]);
      return normalizeEvent(gone(item), list.find(row => row.ref === calendar) ?? { ref: calendar });
    },
    async save(event, { move = false, timeZone } = {}) {
      let attendees;
      if (!move && event.guests) {
        // Keep what Google knows about people already invited, such as their answers.
        const known = event.id ? (await raw(event.id)).attendees ?? [] : [];
        const wanted = event.guests.map(guest => guest.email.toLowerCase());
        const kept = known.filter(row => row.self || row.resource || wanted.includes(row.email?.toLowerCase()));
        const added = wanted.filter(email => !known.some(row => row.email?.toLowerCase() === email)).map(email => ({ email }));
        if (added.length || kept.length !== known.length) attendees = [...kept, ...added];
      }
      return writeCalendarEvent(token, event, timeZone, move, attendees);
    },
    async remove(ref, version, { notify = false } = {}) {
      const { calendar, id } = parseEventRef(ref);
      const url = new URL(calendarsUrl + encodeURIComponent(calendar) + '/events/' + encodeURIComponent(id));
      url.searchParams.set('sendUpdates', notify ? 'all' : 'none');
      await googleRequest(url, { method: 'DELETE', headers: { ...headers, ...(version ? { 'If-Match': version } : {}) } });
    },
    async respond(ref, answer) {
      const item = gone(await raw(ref));
      if (!item.attendees?.some(row => row.self)) throw Object.assign(new Error('You aren’t invited to that event.'), { status: 409 });
      const { calendar, id } = parseEventRef(ref);
      const result = await googleRequest(calendarsUrl + encodeURIComponent(calendar) + '/events/' + encodeURIComponent(id) + '?sendUpdates=all', {
        method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json', 'If-Match': item.etag },
        body: JSON.stringify({ attendees: item.attendees.map(row => row.self ? { ...row, responseStatus: answer } : row) }),
      });
      return normalizeEvent(result, { ref: calendar });
    },
  };
}
