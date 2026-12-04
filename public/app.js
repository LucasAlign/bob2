import { createEveryday, waitForWindows } from './everyday.js';
import { createGrants } from './grants.js';
import { liveGrants } from './live-grants.js';
import { homeCalendar, shortcuts } from './home.js';

const $ = id => document.getElementById(id);
let currentId;
let currentPreview;
let pairingTimer;
let firstStatus = true;
let modelEnabled = false;
let currentView = 'home';

function notice(message, error = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
}

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Bob could not complete the request.');
  return result;
}

function openView(name, { navigate = true, focus = true } = {}) {
  if (!$(name)?.hasAttribute('data-view')) name = 'home';
  const calendarWasHidden = $('calendar').hidden;
  currentView = name;
  document.querySelectorAll('[data-view]').forEach(view => {
    view.hidden = view.id !== name && !(name === 'home' && view.id === 'calendar');
  });
  document.querySelectorAll('[data-open-view]').forEach(link => {
    if (link.dataset.openView === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  $('tools-menu').open = false;
  if (navigate && location.hash !== (name === 'home' ? '' : '#' + name)) {
    history.pushState(null, '', name === 'home' ? '/' : '#' + name);
  }
  if (calendarWasHidden && !$('calendar').hidden && !firstStatus) calendar.show();
  if (focus) {
    window.scrollTo(0, 0);
    const heading = name === 'home' ? $('request') : $(name).querySelector('h2');
    if (name !== 'home') heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}

const getShortcut = shortcuts($);
const calendar = homeCalendar({ $, api });
document.querySelectorAll('[data-open-view]').forEach(link => link.addEventListener('click', event => {
  event.preventDefault();
  openView(link.dataset.openView);
}));
window.addEventListener('popstate', () => openView(location.hash.slice(1), { navigate: false }));

async function openFolder() {
  const { id } = await api('open-folder', {});
  await waitForWindows(api, id);
}

$('file-manager').addEventListener('click', async () => {
  const button = $('file-manager');
  const status = $('file-manager-status');
  button.disabled = true;
  status.textContent = 'Opening Bob’s folder on Windows…';
  try {
    await openFolder();
    status.textContent = 'Opened Bob’s folder in Windows Explorer.';
  } catch (error) {
    status.textContent = error.message;
  } finally { button.disabled = false; }
});

async function refresh() {
  const state = await api('status');
  modelEnabled = state.modelConfigured;
  $('model-status').textContent = modelEnabled
    ? 'GPT-5.4 mini is on. Bob sends request text to OpenAI to interpret requests and write drafts.'
    : 'Bob is using built-in request matching and drafting.';
  $('google-status').textContent = state.googleConnected ? 'Gmail and Google Calendar connected.' :
    state.calendarConnected ? 'Google Calendar connected.' :
    state.googleConfigured ? 'Connect Google Calendar to view and edit your events.' :
    'The pilot operator needs to configure Google. You can try demo mode now.';
  $('connect-google').hidden = state.googleConnected || !state.googleConfigured;
  $('connect-calendar').hidden = state.calendarConnected || !state.googleConfigured;
  $('disconnect-google').hidden = !state.calendarConnected;
  $('device').textContent = state.device
    ? state.device.name + (state.device.online ? ' is connected' : ' is offline')
    : 'Pair your PC to find and open files in a folder you choose.';
  $('unpair').hidden = !state.device;
  if (!state.pairingPending && pairingTimer) {
    clearInterval(pairingTimer);
    pairingTimer = null;
    $('pairing').hidden = true;
  }
  if (firstStatus) {
    firstStatus = false;
    $('demo').checked = !state.calendarConnected;
  }
  calendar.update({ googleConnected: state.calendarConnected });
  $('empty').hidden = state.tasks.length > 0;
  $('tasks').replaceChildren(...state.tasks.map(task => {
    const row = document.createElement('li');
    row.textContent = task.title + (task.mode === 'demo' ? ' (demo)' : '');
    if (task.status !== 'saved') {
      row.append(' (draft needs verification)');
    } else if (task.mode === 'live') {
      const link = document.createElement('a');
      link.href = 'https://mail.google.com/mail/#drafts';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = ' Gmail Drafts';
      row.append(' · ', link);
    } else if (task.preview) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = task.preview.subject;
      const message = document.createElement('p');
      message.textContent = task.preview.body;
      details.append(summary, message);
      row.append(details);
    }
    return row;
  }));
}

function report(error) {
  $('connection-message').textContent = error.message;
  if (currentView === 'home') {
    $('answer').hidden = false;
    $('answer-status').textContent = error.message;
  }
}
$('pair').addEventListener('click', async () => {
  try {
    const { code } = await api('pair', {});
    $('code').textContent = code;
    $('pairing').hidden = false;
    clearInterval(pairingTimer);
    const expires = Date.now() + 300000;
    pairingTimer = setInterval(() => {
      if (Date.now() > expires) {
        clearInterval(pairingTimer);
        pairingTimer = null;
        $('pairing').hidden = true;
        return;
      }
      refresh().catch(report);
    }, 2000);
  } catch (error) { report(error); }
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('code').textContent);
    $('connection-message').textContent = 'Pairing code copied.';
  } catch { $('connection-message').textContent = 'Select and copy the pairing code above.'; }
});
$('unpair').addEventListener('click', async () => {
  try { await api('unpair', {}); await refresh(); }
  catch (error) { report(error); }
});
$('disconnect-google').addEventListener('click', async () => {
  try { await api('disconnect-google', {}); await refresh(); }
  catch (error) { report(error); }
});

const showLiveGrant = liveGrants($);
function openLiveGrant(organization) {
  showLiveGrant(organization);
  openView('live-grant');
}
$('grant-live-open').addEventListener('click', () => openLiveGrant($('grant-profile').value));

const handle = createEveryday({ $, api, refresh, openView, openFolder, getShortcut, openLiveGrant,
  prepareEvent: calendar.openEditor, modelEnabled: () => modelEnabled, submitProposal(intent) {
  $('proposal-panel').hidden = false;
  $('proposal-panel').open = true;
  $('recipient').value = intent.recipient;
  $('keyword').value = intent.keyword;
  if (intent.recipient) $('workflow').requestSubmit();
  else {
    notice('Who should I follow up with? Enter their email address.');
    $('recipient').focus();
  }
} });

createGrants($, (url, organization) => {
  if ($('ask').disabled) return;
  openView('home', { focus: false });
  $('request-turn').textContent = 'Inspect grant application ' + url;
  $('request-turn').hidden = false;
  handle('Inspect grant application ' + url, { organization });
});

function submitRequest(options) {
  const input = $('request');
  const request = input.value.trim();
  if (!request || $('ask').disabled) return;
  const turn = $('request-turn');
  turn.textContent = request;
  turn.hidden = false;
  $('proposal-panel').hidden = true;
  input.value = '';
  handle(request, options);
}

$('request-form').addEventListener('submit', event => {
  event.preventDefault();
  submitRequest();
});
document.querySelectorAll('.prompt-suggestions button').forEach(button => {
  button.addEventListener('click', () => {
    if ($('ask').disabled) return;
    $('request').value = button.dataset.request;
    $('request-form').requestSubmit();
  });
});
$('request').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('request-form').requestSubmit();
  }
});

