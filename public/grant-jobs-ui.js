import { organizations } from './grants.js';
import { grantApplications } from './grant-application-store.js';
import { sourcesFor } from './grant-sources.js';
import { cleanGrants, packetHtml } from './grant-job-data.js';
import { keyFor } from '../extension/grant-matching.js';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function button(label, run) {
  const result = element('button', label);
  result.type = 'button';
  result.className = 'quiet';
  result.addEventListener('click', run);
  return result;
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = element('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function grantCenter($, api, openView) {
  const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const state = { schedule: null, jobs: [] };
  const editor = $('packet-editor');
  let packet;
  let published = '';
  let publication = Promise.resolve();
  let previous = '';
  let updating = false;
  let jobAction = false;
  let selected = '';
  let selectedVersion = '';
  let scheduleVersion;
  const notify = message => { $('queue-status').textContent = message; };
  $('queue-zone').value = zone();

  function currentGrants() {
    return cleanGrants(organizations().flatMap(profile => grantApplications(profile.id)
      .map(row => ({ ...row, organization: profile.facts.name }))));
  }

  function publish() {
    const pending = publication.then(async () => {
      const grants = currentGrants();
      const data = JSON.stringify(grants);
      if (published === data) return;
      await api('grant-jobs/publish', { grants });
      published = data;
    });
    publication = pending.catch(() => {});
    return pending;
  }

  function renderSchedule() {
    const config = state.schedule;
    const status = $('queue-schedule-status');
    const version = JSON.stringify(config);
    if (scheduleVersion !== version) {
      scheduleVersion = version;
      if (config) {
        $('queue-weekday').value = String(config.weekday);
        $('queue-time').value = config.time;
        $('queue-days').value = config.days;
        $('queue-zone').value = config.zone;
      }
    }
    $('queue-pause').hidden = !config?.enabled;
    status.textContent = !config ? 'Weekly checks are off.' : !config.enabled ? 'Weekly checks are paused.' :
      'Next check ' + new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium', timeStyle: 'short', timeZone: config.zone,
      }).format(config.next) + ' (' + config.zone + ').';
  }

  function renderResult() {
    const job = state.jobs.find(row => row.id === selected);
    const result = job?.result;
    const version = JSON.stringify(job);
    if (selectedVersion === version) return;
    selectedVersion = version;
    $('queue-result').hidden = !result;
    const body = $('queue-result-body');
    const controls = $('queue-result-actions');
    body.replaceChildren();
    controls.replaceChildren();
    if (!result) return;
    $('queue-result-title').textContent = job.title;
    if (job.kind === 'deadline' || job.status === 'Failed') {
      body.append(element('p', result.summary));
      const list = element('ul');
      for (const check of result.alerts ?? []) {
        const row = element('li');
        row.append(element('strong', check.title + ' · ' + check.organization),
          element('p', (check.overdue ? 'Overdue ' : 'Due ') + check.deadline),
          element('p', check.missing.length ? 'Still needed: ' + check.missing.join(', ') : 'All listed attachments are marked ready.'));
        list.append(row);
      }
      body.append(list);
      return;
    }
    body.append(element('p', result.organization + (result.deadline ? ' · Due ' + result.deadline : '')), element('h4', 'Draft answers'));
    for (const answer of result.drafts) body.append(element('strong', answer.question), element('p', answer.text || 'Needs an answer.'),
      element('p', answer.basis ? 'Source: ' + answer.basis : ''));
    body.append(element('h4', 'Budget excerpts'));
    if (!result.budget.length) body.append(element('p', 'No budget source selected.'));
    for (const row of result.budget) body.append(element('p', row.text + '\nSource: ' + row.source));
    body.append(element('h4', 'Attachment checklist'));
    for (const file of result.attachments) body.append(element('p', file.name + ' · ' + (file.ready ? 'Marked ready' : 'Still needed')));
    if (job.status === 'Needs review') {
      controls.append(button('Mark packet ready', () => act('approve', { id: job.id }, 'Packet is ready to download.')));
    } else if (job.status === 'Ready') {
      const markup = packetHtml(result);
      controls.append(button('Download print-ready packet', () => download('grant-packet.html', markup, 'text/html')));
      const label = element('label', 'Files to include in ZIP');
      const files = element('input');
      files.type = 'file';
      files.multiple = true;
      label.append(files);
      controls.append(label, button('Download packet ZIP', async () => {
        try {
          const originals = [...files.files];
          if (originals.length > 30 || originals.reduce((sum, file) => sum + file.size, 0) > 35_000_000) {
            throw new Error('Choose up to 30 files totaling less than 35 MB.');
          }
          const { zipSync, strToU8 } = await import('/vendor/fflate.js');
          const entries = { 'grant-packet.html': strToU8(markup) };
          for (const [i, file] of originals.entries()) {
            const name = file.name.replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(0, 150) || 'attachment';
            entries['attachments/' + (i + 1) + '-' + name] = new Uint8Array(await file.arrayBuffer());
          }
          download('grant-packet.zip', zipSync(entries, { level: 0 }), 'application/zip');
          notify('Packet ZIP prepared on this device.');
        } catch (error) { notify(error.message); }
      }));
    }
  }

  function render(force = false) {
    const version = JSON.stringify(state);
    if (!force && previous === version) return;
    previous = version;
    renderSchedule();
    const alerts = state.jobs.filter(job => job.kind === 'deadline' && !job.seen && job.result?.alerts?.length).length;
    const count = alerts + state.jobs.filter(job => job.status === 'Needs review').length;
    $('queue-nav-count').hidden = !count;
    $('queue-nav-count').textContent = '(' + count + ')';
    $('today-grant-alert').hidden = !alerts;
    $('today-grant-alert').textContent = alerts === 1 ? '1 grant alert' : alerts + ' grant alerts';
    $('queue-items').replaceChildren(...state.jobs.map(job => {
      const row = element('li');
      const copy = element('div');
      copy.append(element('strong', job.title), element('p', job.status + ' · ' + new Date(job.created).toLocaleString()));
      row.append(copy);
      if (job.result) row.append(button('Open result', () => {
        selected = job.id;
        renderResult();
        if (!job.seen && job.kind === 'deadline') act('seen', { id: job.id });
      }));
      if (['Queued', 'Needs review'].includes(job.status)) {
        row.append(button('Cancel', () => act('cancel', { id: job.id }, 'Work canceled.')));
      }
      return row;
    }));
    if (!state.jobs.length) $('queue-items').append(element('li', 'No work has been queued.'));
    renderResult();
  }

  async function poll(visible = false) {
    if (updating || jobAction) return;
    updating = true;
    try {
      const result = await api('grant-jobs');
      if (jobAction) return;
      Object.assign(state, result);
      if (state.schedule?.enabled && !jobAction) await publish();
      render();
    } catch (error) { if (visible) notify(error.message); }
    finally { updating = false; }
  }

  async function act(name, input, message, sync = false) {
    if (jobAction) return;
    jobAction = true;
    try {
      if (sync) await publish();
      const result = await api('grant-jobs/' + name, input);
      if (message) notify(message);
      Object.assign(state, await api('grant-jobs'));
      render();
      return result;
    } catch (error) { notify(error.message); return null; }
    finally { jobAction = false; }
  }

  $('queue-refresh').addEventListener('click', () => poll(true));
  window.addEventListener('bob-grant-change', () => {
    if (state.schedule?.enabled) publish().catch(() => {});
  });
  $('queue-pause').addEventListener('click', () => act('pause', {}, 'Weekly checks paused.'));
  $('queue-run').addEventListener('click', () => act('enqueue', { kind: 'deadline', zone: zone() }, 'Deadline check queued.', true));
  $('queue-schedule-form').addEventListener('submit', event => {
    event.preventDefault();
    act('schedule', { weekday: Number($('queue-weekday').value), time: $('queue-time').value,
      days: Number($('queue-days').value), zone: $('queue-zone').value.trim() }, 'Schedule saved.', true);
  });
  $('packet-close').addEventListener('click', () => editor.close());
  $('packet-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!packet || jobAction) return;
    const { organization, row } = packet;
    const source = sourcesFor(organization.id).find(entry => entry.id === $('packet-budget').value);
    const drafts = new Map((row.drafts ?? []).map(item => [keyFor(item.question), item]));
    for (const question of (row.questions ?? '').split('\n').map(text => text.trim()).filter(Boolean)) {
      if (!drafts.has(keyFor(question))) drafts.set(keyFor(question), { question, text: '' });
    }
    const result = await act('enqueue', { kind: 'packet', packet: {
      title: row.title, organization: organization.facts.name, deadline: row.deadline, attachments: row.attachments,
      drafts: [...drafts.values()], budget: (source?.passages ?? []).slice(0, 30).map(passage => ({
        text: passage.text, source: source.name + ' · ' + passage.location,
      })),
    } }, 'Application packet queued.');
    if (!result) { $('packet-status').textContent = $('queue-status').textContent; return; }
    selected = result.id;
    editor.close();
    openView('queue');
  });

  return {
    poll,
    show() {
      render(true);
      return poll(true);
    },
    async schedule(intent) {
      await poll(true);
      $('queue-scheduler').open = true;
      if (intent.weekday !== undefined) $('queue-weekday').value = String(intent.weekday);
      if (intent.time) $('queue-time').value = intent.time;
      $('queue-weekday').focus();
    },
    check() { return act('enqueue', { kind: 'deadline', zone: zone() }, 'Deadline check queued.', true); },
    packet(organizationId, id) {
      const organization = organizations().find(row => row.id === organizationId);
      const row = grantApplications(organizationId).find(application => application.id === id);
      if (!organization || !row) return;
      packet = { organization, row };
      const sources = sourcesFor(organizationId);
      $('packet-grant-name').textContent = row.title + ' · ' + organization.facts.name;
      $('packet-budget').replaceChildren(new Option('No budget source', ''), ...sources.map(source => new Option(source.name, source.id)));
      $('packet-budget').value = sources.find(source => /budget/i.test(source.name))?.id ?? '';
      $('packet-status').textContent = '';
      editor.showModal();
    },
  };
}
