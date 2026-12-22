// Test-only: a tiny stand-in for Microsoft sign-in and the Outlook (Graph) mail and calendar API.
const realFetch = globalThis.fetch;
const inbox = 'inbox-folder';
const messages = new Map([
  ['AAMk/one+=', { id: 'AAMk/one+=', subject: 'Roof repair estimate', from: { emailAddress: { name: 'Joe Roofer', address: 'joe@roofs.example' } },
    receivedDateTime: new Date(Date.now() - 3 * 86400000).toISOString(), bodyPreview: 'Here is the estimate', isRead: false, flag: { flagStatus: 'notFlagged' },
    webLink: 'https://outlook.live.com/mail/1', parentFolderId: inbox, body: { content: 'Here is the estimate for the roof.' }, internetMessageId: '<roof@example>',
    toRecipients: [{ emailAddress: { address: 'ann@outlook.example' } }] }],
]);
messages.set('junk-1', { ...messages.get('AAMk/one+='), id: 'junk-1', subject: 'Your roof prize is waiting', parentFolderId: 'junk-folder' });
messages.set('read-1', { ...messages.get('AAMk/one+='), id: 'read-1', subject: 'Garden club minutes', isRead: true });
const outlookEvent = (id, more) => ({ id, changeKey: 'v1', iCalUId: id, subject: 'Event', body: { content: '' }, start: { dateTime: '2026-12-28T17:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-12-28T18:00:00.0000000', timeZone: 'UTC' },
  isAllDay: false, location: { displayName: '' }, attendees: [], isOrganizer: true, type: 'singleInstance', organizer: { emailAddress: { address: 'ann@outlook.example' } }, ...more });
