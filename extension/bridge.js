(() => {
  if (!['http://localhost:3210', 'http://127.0.0.1:3210'].includes(location.origin)) return;

  window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const { channel, requestId, profile, application } = event.data ?? {};
    if (channel !== 'bob-live-grant:prepare' || typeof requestId !== 'string') return;
    let ok = false;
    try {
      ({ ok } = await chrome.runtime.sendMessage({ type: 'prepare', requestId, profile, application }));
    } catch { /* The extension may have been reloaded. */ }
    window.postMessage({ channel: 'bob-live-grant:prepared', requestId, ok }, location.origin);
  });

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'save-progress') return;
    const messageId = crypto.randomUUID();
    const timeout = setTimeout(() => finish(), 3000);
    function finish(checkpoint) {
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      reply(checkpoint ?? null);
    }
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin) return;
      if (event.data?.channel === 'bob-live-grant:progress-saved' && event.data.messageId === messageId) finish(event.data.checkpoint);
    }
    window.addEventListener('message', receive);
    window.postMessage({ channel: 'bob-live-grant:progress', messageId, requestId: message.id, page: message.page }, location.origin);
    return true;
  });
})();
