// Test-only: Google with one connection for everything, an event starting soon, and an email that arrives a little later.
const realFetch = globalThis.fetch;
const started = Date.now();
const scope = ['gmail.modify', 'calendar.events', 'calendar.events.freebusy', 'calendar.calendarlist.readonly'].map(name => 'https://www.googleapis.com/auth/' + name).join(' ');
const time = minutes => new Date(started + minutes * 60000).toISOString();
const event = (id, summary, more) => ({ id, summary, start: { dateTime: time(14) }, end: { dateTime: time(60) }, organizer: { self: true }, ...more });
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  if (url.hostname === 'oauth2.googleapis.com') {
    const claims = { iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, sub: '1', email: 'ann@example.com', email_verified: true, name: 'Ann', exp: Math.floor(Date.now() / 1000) + 3600 };
    return Response.json({ access_token: 'x', refresh_token: 'r', expires_in: 3600, scope, id_token: ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 's'].join('.') });
  }
  if (url.pathname.endsWith('/calendarList')) return Response.json({ items: [{ id: 'ann@example.com', primary: true, accessRole: 'owner' }] });
  if (url.pathname.endsWith('/events')) return Response.json({ items: [event('dentist', 'Dentist'), event('hold', 'Maybe lunch', { transparency: 'transparent' })] });
  if (url.hostname !== 'gmail.googleapis.com') return realFetch(input, options);
  if (options.method && options.method !== 'GET') throw new Error('Sorting must only read.');
  if (url.pathname.endsWith('/messages')) return Response.json({ messages: Date.now() > started + 2500 ? [{ id: 'm1' }] : [] });
  return Response.json({ id: 'm1', internalDate: String(started + 2500), labelIds: ['UNREAD', 'INBOX'],
    payload: { headers: [{ name: 'From', value: 'Jo <jo@example.com>' }, { name: 'Subject', value: 'Call me' }], mimeType: 'text/plain', body: { data: 'SGk' } } });
};
