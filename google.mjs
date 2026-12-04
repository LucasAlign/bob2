const calendarScopes = [
  'https://www.googleapis.com/auth/calendar.events.freebusy',
  'https://www.googleapis.com/auth/calendar.events.owned',
];

export const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

const scopesFor = service => service === 'calendar' ? calendarScopes : ['https://www.googleapis.com/auth/gmail.compose', ...calendarScopes];

export function authorizationUrl(origin, state, challenge, service) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: origin + '/auth/callback',
    response_type: 'code', scope: scopesFor(service).join(' '), state,
    code_challenge: challenge, code_challenge_method: 'S256',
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
  if (!scopesFor(service).every(scope => token.scope?.split(' ').includes(scope))) {
    throw new Error('Approve the requested Google permissions to connect.');
  }
  return { value: token.access_token, expires: Date.now() + Number(token.expires_in) * 1000 };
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

export function draftMessage({ recipient, subject, body }) {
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
    'To: ' + recipient, 'Subject: ' + encodedSubject, 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', encodedBody,
  ].join('\r\n')).toString('base64url');
}

export async function saveDraft(token, message) {
  const draft = await post('https://gmail.googleapis.com/gmail/v1/users/me/drafts', token, {
    message: { raw: draftMessage(message) },
  });
  if (!draft.id) throw new Error('Gmail returned no draft ID.');
  return draft.id;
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
