// "Let Bob use all my files": the person says Yes on the computer itself, and can take it back here.
import { waitForWindows } from './everyday.js';

export function computerFiles({ api, $, refresh }) {
  let device = null;
  let afterHelper = false;

  // Asks on the computer. `report` shows what to do meanwhile. Resolves true once the person has said Yes.
  async function connect(report) {
    afterHelper = false;
    const { id, computer, needsHelper } = await api('files/connect', {});
    if (needsHelper) {
      afterHelper = true;
      report('First, set up the Bob helper on your computer. Then Bob will ask about your files there.');
      window.dispatchEvent(new Event('bob:helper'));
      return false;
    }
    report('Look at the screen of ' + computer + '. A small window called “Bob” should appear there within a few seconds. Press Yes in it. If you don’t see it, look behind your other windows.');
    await waitForWindows(api, id, 155000);
    await refresh();
    return true;
  }

  const report = message => { $('files-status').textContent = message; };
  async function start() {
    $('files-allow').disabled = true;
    try { if (await connect(report)) report('🎉 Bob can now use the files on your whole computer. Try: “Find the article I wrote last week.”'); }
    catch (error) { report(error.message); }
    finally { $('files-allow').disabled = false; }
  }
  $('files-allow').addEventListener('click', start);
  $('files-stop').addEventListener('click', async () => {
    try {
      await api('files/forget', {});
      report('Okay. Bob now only searches Documents, Desktop, Downloads, and Pictures, and can’t read, move, or delete files.');
      await refresh();
    } catch (error) { report(error.message); }
  });
  window.addEventListener('bob:files', () => { $('files-title').scrollIntoView({ block: 'start' }); start(); });

  return {
    connect,
    // Before reading, moving, or deleting: asks for the Yes if it hasn't been given.
    ensure: async report => !device?.online || device.allFiles || !device.canUseAllFiles || connect(report),
    helperReady() { if (afterHelper) return start(); },
    render(state) {
      device = state.device;
      const on = Boolean(device?.allFiles);
      $('files-allow').hidden = on;
      $('files-stop').hidden = !on;
      $('files-about').textContent = on ?
        'Bob can search every drive in ' + device.name + ', read documents, and move files. Bob always asks before deleting, and deleted files go to the Recycle Bin.' :
        'Bob searches Documents, Desktop, Downloads, and Pictures. Let Bob use all your files to search the whole computer, read documents for you, and move files. Bob always asks before deleting anything.';
    },
  };
}
