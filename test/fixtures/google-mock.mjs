// Test-only: a small stand-in for Google sign-in, Gmail, and Google Calendar. The code "limited"
// gives the older, smaller permissions, and "second" signs in to another account. What was sent and who was emailed is served on the port after Bob's.
import { createServer } from 'node:http';
const realFetch = globalThis.fetch;
const scope = name => 'https://www.googleapis.com/auth/' + name;
const all = ['gmail.modify', 'calendar.events.freebusy', 'calendar.calendarlist.readonly', 'calendar.events'].map(scope).join(' ');
const old = ['gmail.compose', 'calendar.events.freebusy', 'calendar.events.owned'].map(scope).join(' ');
const mail = (id, subject, from, labels, extra = {}) => ({ id, threadId: 't-' + id, labelIds: labels, internalDate: String(extra.received ?? Date.parse('2026-12-20T15:00:00Z')), snippet: subject,
  payload: { mimeType: 'multipart/mixed', headers: [['Subject', subject], ['From', from], ['To', 'ann@gmail.example, joe@friends.example'], ['Cc', 'pat@friends.example'],
    ['Delivered-To', 'ann@gmail.example'], ['Message-ID', '<' + id + '@example>']].map(([name, value]) => ({ name, value })),
  parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('Hello from ' + subject).toString('base64url') } }, ...(extra.parts ?? [])] } });
const first = {
  email: 'ann@gmail.example',
  mail: new Map([
    mail('m1', 'Garden club', 'Lily <lily@friends.example>', ['INBOX', 'UNREAD'], { parts: [{ partId: '1', filename: 'Plan "A".pdf', mimeType: 'application/pdf', body: { attachmentId: 'changes-every-time', size: 5 } }] }),
    mail('m2', 'Old newsletter', 'News <news@shop.example>', ['INBOX']),
  ].map(row => [row.id, row])),
  drafts: new Map(), sent: [], notified: [],
  events: new Map(),
};
const second = {
  email: 'ann.work@gmail.example',
  mail: new Map([mail('w1', 'Budget review', 'Gary <gary@work.example>', ['INBOX', 'UNREAD'], { received: Date.now() - 60000 })].map(row => [row.id, row])),
  drafts: new Map(), sent: [], notified: [], events: new Map(),
};
let state = first;
const people = (...rows) => rows.map(([email, more]) => ({ email, responseStatus: 'needsAction', ...more }));
const event = (calendar, id, summary, day, more = {}) => state.events.set(calendar + '/' + id, { id, etag: '"1"', iCalUID: id + '@google', summary, status: 'confirmed',
  start: { dateTime: day + 'T15:00:00Z' }, end: { dateTime: day + 'T16:00:00Z' }, organizer: { email: 'ann@gmail.example', self: true }, ...more });
event('primary', 'solo', 'Dentist', '2026-12-28');
event('primary', 'party', 'Birthday lunch', '2026-12-29', { attendees: people(['ann@gmail.example', { self: true, responseStatus: 'accepted' }], ['lily@friends.example', { responseStatus: 'accepted' }]) });
event('primary', 'invite', 'Board meeting', '2026-12-30', { organizer: { email: 'gary@work.example', displayName: 'Gary' }, attendees: people(['ann@gmail.example', { self: true }], ['gary@work.example']) });
event('primary', 'weekly_1', 'Choir', '2026-12-31', { recurringEventId: 'weekly' });
event('family@group', 'picnic', 'Family picnic', '2027-01-02');
event('holidays', 'newyear', 'New Year', '2027-01-01', { start: { date: '2027-01-01' }, end: { date: '2027-01-02' }, organizer: { email: 'holidays' } });

state = second;
event('primary', 'sync', 'Work sync', '2026-12-28', { organizer: { email: second.email, self: true } });
event('primary', 'invite2', 'Board meeting', '2026-12-30', { iCalUID: 'invite@google', organizer: { email: 'gary@work.example', displayName: 'Gary' }, attendees: people([second.email, { self: true }]) });
state = first;

