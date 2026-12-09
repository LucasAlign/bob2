// Test-only: a tiny stand-in for Microsoft sign-in and the Outlook (Graph) mail API.
const realFetch = globalThis.fetch;
const inbox = 'inbox-folder';
const messages = new Map([
  ['AAMk/one+=', { id: 'AAMk/one+=', subject: 'Roof repair estimate', from: { emailAddress: { name: 'Joe Roofer', address: 'joe@roofs.example' } },
    receivedDateTime: new Date(Date.now() - 3 * 86400000).toISOString(), bodyPreview: 'Here is the estimate', isRead: false, flag: { flagStatus: 'notFlagged' },
    webLink: 'https://outlook.live.com/mail/1', parentFolderId: inbox, body: { content: 'Here is the estimate for the roof.' }, internetMessageId: '<roof@example>',
    toRecipients: [{ emailAddress: { address: 'ann@outlook.example' } }] }],
]);
globalThis.microsoftMock = { messages, sent: [], drafts: [] };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, options = {}) => {
  const href = String(url);
  if (href === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
    return json({ access_token: 'ms-access', refresh_token: 'ms-refresh', expires_in: 3600 });
  }
  if (!href.startsWith('https://graph.microsoft.com/v1.0')) return realFetch(url, options);
  const { pathname, searchParams } = new URL(href);
  const path = decodeURIComponent(pathname.replace('/v1.0', ''));
  const method = options.method ?? 'GET';
  const body = options.body ? JSON.parse(options.body) : null;
  if (path === '/me') return json({ mail: 'Ann@Outlook.example' });
  if (path === '/me/mailFolders/inbox') return json({ id: inbox });
  if (path === '/me/messages' && method === 'GET') {
    const words = (searchParams.get('$search') ?? '').replace(/"/g, '').toLowerCase().split(' or ').filter(Boolean);
    return json({ value: [...messages.values()].filter(message => !words.length || words.some(word => message.subject.toLowerCase().includes(word))) });
  }
  if (path === '/me/messages' && method === 'POST') { const draft = { id: 'draft-' + Math.random(), ...body }; globalThis.microsoftMock.drafts.push(draft); return json(draft, 201); }
  const match = /^\/me\/messages\/(.+?)(?:\/(createReply|send|move))?$/.exec(path);
  if (!match) return json({ error: 'unknown ' + path }, 404);
  const [, id, action] = match;
  if (action === 'createReply') { const draft = { id: 'reply-' + id, replyTo: id }; globalThis.microsoftMock.drafts.push(draft); return json(draft, 201); }
  if (action === 'send') { globalThis.microsoftMock.sent.push(globalThis.microsoftMock.drafts.find(draft => draft.id === id)); return new Response(null, { status: 202 }); }
  const message = messages.get(id);
  if (method === 'PATCH') {
    if (message) Object.assign(message, body);
    else Object.assign(globalThis.microsoftMock.drafts.find(draft => draft.id === id) ?? {}, body);
    return json(message ?? {});
  }
  if (action === 'move') {
    messages.delete(id);
    const moved = { ...message, id: id + '-moved', parentFolderId: body.destinationId === 'inbox' ? inbox : 'archive-folder' };
    messages.set(moved.id, moved);
    return json(moved, 201);
  }
  return message ? json(message) : json({}, 404);
};