const Recognizer = window.SpeechRecognition || window.webkitSpeechRecognition;
$('voice-note').textContent = Recognizer ? '' : 'Type your request or use your keyboard’s dictation.';
if (Recognizer) {
  const recognition = new Recognizer();
  let listening = false;
  let ready = false;
  let failed = false;
  recognition.lang = 'en-US';
  recognition.onstart = () => {
    listening = true;
    $('mic').setAttribute('aria-label', 'Stop listening');
    $('mic').title = 'Stop listening';
    $('mic').setAttribute('aria-pressed', 'true');
    $('orb').classList.add('listening');
    $('voice-note').textContent = 'Listening…';
  };
  recognition.onresult = event => {
    $('request').value = event.results[0][0].transcript;
    ready = Boolean($('request').value.trim());
  };
  recognition.onerror = () => {
    failed = true;
    $('voice-note').textContent = 'Voice input was unavailable. Try again or type your request.';
  };
  recognition.onend = () => {
    listening = false;
    $('mic').setAttribute('aria-label', 'Start listening');
    $('mic').title = 'Start listening';
    $('mic').setAttribute('aria-pressed', 'false');
    $('orb').classList.remove('listening');
    if (failed) return;
    $('voice-note').textContent = ready ? '' : 'I didn’t catch that. Try again or type your request.';
    if (ready) submitRequest({ voice: true });
  };
  $('mic').addEventListener('click', () => {
    try {
      if (listening) return recognition.stop();
      window.speechSynthesis?.cancel();
      ready = false;
      failed = false;
      recognition.start();
    } catch {
      $('voice-note').textContent = 'Voice input was unavailable. Try again or type your request.';
    }
  });
} else {
  $('mic').hidden = true;
}