const events = new Map([
  outlookEvent('call', { subject: 'Roof call', body: { content: 'Join: https://meet.example/1' } }),
  outlookEvent('team', { subject: 'Team lunch', attendees: [{ type: 'required', emailAddress: { address: 'joe@roofs.example' }, status: { response: 'accepted' } }] }),
  outlookEvent('invite', { subject: 'Yearly review', isOrganizer: false, organizer: { emailAddress: { name: 'Gary', address: 'gary@work.example' } }, attendees: [{ type: 'required', emailAddress: { address: 'ann@outlook.example' } }] }),
  outlookEvent('trip', { subject: 'Trip', isAllDay: true, start: { dateTime: '2026-12-29T00:00:00.0000000' }, end: { dateTime: '2026-12-31T00:00:00.0000000' } }),
].map(event => [event.id, event]));
globalThis.microsoftMock = { messages, sent: [], drafts: [], uploads: [], patches: [] };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, options = {}) => {
  const href = String(url);
  if (href === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
    return json({ access_token: 'ms-access', refresh_token: 'ms-refresh', expires_in: 3600, scope: new URLSearchParams(String(options.body)).get('scope') });
  }
  if (href.startsWith('https://outlook.office.example/upload/')) {
    if (options.headers.Authorization) return json({ error: 'no sign-in header here' }, 401);
    const file = globalThis.microsoftMock.uploads[Number(href.split('/').at(-1))];
    const [, start, end, total] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(options.headers['Content-Range']).map(Number);
    if (start !== file.got || end - start + 1 !== options.body.length || options.body.length > 4 * 1024 * 1024 || total !== file.size) return json({}, 400);
    file.got = end + 1;
    if (file.got === total) file.draft.attachments = [...file.draft.attachments ?? [], { name: file.name, size: total }];
    return json({}, file.got === total ? 201 : 200);
  }
  if (!href.startsWith('https://graph.microsoft.com/v1.0')) return realFetch(url, options);
  const { pathname, searchParams } = new URL(href);
  const path = decodeURIComponent(pathname.replace('/v1.0', ''));
  const method = options.method ?? 'GET';
  const body = options.body ? JSON.parse(options.body) : null;
  if (path === '/me') return json({ mail: 'Ann@Outlook.example' });
  if (path === '/me/mailFolders/inbox') return json({ id: inbox });
  if (path === '/me/mailFolders/junkemail') return json({ id: 'junk-folder' });
  if (path === '/me/mailFolders/deleteditems') return json({ id: 'deleted-folder' });
  if (['/me/messages', '/me/mailFolders/inbox/messages'].includes(path) && method === 'GET') {
    // Like Microsoft, refuse a word search combined with a filter or an order.
    if (searchParams.has('$search') && (searchParams.has('$filter') || searchParams.has('$orderby'))) return json({ error: 'bad request' }, 400);
    const words = (/^"\(([^)]*)\)/.exec(searchParams.get('$search') ?? '')?.[1] ?? '').toLowerCase().split(' or ').filter(Boolean);
    return json({ value: [...messages.values()].filter(message => path === '/me/messages' || message.parentFolderId === inbox).filter(message => !words.length || words.some(word => message.subject.toLowerCase().includes(word))) });
  }
  if (path === '/me/messages' && method === 'POST') { const draft = { id: 'draft-' + Math.random(), ...body }; globalThis.microsoftMock.drafts.push(draft); return json(draft, 201); }
  if (path === '/me/mailFolders') return json({ value: [{ id: inbox, displayName: 'Inbox' }, { id: 'recipes-folder', displayName: 'Recipes' }] });
  if (path === '/me/calendars') return json({ value: [{ id: 'main', name: 'Calendar', canEdit: true, isDefaultCalendar: true }] });
  if (path === '/me/calendars/main/calendarView') return json({ value: searchParams.get('$skip') === '0' ? [...events.values()] : [] });
  if (path === '/me/events' && method === 'POST') { const event = outlookEvent('made-' + events.size, body); events.set(event.id, event); return json(event, 201); }
  const [, eventId, answer] = /^\/me\/events\/([^/]+)(?:\/(accept|decline|tentativelyAccept))?$/.exec(path) ?? [];
  if (eventId) {
    const event = events.get(eventId);
    if (!event) return json({}, 404);
    if (answer) { event.responseStatus = { response: answer + 'ed' }; if (answer === 'decline') events.delete(eventId); return new Response(null, { status: 202 }); }
    if (method === 'DELETE') { events.delete(eventId); return new Response(null, { status: 204 }); }
    if (method === 'PATCH') { globalThis.microsoftMock.patches.push(Object.keys(body)); Object.assign(event, body, { changeKey: event.changeKey + '+' }); }
    return json(event);
  }
  const match = /^\/me\/messages\/(.+?)(?:\/(createReply|send|move|attachments\/createUploadSession|attachments))?$/.exec(path);
  if (!match) return json({ error: 'unknown ' + path }, 404);
  const [, id, action] = match;
  if (action === 'createReply') { const draft = { id: 'reply-' + id, replyTo: id }; globalThis.microsoftMock.drafts.push(draft); return json(draft, 201); }
  if (action === 'send') { globalThis.microsoftMock.sent.push(globalThis.microsoftMock.drafts.find(draft => draft.id === id)); return new Response(null, { status: 202 }); }
  const message = messages.get(id);
  const draft = globalThis.microsoftMock.drafts.find(row => row.id === id);
  if (action === 'attachments' && method === 'POST') { draft.attachments = [...draft.attachments ?? [], { name: body.name, content: Buffer.from(body.contentBytes, 'base64').toString() }]; return json({}, 201); }
  if (action === 'attachments/createUploadSession') {
    if (body.AttachmentItem.name === 'refused.bin') return json({}, 400);
    globalThis.microsoftMock.uploads.push({ draft, got: 0, ...body.AttachmentItem });
    return json({ uploadUrl: 'https://outlook.office.example/upload/' + (globalThis.microsoftMock.uploads.length - 1) }, 201);
  }
  if (method === 'DELETE' && draft) { globalThis.microsoftMock.drafts.splice(globalThis.microsoftMock.drafts.indexOf(draft), 1); return new Response(null, { status: 204 }); }
  if (action === 'attachments') return json({ value: [{ id: 'file-1', name: 'Estimate.pdf', contentType: 'application/pdf', size: 12, isInline: false }] });
  if (method === 'PATCH') {
    if (message) Object.assign(message, body);
    else Object.assign(globalThis.microsoftMock.drafts.find(draft => draft.id === id) ?? {}, body);
    return json(message ?? {});
  }
  if (action === 'move') {
    messages.delete(id);
    const moved = { ...message, id: id + '-moved', parentFolderId: { inbox, deleteditems: 'deleted-folder', junkemail: 'junk-folder', archive: 'archive-folder' }[body.destinationId] ?? body.destinationId };
    messages.set(moved.id, moved);
    return json(moved, 201);
  }
  return message ? json(message) : json({}, 404);
};