const json = (data, status = 200) => new Response(status === 204 ? null : JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
function gmail(path, method, body) {
  if (path === '/profile') return json({ emailAddress: state.email });
  if (path === '/labels') return json({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }, { id: 'Label_1', name: 'Recipes', type: 'user' }] });
  if (path === '/drafts' && method === 'POST') { const id = 'd' + (state.drafts.size + 1); state.drafts.set(id, Buffer.from(body.message.raw, 'base64url').toString()); return json({ id }); }
  if (path === '/drafts/send') { state.sent.push(state.drafts.get(body.id)); return json({ id: 's1' }); }
  if (path === '/messages') return json({ messages: [...state.mail.values()].filter(row => !row.labelIds.includes('TRASH')).map(({ id, threadId }) => ({ id, threadId })) });
  const [, id, action, file] = /^\/messages\/([^/]+)(?:\/([^/]+))?(?:\/(.+))?$/.exec(path) ?? [];
  const row = state.mail.get(id);
  if (!row) return json({}, 404);
  if (action === 'attachments') return file === 'changes-every-time' ? json({ data: Buffer.from('%PDF-').toString('base64url') }) : json({}, 404);
  const labels = new Set(row.labelIds);
  if (action === 'trash') { labels.add('TRASH'); labels.delete('INBOX'); }
  if (action === 'untrash') labels.delete('TRASH');
  if (action === 'modify') { body.addLabelIds?.forEach(label => labels.add(label)); body.removeLabelIds?.forEach(label => labels.delete(label)); }
  row.labelIds = [...labels];
  return json(row);
}
function calendar(url, method, body, headers) {
  if (url.pathname.endsWith('/users/me/calendarList')) return json({ items: [{ id: 'ann@gmail.example', primary: true, selected: true, summary: 'Ann', accessRole: 'owner' },
    { id: 'family@group', selected: true, summary: 'Family', accessRole: 'writer' }, { id: 'holidays', selected: true, summary: 'Holidays', accessRole: 'reader' }, { id: 'hidden', summary: 'Hidden', accessRole: 'owner' }] });
  const [, name, id] = /\/calendars\/([^/]+)\/events(?:\/(.+))?$/.exec(url.pathname).map(part => part && decodeURIComponent(part));
  const key = name + '/' + id;
  const note = kind => { if (url.searchParams.get('sendUpdates') === 'all') state.notified.push(kind); };
  if (!id && method === 'GET') return json({ items: [...state.events].filter(([where]) => where.startsWith(name + '/')).map(([, row]) => row) });
  if (!id) { const row = { id: 'new' + state.events.size, etag: '"1"', organizer: { self: true }, ...body }; state.events.set(name + '/' + row.id, row); note('added ' + row.summary); return json(row); }
  const row = state.events.get(key);
  if (!row) return json({}, 404);
  if (headers['If-Match'] && headers['If-Match'] !== row.etag) return json({}, 412);
  if (method === 'DELETE') { state.events.delete(key); note('deleted ' + row.summary); return json({}, 204); }
  if (method === 'PATCH') { Object.assign(row, body, { etag: '"' + (Number(row.etag.slice(1, -1)) + 1) + '"' }); note('changed ' + row.summary); }
  return json(row);
}
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  const method = options.method ?? 'GET';
  if (url.href === 'https://oauth2.googleapis.com/token') {
    const params = new URLSearchParams(String(options.body));
    if (params.get('grant_type') === 'refresh_token' && (params.get('refresh_token') === 'refresh-2' ? second : first).ended) return json({ error: 'invalid_grant' }, 400);
    if (params.get('code') === 'second') return json({ access_token: 'token-2', refresh_token: 'refresh-2', expires_in: 3600, scope: all });
    return json({ access_token: 'token', refresh_token: 'refresh', expires_in: 3600, scope: params.get('code') === 'limited' ? old : all });
  }
  if (!['gmail.googleapis.com', 'www.googleapis.com'].includes(url.hostname)) return realFetch(input, options);
  // Each account's key only opens that account.
  state = options.headers.Authorization === 'Bearer token-2' ? second : first;
  if (state.ended) return json({}, 401);
  if (url.pathname === '/upload/gmail/v1/users/me/drafts') {
    // Two parts, like Gmail expects: what conversation it belongs to, then the email itself.
    const boundary = /boundary="(.+)"/.exec(options.headers['Content-Type'])[1];
    const [, about, email] = String(options.body).split('--' + boundary);
    const id = 'd' + (state.drafts.size + 1);
    state.drafts.set(id, 'Thread: ' + JSON.parse(about.split('\r\n\r\n')[1]).message.threadId + '\r\n' + email.slice(email.indexOf('\r\n\r\n') + 4));
    return json({ id });
  }
  const body = options.body ? JSON.parse(options.body) : null;
  return url.hostname === 'gmail.googleapis.com' ? gmail(url.pathname.replace('/gmail/v1/users/me', ''), method, body) : calendar(url, method, body, options.headers ?? {});
};
// Lets the test look inside, on the port after Bob's.
// (The test runner also opens this file by itself, without a port.)
if (process.env.BOB_PORT) createServer((req, res) => {
  const account = req.url.startsWith('/second') ? second : first;
  if (req.url.endsWith('/end')) account.ended = true;
  if (req.url.endsWith('/allow')) account.ended = false;
  res.end(JSON.stringify({ sent: account.sent, drafts: account.drafts.size, notified: account.notified, labels: Object.fromEntries([...account.mail].map(([id, row]) => [id, row.labelIds])), events: Object.fromEntries(account.events) }));
})
  .listen(Number(process.env.BOB_PORT) + 1, '127.0.0.1').unref();