$('workflow').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('prepare').disabled) return;
  $('prepare').disabled = true;
  $('review').hidden = true;
  currentId = null;
  currentPreview = null;
  notice('Looking for the latest matching file on Windows…');
  try {
    const { id } = await api('start', {
      recipient: $('recipient').value,
      keyword: $('keyword').value,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      demo: $('demo').checked,
    });
    const deadline = Date.now() + 65000;
    let result;
    while (!result && Date.now() < deadline) {
      ({ result } = await api('search?id=' + encodeURIComponent(id)));
      if (!result) await new Promise(resolve => setTimeout(resolve, 1200));
    }
    if (!result || result.error) throw new Error(result?.error ?? 'Windows took too long to respond.');
    if (!result.file) throw new Error('No matching proposal in the shared folder. Try a different file name.');
    notice('Found ' + result.file.name + '. Checking availability…');
    const preview = await api('preview', { id });
    currentId = id;
    currentPreview = preview;
    $('proposal').textContent = preview.file.name + ' · ' + new Date(preview.file.modified).toLocaleDateString();
    const availability = {
      mutual: 'Both calendars checked.',
      own: 'Your calendar only. The client’s availability is unknown.',
      demo: 'Sample availability.',
    };
    $('availability').textContent = availability[preview.calendar] + ' ' +
      (preview.times.length ? preview.times.join(' · ') : 'No open times found.');
    $('to').textContent = preview.recipient;
    $('subject').value = preview.subject;
    $('message').value = preview.body;
    $('save').textContent = preview.demo ? 'Save demo draft and task' : 'Save Gmail draft and task';
    $('save').disabled = false;
    $('review').hidden = false;
    notice('Your draft is ready to review.');
  } catch (error) {
    report(error);
  } finally { $('prepare').disabled = false; }
});

$('review').addEventListener('submit', async event => {
  event.preventDefault();
  if (!currentId || $('save').disabled) return;
  $('save').disabled = true;
  try {
    await api('commit', { id: currentId, subject: $('subject').value, body: $('message').value });
    notice(currentPreview.demo ? 'Demo draft and task saved in Bob.' : 'Draft saved to Gmail and task saved in Bob.');
    await refresh();
  } catch (error) {
    report(error);
    $('save').disabled = false;
  }
});

const google = new URLSearchParams(location.search).get('google');
if (google) history.replaceState(null, '', '/');
openView(google ? 'connections' : location.hash.slice(1), { navigate: Boolean(google), focus: false });
refresh().then(() => {
  if (google === 'error') $('google-status').textContent = 'Google could not connect. Check that the requested permissions were approved.';
}).catch(report);
setInterval(() => {
  if (!pairingTimer && !document.hidden) refresh().catch(() => {});
}, 8000);
