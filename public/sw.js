// Bob's service worker. It only shows notifications the server pushes, so they arrive with Bob closed.
// It doesn't cache pages: Bob always loads fresh from the server.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Where a tap leads. Only pages inside Bob.
function local(value) {
  try {
    const url = new URL(String(value ?? '/'), self.location.origin);
    return url.origin === self.location.origin ? url.pathname + url.hash : '/';
  } catch { return '/'; }
}

self.addEventListener('push', event => {
  let message = {};
  try { message = event.data?.json() ?? {}; } catch { message = { body: event.data?.text() }; }
  const options = {
    body: String(message.body ?? 'You have a reminder.'),
    tag: String(message.tag ?? 'bob'),
    renotify: true,
    requireInteraction: Boolean(message.id),
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    data: { id: message.id ?? null, url: local(message.url) },
  };
  // Android and desktop show these buttons; iPhone shows the reminder and opens Bob when tapped.
  if (message.id && message.actions) options.actions = [{ action: 'done', title: 'Done' }, { action: 'snooze', title: 'In 1 hour' }];
  event.waitUntil(self.registration.showNotification(String(message.title ?? 'Bob'), options));
});

async function act(path, body) {
  try {
    await fetch('/api/' + path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { /* Bob shows the reminder again next time it's opened */ }
}

self.addEventListener('notificationclick', event => {
  const { id, url = '/' } = event.notification.data ?? {};
  event.notification.close();
  if (id && event.action === 'done') return event.waitUntil(act('checkins/done', { id }));
  if (id && event.action === 'snooze') return event.waitUntil(act('checkins/snooze', { id, minutes: 60 }));
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = open.find(client => new URL(client.url).origin === self.location.origin && new URL(client.url).pathname === '/');
    if (!existing) return self.clients.openWindow(url);
    existing.postMessage({ open: url });
    return existing.focus();
  })());
});
