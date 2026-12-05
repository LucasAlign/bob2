const allowedOrigins = new Set(['http://localhost:3210', 'http://127.0.0.1:3210']);
const requestKey = windowId => 'bob-grant-' + windowId;
const popup = chrome.runtime.getURL('popup.html');

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === 'prepare' && sender.tab && sender.frameId === 0 && allowedOrigins.has(sender.origin)) {
    const profile = message.profile;
    if (typeof profile?.facts?.name !== 'string' || !Array.isArray(profile.answers) || typeof message.requestId !== 'string') return;
    const key = requestKey(sender.tab.windowId);
    chrome.storage.session.set({ [key]: {
      id: message.requestId,
      bobTab: sender.tab.id,
      profile,
      application: message.application ?? null,
      expires: Date.now() + 15 * 60 * 1000,
    } }).then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (sender.url !== popup || !Number.isInteger(message?.windowId)) return;
  const key = requestKey(message.windowId);
  if (message.type === 'pending') {
    chrome.storage.session.get(key).then(async entries => {
      const request = entries[key];
      if (!request) return null;
      if (request.expires <= Date.now()) {
        await chrome.storage.session.remove(key);
        return null;
      }
      const bobTab = await chrome.tabs.get(request.bobTab).catch(() => null);
      return bobTab?.windowId === message.windowId ? request : null;
    }).then(reply, () => reply(null));
    return true;
  }
  if (message.type === 'clear') {
    chrome.storage.session.get(key).then(entries => {
      if (entries[key]?.id === message.id) return chrome.storage.session.remove(key);
    }).then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (message.type === 'checkpoint') {
    chrome.storage.session.get(key).then(async entries => {
      const request = entries[key];
      if (request?.id !== message.id || !request.application || request.expires <= Date.now()) return false;
      const checkpoint = await chrome.tabs.sendMessage(request.bobTab, {
        type: 'save-progress', id: request.id, page: message.page,
      });
      if (!checkpoint) return false;
      const latest = (await chrome.storage.session.get(key))[key];
      if (latest?.id === request.id) {
        latest.application.pages = [...latest.application.pages.filter(row => row.key !== checkpoint.key), checkpoint].slice(-30);
        await chrome.storage.session.set({ [key]: latest });
      }
      return true;
    }).then(ok => reply({ ok }), () => reply({ ok: false }));
    return true;
  }
});

chrome.windows.onRemoved.addListener(windowId => {
  chrome.storage.session.remove(requestKey(windowId)).catch(() => {});
});
