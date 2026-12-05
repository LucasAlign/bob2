import { organizationOptions, organizations } from './grants.js';
import { grantApplications, savePageProgress } from './grant-application-store.js';

const sessionKey = 'bob-live-grant-session';

function prepareExtension(requestId, profile, application) {
  return new Promise(resolve => {
    function done(ok) {
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      resolve(ok);
    }
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin) return;
      const reply = event.data;
      if (reply?.channel === 'bob-live-grant:prepared' && reply.requestId === requestId) done(reply.ok === true);
    }
    const timeout = setTimeout(() => done(false), 1800);
    window.addEventListener('message', receive);
    window.postMessage({ channel: 'bob-live-grant:prepare', requestId, profile, application }, location.origin);
  });
}

window.addEventListener('message', event => {
  if (event.source !== window || event.origin !== location.origin || event.data?.channel !== 'bob-live-grant:progress') return;
  const { requestId, page, messageId } = event.data;
  let checkpoint;
  try {
    const session = JSON.parse(sessionStorage.getItem(sessionKey));
    if (session?.id !== requestId || !session.application) return;
    const saved = savePageProgress(session.organization, session.application, page);
    checkpoint = saved.pages.find(row => row.key === page.key);
    window.dispatchEvent(new Event('bob-grant-progress'));
  } catch { /* Keep the page filled and let the extension report a saving failure. */
  } finally {
    window.postMessage({ channel: 'bob-live-grant:progress-saved', messageId, checkpoint }, location.origin);
  }
});

export function liveGrants($) {
  const select = $('live-grant-profile');
  const start = $('live-grant-start');
  const status = $('live-grant-status');
  const setup = $('live-grant-setup');
  const applications = $('live-grant-application');
  const link = $('live-grant-link');
  let preparing = false;
  let lastProfile = '';
  function renderApplications(selection) {
    const rows = grantApplications(select.value);
    applications.replaceChildren(new Option('Autofill without tracking', ''),
      ...rows.map(row => new Option(row.title, row.id)));
    $('live-grant-application-label').hidden = !rows.length;
    const row = rows.find(entry => entry.id === selection);
    applications.value = row?.id ?? '';
    link.hidden = !row?.link;
    if (row?.link) link.href = row.link;
    else link.removeAttribute('href');
  }
  function show(organization = lastProfile, application) {
    const profiles = organizations();
    const choice = profiles.find(profile => profile.id === organization)?.id ?? (profiles.length === 1 ? profiles[0].id : '');
    organizationOptions(select, profiles, choice);
    select.disabled = preparing || !profiles.length;
    start.disabled = preparing || !choice;
    status.textContent = profiles.length ? '' : 'Save an organization in Grants to get started.';
    renderApplications(application ?? sessionStorage.getItem('bob-active-grant:' + choice));
  }
  select.addEventListener('change', () => {
    lastProfile = select.value;
    start.disabled = !select.value;
    status.textContent = '';
    renderApplications(sessionStorage.getItem('bob-active-grant:' + select.value));
  });
  applications.addEventListener('change', () => { renderApplications(applications.value); status.textContent = ''; });
  $('live-grant-form').addEventListener('submit', async event => {
    event.preventDefault();
    const profile = organizations().find(profile => profile.id === select.value);
    if (!profile || preparing) return;
    lastProfile = profile.id;
    const row = grantApplications(profile.id).find(entry => entry.id === applications.value);
    preparing = select.disabled = start.disabled = applications.disabled = true;
    status.textContent = 'Connecting to Bob Grant Autofill…';
    const id = crypto.randomUUID();
    const application = row && {
      title: row.title,
      origin: row.link ? new URL(row.link).origin : '',
      approved: (row.drafts ?? []).filter(draft => draft.forAutofill && draft.text.trim()),
      pages: row.pages ?? [],
    };
    sessionStorage.setItem(sessionKey, JSON.stringify({ id, organization: profile.id, application: row?.id }));
    const ready = await prepareExtension(id, { facts: profile.facts, answers: profile.answers }, application);
    preparing = select.disabled = start.disabled = applications.disabled = false;
    if (ready) {
      status.textContent = 'Ready for ' + profile.facts.name + '. Switch to the application tab in this window, then click Bob Grant Autofill.';
      setup.open = false;
    } else {
      status.textContent = 'Bob Grant Autofill did not respond. Load the extension in Chrome or Edge, then reload Bob.';
      setup.open = true;
    }
  });
  show();
  return show;
}
