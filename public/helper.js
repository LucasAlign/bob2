// The big "set up my computer" step. Bob offers it right after Gmail connects, from Connections,
// and whenever a search could not look at the user's files. It detects the helper connecting on its own.
const laterKey = 'bob-helper-later';
const laterDays = 7;
const pollEvery = 2000;
const giveUpAfter = 15 * 60000;

export function helperSetup({ api, $, onConnected, onAllFiles, ask }) {
  const dialog = $('helper-dialog');
  const status = $('helper-status');
  let timer = null;
  let started = 0;
  let downloaded = false;

  const isWindows = () => /Windows/i.test(navigator.userAgent);

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  function showDone() {
    stop();
    $('helper-setup').hidden = true;
    $('helper-done').hidden = false;
    localStorage.removeItem(laterKey);
    $('helper-done-title').focus();
    onConnected?.();
  }

  async function check() {
    if (Date.now() - started > giveUpAfter) {
      stop();
      status.textContent = 'Bob stopped waiting. Click “Download the helper” to try again.';
      return;
    }
    try {
      const state = await api('status');
      if (state.device?.online) return showDone();
      if (downloaded) status.textContent = 'Waiting for your computer… open the file you just downloaded.';
    } catch { /* keep waiting quietly; the next check may work */ }
  }

  function watch() {
    started = Date.now();
    stop();
    timer = setInterval(check, pollEvery);
  }

  function open() {
    $('helper-setup').hidden = false;
    $('helper-done').hidden = true;
    $('helper-not-windows').hidden = isWindows();
    downloaded = false;
    status.textContent = '';
    if (!dialog.open) dialog.showModal();
    $('helper-title').focus();
    watch();
  }

  function close() {
    stop();
    if (dialog.open) dialog.close();
  }

  // Offered automatically only when the computer is not connected and the user didn't say "Not now" recently.
  async function offer() {
    const later = Number(localStorage.getItem(laterKey) ?? 0);
    if (Date.now() - later < laterDays * 86400000) return false;
    const state = await api('status');
    if (state.device?.online) return false;
    open();
    return true;
  }

  $('helper-download').addEventListener('click', () => {
    downloaded = true;
    status.textContent = 'Downloading… now open the file called “Bob helper setup”.';
    watch();
  });
  $('helper-later').addEventListener('click', () => {
    localStorage.setItem(laterKey, String(Date.now()));
    close();
  });
  $('helper-close').addEventListener('click', close);
  $('helper-try').addEventListener('click', () => {
    close();
    ask?.('Find the article I wrote last week');
  });
  $('helper-all-files').addEventListener('click', () => {
    close();
    onAllFiles?.();
  });
  dialog.addEventListener('close', stop);
  $('helper-open').addEventListener('click', open);
  window.addEventListener('bob:helper', open);

  return { open, offer, close };
}
