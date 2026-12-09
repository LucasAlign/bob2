import { restoreSnapshot, syncDirection, takeSnapshot } from './workspace-data.js';

const baseKey = 'bob-linked-workspace-base';
const serialize = data => JSON.stringify(data, null, 0);

async function fingerprint(data) {
  const sorted = Object.fromEntries(Object.keys(data).sort().map(key => [key, data[key]]));
  const json = serialize(sorted);
  if (json === '{}') return json;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
}

export function workspaceControls($, api) {
  let current;
  let busy = false;
  const notify = message => { $('workspace-status').textContent = message; };

  function render(linked) {
    current = linked;
    $('workspace-link-controls').hidden = !linked;
    $('workspace-join-controls').hidden = Boolean(linked);
    $('workspace-owner-controls').hidden = !linked?.owner;
    $('workspace-leave').hidden = !linked || linked.owner;
    $('workspace-conflict').hidden = true;
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    $('devices').setAttribute('aria-busy', 'true');
    try { await operation(); }
    catch (error) { notify(error.message); }
    finally { busy = false; $('devices').removeAttribute('aria-busy'); }
  }

  async function remember(row, hash) {
    localStorage.setItem(baseKey, JSON.stringify({ id: row.id, revision: row.revision, local: hash ?? await fingerprint(row.data) }));
    render(row);
  }

  async function pull(row) {
    const hash = await fingerprint(row.data);
    restoreSnapshot(row.data);
    await remember(row, hash);
    sessionStorage.setItem('bob-workspace-notice', 'Linked work is up to date.');
    location.reload();
  }

  async function push(row, data) {
    const { workspace } = await api('workspace/save', { revision: row.revision, data });
    await remember(workspace);
    notify('Published this device’s latest work.');
  }

  async function reconcile(row) {
    render(row);
    if (!row) { notify('This browser is not linked.'); return; }
    const data = takeSnapshot();
    const local = await fingerprint(data);
    const remote = await fingerprint(row.data);
    const prior = JSON.parse(localStorage.getItem(baseKey));
    const direction = syncDirection({ local, remote, base: prior?.id === row.id ? prior : null, revision: row.revision });
    if (direction === 'same') { await remember(row, local); notify('Linked work is up to date.'); }
    else if (direction === 'pull') await pull(row);
    else if (direction === 'push') await push(row, data);
    else {
      $('workspace-conflict').hidden = false;
      notify('Both copies have changes. Choose which version to keep, or download this device’s copy first.');
    }
  }

  $('workspace-create').addEventListener('click', () => run(async () => {
    const { workspace } = await api('workspace/create', { data: takeSnapshot() });
    await remember(workspace);
    notify('Workspace created. Invite another device when you’re ready.');
  }));
  $('workspace-join').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      const { workspace } = await api('workspace/join', { code: $('workspace-code').value.trim() });
      $('workspace-code').value = '';
      await reconcile(workspace);
    });
  });
  $('workspace-invite').addEventListener('click', () => run(async () => {
    const { code } = await api('workspace/invite', {});
    $('workspace-invitation').hidden = false;
    $('workspace-link').value = location.origin + '/#devices?invite=' + encodeURIComponent(code);
    $('workspace-link').select();
    notify('Invitation ready. It works once and expires in 10 minutes.');
  }));
  $('workspace-copy').addEventListener('click', () => run(async () => {
    await navigator.clipboard.writeText($('workspace-link').value);
    notify('Invitation copied.');
  }));
  $('workspace-sync').addEventListener('click', () => run(async () => reconcile((await api('workspace')).workspace)));
  $('workspace-use-remote').addEventListener('click', () => run(async () => {
    if (!confirm('Replace this browser’s Bob work with the linked copy?')) return;
    const { workspace } = await api('workspace');
    if (!workspace) throw new Error('This browser is no longer linked.');
    await pull(workspace);
  }));
  $('workspace-use-local').addEventListener('click', () => run(async () => {
    if (current && confirm('Replace the linked workspace with this device’s copy?')) await push(current, takeSnapshot());
  }));
  $('workspace-backup').addEventListener('click', () => run(async () => {
    const url = URL.createObjectURL(new Blob([serialize(takeSnapshot())], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Bob-workspace.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
  $('workspace-restore').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      if (current) throw new Error('Restore the backup in an unlinked browser.');
      const file = $('workspace-backup-file').files[0];
      if (!file || file.size > 5_000_000) throw new Error('Choose a Bob backup under 5 MB.');
      if (!confirm('Replace this browser’s current Bob work with the selected backup?')) return;
      restoreSnapshot(JSON.parse(await file.text()));
      sessionStorage.setItem('bob-workspace-notice', 'Backup restored.');
      location.reload();
    });
  });
  $('workspace-revoke').addEventListener('click', () => run(async () => {
    if (!confirm('Unlink all other devices from this workspace?')) return;
    await api('workspace/revoke', {});
    $('workspace-link').value = '';
    $('workspace-invitation').hidden = true;
    notify('Other devices unlinked.');
  }));
  $('workspace-leave').addEventListener('click', () => run(async () => {
    await api('workspace/leave', {});
    localStorage.removeItem(baseKey);
    render(null);
    notify('This browser is unlinked. Its local copy is still available.');
  }));
  // Automatic backup of this browser's work to the Bob server.
  let backups = false;
  const backupKey = 'bob-last-backup';
  const timeLabel = iso => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  async function backup() {
    if (!backups) return;
    const data = takeSnapshot();
    const hash = await fingerprint(data);
    if (hash === '{}' || hash === sessionStorage.getItem(backupKey)) return;
    try {
      const { saved } = await api('backup', { data });
      sessionStorage.setItem(backupKey, hash);
      $('backup-status').textContent = 'Backed up to this Bob server automatically · ' + timeLabel(saved);
    } catch { /* The next change retries. */ }
  }
  async function startBackups() {
    let found = null;
    try { found = (await api('backup')).backup; } catch { /* Backups stay off until the server answers. */ }
    if (found) $('backup-status').textContent = 'Backed up to this Bob server automatically · ' + timeLabel(found.saved);
    const empty = await fingerprint(takeSnapshot()) === '{}';
    if (found?.items && empty && sessionStorage.getItem('bob-restore-automatically')) {
      sessionStorage.removeItem('bob-restore-automatically');
      try {
        const { backup: saved } = await api('backup/restore');
        if (saved?.data) { restoreSnapshot(saved.data); location.reload(); return; }
      } catch { /* fall back to the banner */ }
    }
    if (found?.items && empty) {
      $('restore-when').textContent = timeLabel(found.saved);
      $('restore-banner').hidden = false;
      return;
    }
    backups = true;
    backup();
  }
  $('restore-backup').addEventListener('click', () => run(async () => {
    const { backup: saved } = await api('backup/restore');
    if (!saved?.data) throw new Error('The backup is no longer available.');
    restoreSnapshot(saved.data);
    sessionStorage.setItem('bob-workspace-notice', 'Backup restored.');
    location.reload();
  }));
  $('restore-skip').addEventListener('click', () => {
    $('restore-banner').hidden = true;
    backups = true;
  });
  setInterval(backup, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') backup(); });
  startBackups();

  return {
    backupNow: backup,
    invitation(code) { $('workspace-code').value = code; },
    show() {
      run(async () => {
        render((await api('workspace')).workspace);
        const notice = sessionStorage.getItem('bob-workspace-notice');
        if (notice) { sessionStorage.removeItem('bob-workspace-notice'); notify(notice); }
      });
    },
  };
}
