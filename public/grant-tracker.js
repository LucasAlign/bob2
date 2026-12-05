import { applicationUrl, attachmentList, grantApplications, updateApplication } from './grant-application-store.js';
import { keyFor } from '../extension/grant-matching.js';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

export function grantTracker($, onSelect, openLive, openPacket) {
  let organization = '';
  let id = '';
  const picker = $('tracked-grant');
  const status = $('grant-track-status');
  const active = () => grantApplications(organization).find(row => row.id === id);

  function save(edit) {
    try {
      const updated = updateApplication(organization, id, edit);
      window.dispatchEvent(new Event('bob-grant-change'));
      return updated;
    }
    catch (error) { status.textContent = error.name === 'QuotaExceededError' ? 'This browser is out of storage.' : error.message; return null; }
  }

  function renderProgress() {
    const row = active();
    const list = $('tracked-progress');
    list.replaceChildren();
    $('tracked-resume').hidden = !row;
    $('tracked-packet').hidden = !row;
    if (!row) return;
    const ready = row.attachments.filter(item => item.ready).length;
    const questions = new Set((row.questions ?? '').split('\n').map(keyFor).filter(Boolean));
    for (const draft of row.drafts ?? []) {
      if (draft.text.trim()) questions.delete(keyFor(draft.question));
    }
    const unanswered = questions.size;
    const date = row.deadline ? new Date(row.deadline + 'T00:00:00') : null;
    const current = new Date();
    current.setHours(0, 0, 0, 0);
    const deadline = date ? (date < current && !['Submitted', 'Closed'].includes(row.stage) ? 'Deadline passed · ' : 'Due ') +
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date) : 'No deadline saved';
    list.append(element('p', deadline + ' · ' + ready + '/' + row.attachments.length + ' attachments ready · ' +
      unanswered + ' unanswered · ' + (row.pages?.length ?? 0) + ' browser pages saved'));
    for (const page of (row.pages ?? []).slice().reverse()) {
      list.append(element('p', (page.title || page.site) + ' · ' + page.values.length + ' saved fields'));
    }
  }

  function renderAttachments(row) {
    $('tracked-attachments-list').replaceChildren(...(row?.attachments ?? []).map(item => {
      const label = element('label');
      label.className = 'check';
      const check = element('input');
      check.type = 'checkbox';
      check.checked = item.ready;
      check.addEventListener('change', () => {
        const saved = save(prior => ({ ...prior, attachments: prior.attachments.map(current =>
          current.name === item.name ? { ...current, ready: check.checked } : current) }));
        if (!saved) check.checked = !check.checked;
        renderProgress();
      });
      label.append(check, ' ' + item.name);
      return label;
    }));
  }

  function show(selection) {
    id = selection;
    if (organization && id) sessionStorage.setItem('bob-active-grant:' + organization, id);
    const rows = grantApplications(organization);
    picker.replaceChildren(new Option('General grant drafting', ''),
      ...rows.map(row => new Option(row.title + (row.deadline ? ' · ' + row.deadline : ''), row.id)));
    const row = active();
    picker.value = row?.id ?? '';
    $('tracked-title').value = row?.title ?? '';
    $('tracked-link').value = row?.link ?? '';
    $('tracked-deadline').value = row?.deadline ?? '';
    $('tracked-stage').value = row?.stage ?? 'Drafting';
    $('tracked-attachments').value = (row?.attachments ?? []).map(item => item.name).join('\n');
    $('tracked-editor').open = false;
    $('tracked-editor-title').textContent = row ? 'Edit grant details' : 'Add a grant to track';
    status.textContent = '';
    renderAttachments(row);
    renderProgress();
    onSelect(row);
  }

  picker.addEventListener('change', () => {
    if (!picker.value) sessionStorage.removeItem('bob-active-grant:' + organization);
    show(picker.value);
  });
  $('tracked-new').addEventListener('click', () => {
    sessionStorage.removeItem('bob-active-grant:' + organization);
    show('');
    $('tracked-editor').open = true;
    $('tracked-title').focus();
  });
  $('tracked-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!organization) return;
    const title = $('tracked-title').value.trim();
    if (!title) { status.textContent = 'Enter a grant name.'; return; }
    let link;
    try { link = applicationUrl($('tracked-link').value); }
    catch (error) { status.textContent = error.message; return; }
    const details = { title, link, deadline: $('tracked-deadline').value, stage: $('tracked-stage').value };
    const existing = id;
    id ||= crypto.randomUUID();
    const saved = save(prior => ({
      ...prior, ...details, attachments: attachmentList($('tracked-attachments').value, prior?.attachments),
    }));
    if (!saved) { id = existing; return; }
    show(saved.id);
    status.textContent = 'Grant saved.';
  });
  $('tracked-resume').addEventListener('click', () => {
    const row = active();
    if (row) openLive(organization, row.id);
  });
  $('tracked-packet').addEventListener('click', () => {
    const row = active();
    if (row) openPacket(organization, row.id);
  });

  return {
    setOrganization(value) {
      organization = value;
      $('grant-tracker').hidden = !organization;
      show(sessionStorage.getItem('bob-active-grant:' + organization) ?? '');
    },
    active,
    select: show,
    updateDrafts(edit) {
      if (!active()) return;
      const result = save(prior => ({ ...prior, ...edit(prior) }));
      renderProgress();
      return result;
    },
    renderProgress,
  };
}
