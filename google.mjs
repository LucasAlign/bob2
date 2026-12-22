const calendarScopes = [
  'https://www.googleapis.com/auth/calendar.events.freebusy',
  'https://www.googleapis.com/auth/calendar.events.owned',
];

export const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

const scopes = {
  // Sign in with Google only asks who the person is. Gmail, Calendar, and Drive are connected separately.
  signin: ['openid', 'email', 'profile'],
  calendar: calendarScopes,
  combined: ['https://www.googleapis.com/auth/gmail.compose', ...calendarScopes],
  // Modify lets Bob star, mark read, and archive. It cannot send or permanently delete.
  mail: ['https://www.googleapis.com/auth/gmail.modify'],
  drive: ['https://www.googleapis.com/auth/drive.metadata.readonly'],
};
const scopesFor = service => scopes[service] ?? scopes.combined;

export function authorizationUrl(origin, state, challenge, service) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: origin + '/auth/callback',
    response_type: 'code', scope: scopesFor(service).join(' '), state,
    code_challenge: challenge, code_challenge_method: 'S256',
    ...(service === 'signin' ? { prompt: 'select_account' } : { access_type: 'offline', prompt: 'consent' }),
  });
  return url.href;
}

async function googleRequest(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
  if (!response.ok) {
    const error = new Error('Google returned HTTP ' + response.status + '.');
    error.status = response.status;
    throw error;
  }
  return response.json();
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
  return { value: token.access_token, expires: Date.now() + Number(token.expires_in) * 1000, refresh: token.refresh_token || undefined };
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
  return { value: result.access_token, expires: Date.now() + Number(result.expires_in) * 1000, refresh: result.refresh_token || token.refresh };
}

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

export async function availability({ token, recipient, timeZone, demo }) {
  const now = Date.now();
  const end = now + 7 * 86400000;
  let busy = [];
  let kind = 'demo';
  if (!demo) {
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
    busy = [...own.busy, ...(shared ? client.busy : [])];
    kind = shared ? 'mutual' : 'own';
  }
  return { slots: findSlots({ now, end, timeZone, busy }), kind };
}

export function draftMessage({ recipient, subject, body, inReplyTo, references }) {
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
  const encodedBody = Buffer.from(body.replace(/\r?\n/g, '\r\n')).toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? '';
  return Buffer.from([
    'To: ' + recipient, 'Subject: ' + encodedSubject,
    ...(inReplyTo ? ['In-Reply-To: ' + inReplyTo, 'References: ' + (references ? references + ' ' : '') + inReplyTo] : []), 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', encodedBody,
  ].join('\r\n')).toString('base64url');
}

export async function saveDraft(token, message) {
  const draft = await post('https://gmail.googleapis.com/gmail/v1/users/me/drafts', token, {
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
    from: (headers.get('from') || '').slice(0, 300), to: (headers.get('to') || '').slice(0, 500),
    date: Number(message.internalDate) || 0,
    messageId: (headers.get('message-id') || '').replace(/[\r\n]/g, '').slice(0, 500),
    references: (headers.get('references') || '').replace(/[\r\n]/g, ' ').slice(0, 2000),
    body: bodyText(message.payload).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000),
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

export async function calendarBrief({ period, timeZone, token, demo, anchor, length = 30, localEvents = [] }) {
  const { start, end } = calendarWindow(period, timeZone, Date.now(), anchor, length);
  if (demo) {
    const bounds = event => event.date
      ? [calendarWindow('home', timeZone, start, event.date).start, calendarWindow('home', timeZone, start, event.endDate).start]
      : [Date.parse(event.dateTime), Date.parse(event.endDateTime)];
    const matching = localEvents.map(event => ({ event, times: bounds(event) }))
      .filter(({ times }) => times[0] < end && times[1] > start).sort((a, b) => a.times[0] - b.times[0]).map(({ event }) => event);
    return period === 'next' ? matching.slice(0, 3) : matching;
  }
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
  url.search = new URLSearchParams({
    timeMin: new Date(start).toISOString(), timeMax: new Date(end).toISOString(), timeZone,
    singleEvents: 'true', orderBy: 'startTime', maxResults: period === 'home' ? '250' : period === 'next' ? '3' : '10',
    fields: period === 'home' ? 'nextPageToken,items(id,etag,summary,start,end,description,location,colorId,locked,eventType,organizer(self))' : 'items(summary,start,end)',
  });
  const items = [];
  let pageToken;
  do {
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const result = await googleRequest(url, { headers: { Authorization: 'Bearer ' + token } });
    items.push(...(result.items ?? []));
    pageToken = result.nextPageToken;
  } while (period === 'home' && pageToken);
  return items.filter(item => item.start?.date || item.start?.dateTime).map(normalizeEvent);
}

// Timed events on the main calendar that start between two moments, for "starting soon" alerts.
export async function eventsStarting(token, from, to) {
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
  url.search = new URLSearchParams({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
    singleEvents: 'true', orderBy: 'startTime', maxResults: '20', fields: 'items(id,summary,start,location,attendees(self,responseStatus))' });
  const { items = [] } = await googleRequest(url, { headers: { Authorization: 'Bearer ' + token } });
  return items.filter(item => item.start?.dateTime && !item.attendees?.some(guest => guest.self && guest.responseStatus === 'declined'))
    .map(item => ({ id: item.id, title: item.summary || 'Untitled event', start: item.start.dateTime, location: item.location || '' }));
}

const eventColors = { grape: '3', mint: '2', sky: '9', amber: '6', rose: '4' };

function normalizeEvent(item) {
  return {
    id: item.id, version: item.etag, title: item.summary?.slice(0, 180) || 'Untitled event',
    notes: item.description, location: item.location,
    color: Object.keys(eventColors).find(key => eventColors[key] === item.colorId) ?? 'grape',
    editable: Boolean(item.organizer?.self && !item.locked && (!item.eventType || item.eventType === 'default')),
    dateTime: item.start.dateTime, date: item.start.date, endDateTime: item.end?.dateTime, endDate: item.end?.date,
  };
}

export async function writeCalendarEvent(token, event, timeZone, move = false) {
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events' + (event.id ? '/' + encodeURIComponent(event.id) : ''));
  url.searchParams.set('sendUpdates', 'none');
  const payload = {
    ...(move ? {} : { summary: event.title, description: event.notes, location: event.location,
      ...(event.color ? { colorId: eventColors[event.color] } : {}) }),
    start: event.date ? { date: event.date } : { dateTime: event.dateTime, timeZone },
    end: event.date ? { date: event.endDate } : { dateTime: event.endDateTime, timeZone },
  };
  const result = await googleRequest(url, {
    method: event.id ? 'PATCH' : 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(event.version ? { 'If-Match': event.version } : {}) },
    body: JSON.stringify(payload),
  });
  return normalizeEvent(result);
}
