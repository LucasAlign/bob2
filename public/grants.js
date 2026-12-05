import { facts, grantAnswer, keyFor } from '../extension/grant-matching.js';
import { evidenceFor, grantSources, sourcesFor } from './grant-sources.js';
import { grantTracker } from './grant-tracker.js';
export { grantAnswer, grantPrefill } from '../extension/grant-matching.js';

const storageKey = 'bob-organizations-v1';
const maxAnswerLength = 3000;
export function organizations() {
  try {
    const rows = JSON.parse(localStorage.getItem(storageKey));
    return Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string' && typeof row.facts?.name === 'string' && Array.isArray(row.answers)) : [];
  } catch { return []; }
}

export function editOrganization(id, edit) {
  const rows = organizations();
  const current = rows.find(row => row.id === id);
  if (!current) throw new Error('This organization is no longer available.');
  const next = edit(current);
  localStorage.setItem(storageKey, JSON.stringify(rows.map(row => row.id === id ? next : row)));
  return next;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function option(value, label) {
  const node = element('option', label);
  node.value = value;
  return node;
}

export function organizationOptions(select, profiles, current = '') {
  select.replaceChildren(option('', profiles.length ? 'Choose an organization' : 'Add an organization first'),
    ...profiles.map(profile => option(profile.id, profile.facts.name)));
  select.value = current;
}

export function createGrants($, openApplication, openLive, openPacket) {
  const selector = $('grant-profile');
  const form = $('grant-profile-form');
  const workbench = $('grant-workbench');
  const questions = $('grant-questions');
  const results = $('grant-results');
  const profileStatus = $('grant-profile-status');
  const draftStatus = $('grant-draft-status');
  const saved = $('grant-saved');
  let current = '';
  let profiles = organizations();
  const active = () => organizations().find(profile => profile.id === current);
  const showSources = grantSources($);
  const tracker = grantTracker($, row => {
    questions.value = row?.questions ?? '';
    renderDrafts(row?.drafts ?? []);
  }, openLive, openPacket);
  window.addEventListener('bob-grant-progress', tracker.renderProgress);
  const inputs = facts.map(([id, title, , multiline]) => {
    const label = element('label', title);
    const input = element(multiline ? 'textarea' : 'input');
    input.name = id;
    input.id = 'org-' + id;
    input.maxLength = multiline ? maxAnswerLength : 250;
    if (multiline) input.rows = 3;
    else if (id === 'email') input.type = 'email';
    else if (id === 'phone') input.type = 'tel';
    input.required = id === 'name';
    label.append(input);
    $(multiline ? 'grant-narratives' : 'grant-facts').append(label);
    return input;
  });

  function persist(next) {
    localStorage.setItem(storageKey, JSON.stringify(next));
    profiles = next;
    window.dispatchEvent(new Event('bob-grant-change'));
  }

  function replaceProfile(profile) {
    profiles = organizations();
    persist(profiles.some(existing => existing.id === profile.id)
      ? profiles.map(existing => existing.id === profile.id ? profile : existing)
      : [...profiles, profile]);
  }

  function renderSaved(profile) {
    const rows = profile?.answers ?? [];
    $('grant-saved-panel').hidden = !rows.length;
    saved.replaceChildren(...rows.map(row => {
      const item = element('li');
      const forget = element('button', 'Forget answer');
      forget.type = 'button';
      forget.className = 'quiet';
      forget.setAttribute('aria-label', 'Forget answer to ' + row.question);
      forget.addEventListener('click', () => {
        try {
          replaceProfile({ ...profile, answers: rows.filter(entry => entry !== row) });
          renderSaved(active());
          profileStatus.textContent = 'Saved answer removed.';
        } catch { profileStatus.textContent = 'This browser could not update the saved answers.'; }
      });
      item.append(element('strong', row.question), element('p', row.text), forget);
      return item;
    }));
  }

  function switchProfile(id) {
    current = id;
    const profile = active();
    organizationOptions(selector, profiles, current);
    for (const input of inputs) input.value = profile?.facts[input.name] ?? '';
    $('grant-profile-heading').textContent = profile ? 'Organization facts' : 'New organization';
    $('grant-answers-form').hidden = !profile;
    $('grant-needs-profile').hidden = Boolean(profile);
    showSources(profile ? id : '');
    tracker.setOrganization(profile ? id : '');
    profileStatus.textContent = '';
    renderSaved(profile);
  }

  selector.addEventListener('change', () => switchProfile(selector.value));
  $('grant-new').addEventListener('click', () => {
    switchProfile('');
    $('org-name').focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(inputs.map(input => [input.name, input.value.trim()]));
    if (!values.name) {
      profileStatus.textContent = 'Enter the organization’s name.';
      $('org-name').focus();
      return;
    }
    const profile = active();
    const id = profile?.id ?? crypto.randomUUID();
    try { replaceProfile({ id, facts: values, answers: profile?.answers ?? [] }); }
    catch { profileStatus.textContent = 'This browser could not save the profile.'; return; }
    if (!profile) switchProfile(id);
    else {
      organizationOptions(selector, profiles, current);
      renderSaved(active());
    }
    profileStatus.textContent = values.name + ' saved.';
  });

  function renderDrafts(rows) {
    draftStatus.textContent = '';
    results.replaceChildren(...rows.map(({ question, text, basis, historical, forAutofill }) => {
      const item = element('li');
      const label = element('label', question);
      const draft = element('textarea');
      draft.value = text;
      draft.rows = 4;
      draft.maxLength = maxAnswerLength;
      label.append(draft);
      const source = element('p', basis ? (historical ? 'Past source · ' + basis + ' · Check that this still applies.' :
        'From ' + basis) : text ? 'Your draft' : 'Needs information from you.');
      source.className = 'muted';
      const includeLabel = element('label', ' Use this answer in browser autofill');
      includeLabel.className = 'check';
      includeLabel.hidden = !tracker.active();
      const include = element('input');
      include.type = 'checkbox';
      include.checked = Boolean(forAutofill);
      include.disabled = !text.trim();
      includeLabel.prepend(include);
      function saveCurrentDraft() {
        tracker.updateDrafts(prior => ({
          drafts: (prior.drafts ?? []).map(row => row.question === question ?
            { ...row, text: draft.value, forAutofill: include.checked } : row),
        }));
      }
      draft.addEventListener('input', () => {
        include.checked = false;
        include.disabled = !draft.value.trim();
        saveCurrentDraft();
      });
      include.addEventListener('change', saveCurrentDraft);
      const actions = element('div');
      actions.className = 'grant-actions';
      const copy = element('button', 'Copy answer');
      const remember = element('button', 'Remember this answer');
      for (const button of [copy, remember]) {
        button.type = 'button';
        button.className = 'quiet';
      }
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(draft.value); draftStatus.textContent = 'Answer copied.'; }
        catch { draft.focus(); draft.select(); draftStatus.textContent = 'The answer is selected for you to copy.'; }
      });
      remember.addEventListener('click', () => {
        const text = draft.value.trim();
        if (!text) { draft.focus(); return; }
        const latest = active();
        const answers = latest.answers.filter(entry => keyFor(entry.question) !== keyFor(question));
        try {
          replaceProfile({ ...latest, answers: [...answers, { question, text }] });
          renderSaved(active());
          source.textContent = 'Saved for ' + latest.facts.name + '.';
          draftStatus.textContent = 'Answer saved for reuse.';
        } catch { draftStatus.textContent = 'This browser could not save the answer.'; }
      });
      actions.append(copy, remember);
      item.append(label, source, includeLabel, actions);
      return item;
    }));
  }

  questions.addEventListener('input', () => tracker.updateDrafts(() => ({ questions: questions.value })));
  $('grant-answers-form').addEventListener('submit', event => {
    event.preventDefault();
    const profile = active();
    if (!profile) return;
    const prompts = [...new Set(questions.value.split('\n').map(line => line.trim()).filter(Boolean))];
    if (!prompts.length || prompts.length > 20 || prompts.some(prompt => prompt.length > 1000)) {
      draftStatus.textContent = 'Enter up to 20 questions, one per line, with up to 1,000 characters each.';
      return;
    }
    const existing = new Map((tracker.active()?.drafts ?? []).map(row => [keyFor(row.question), row]));
    const documents = sourcesFor(profile.id);
    const rows = prompts.map(question => {
      const prior = existing.get(keyFor(question));
      if (prior?.text.trim()) return { ...prior, question };
      const approved = grantAnswer(profile, question);
      const suggestion = approved ?? evidenceFor(documents, question);
      return { question, text: suggestion?.text ?? '', basis: suggestion?.source ?? '', historical: !approved && Boolean(suggestion) };
    });
    tracker.updateDrafts(() => ({ questions: questions.value, drafts: rows }));
    renderDrafts(rows);
    const answered = rows.filter(row => row.text.trim()).length;
    draftStatus.textContent = answered + ' of ' + rows.length + ' questions have a draft.';
  });

  $('grant-url-form').addEventListener('submit', event => {
    event.preventDefault();
    openApplication($('grant-url').value.trim(), current);
  });
  switchProfile(profiles[0]?.id ?? '');
  workbench.hidden = false;
  return (organization, application) => {
    profiles = organizations();
    switchProfile(organization);
    if (application !== undefined) tracker.select(application);
  };
}
