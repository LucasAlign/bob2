import { organizationOptions, organizations } from './grants.js';

function prepareExtension(profile) {
  const requestId = crypto.randomUUID();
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
    window.postMessage({ channel: 'bob-live-grant:prepare', requestId, profile }, location.origin);
  });
}

export function liveGrants($) {
  const select = $('live-grant-profile');
  const start = $('live-grant-start');
  const status = $('live-grant-status');
  const setup = $('live-grant-setup');
  let preparing = false;
  let lastProfile = '';
  function show(organization = lastProfile) {
    const profiles = organizations();
    const choice = profiles.find(profile => profile.id === organization)?.id ?? (profiles.length === 1 ? profiles[0].id : '');
    organizationOptions(select, profiles, choice);
    select.disabled = preparing || !profiles.length;
    start.disabled = preparing || !choice;
    status.textContent = profiles.length ? '' : 'Save an organization in Grants to get started.';
  }
  select.addEventListener('change', () => {
    lastProfile = select.value;
    start.disabled = !select.value;
    status.textContent = '';
  });
  $('live-grant-form').addEventListener('submit', async event => {
    event.preventDefault();
    const profile = organizations().find(profile => profile.id === select.value);
    if (!profile || preparing) return;
    lastProfile = profile.id;
    preparing = select.disabled = start.disabled = true;
    status.textContent = 'Connecting to Bob Grant Autofill…';
    const ready = await prepareExtension({ facts: profile.facts, answers: profile.answers });
    preparing = select.disabled = start.disabled = false;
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
