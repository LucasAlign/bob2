(() => {
  if (!['http://localhost:3210', 'http://127.0.0.1:3210'].includes(location.origin)) return;

  window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const { channel, requestId, profile } = event.data ?? {};
    if (channel !== 'bob-live-grant:prepare' || typeof requestId !== 'string') return;
    let ok = false;
    try {
      ({ ok } = await chrome.runtime.sendMessage({ type: 'prepare', profile }));
    } catch { /* The extension may have been reloaded. */ }
    window.postMessage({ channel: 'bob-live-grant:prepared', requestId, ok }, location.origin);
  });
})();
