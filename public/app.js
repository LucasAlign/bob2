import { photoPicker } from './photo.js';
import { createEveryday, intentFor, waitForWindows } from './everyday.js';
import { createGrants } from './grants.js';
import { liveGrants } from './live-grants.js';
import { homeCalendar, shortcuts } from './home.js';
import { productivityTools } from './productivity.js';
import { workStore } from './productivity-store.js';
import { workLibrary } from './work-library.js';
import { workspaceControls } from './workspace-ui.js';
import { grantCenter } from './grant-jobs-ui.js';
import { memoryView } from './memory.js';
import { clearConversation, facts, syncCompanion, thread } from './conversation.js';
import { helperSetup } from './helper.js';
import { computerFiles } from './computer-files.js';
import { checkIns, proactiveNotices } from './checkins.js';
import { fitToScreen, followConversation, sidePanel } from './chat-layout.js';
import { otherEmail } from './other-email.js';
import { keepSignedUp, notificationsScreen, offerNotifications, turnOffHere } from './push.js';
import { sortedEmail } from './alerts-ui.js';

const $ = id => document.getElementById(id);

// Each person's Bob work stays theirs, even on a shared computer. If someone else signed in on this
// browser, put the previous person's local copy away (it is already backed up to their own account)
// and bring this person's backup back automatically.
const me = await fetch('/api/status').then(response => response.ok ? response.json() : null).catch(() => null);
const owner = me?.account?.id;
const previousOwner = localStorage.getItem('bob-account');
if (owner && previousOwner !== owner) {
  if (previousOwner) {
    await turnOffHere(); // Notifications here were for the previous person.
    clearLocalWork();
  }
  sessionStorage.setItem('bob-restore-automatically', '1');
}
if (owner) localStorage.setItem('bob-account', owner);
// Bring back the ongoing conversation and everything Bob has learned, from this person's database.
await syncCompanion();

function clearLocalWork() {
  for (const key of Object.keys(localStorage)) if (key.startsWith('bob-')) localStorage.removeItem(key);
  sessionStorage.clear();
}
let currentId;
let currentPreview;
let pairingTimer;
let firstStatus = true;
let modelEnabled = false;
let asksLogged = false;
let currentView = 'home';
let productivity;
let savedWork = [];
let otherMail;
const work = workStore();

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
  // Signed out or the 30 days are up: go back to the sign-in page.
  if (response.status === 401 && result.signIn) location.assign('/');
  if (!response.ok) throw new Error(result.error ?? 'Bob could not complete the request.');
  return result;
}

// `main` opens home on its main screen instead of in the middle of the chat.
function openView(name, { navigate = true, focus = true } = {}) {
  if (!$(name)?.hasAttribute('data-view')) name = 'home';
  const calendarWasHidden = $('calendar').hidden;
  const previousView = currentView;
  currentView = name;
  if (name !== 'connections') {
    $('messages-pilot-token').value = '';
    $('messages-pilot-token-box').hidden = true;
  }
  document.body.dataset.screen = name;
  document.querySelectorAll('[data-view]').forEach(view => {
    view.hidden = view.id !== name;
  });
  document.querySelectorAll('[data-open-view]').forEach(link => {
    if (link.dataset.openView === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  $('tools-menu').open = false;
  if (navigate && location.hash !== (name === 'home' ? '' : '#' + name)) {
    // Counts the screens opened inside Bob, so Back never leaves Bob for another website.
    history.pushState({ screens: (history.state?.screens ?? 0) + 1 }, '', name === 'home' ? '/' : '#' + name);
  }
  // The browser's own Back button returns to home the way the person left it.
  if (name === 'home') {
    if (previousView !== 'home' && !$('ask').disabled && $('answer').hidden && !$('request-turn').hidden) {
      renderTranscript();
      $('request-turn').hidden = true;
    }
    follow.showMain(false);
  }
  follow.arrows();
  if (calendarWasHidden && !$('calendar').hidden && !firstStatus) calendar.show();
  if (focus) {
    window.scrollTo(0, 0);
    // On a phone, the main screen stays in full view instead of opening the keyboard.
    const heading = name === 'home' ? $('request') : $(name).querySelector('h2');
    if (name !== 'home') heading.tabIndex = -1;
    if (name !== 'home' || !matchMedia('(pointer: coarse)').matches) heading.focus({ preventScroll: true });
  }
  library.show(name);
  if (name === 'devices') linkedDevices.show();
  if (name === 'memory') showMemory();
  if (name === 'sorted') sorted.show();
  if (name === 'notifications') notifications.show();
  if (name === 'queue') return grantWork.show();
  return productivity?.show(name);
}

const library = workLibrary($, openView, template => productivity.startProject(template));
const linkedDevices = workspaceControls($, api);
const grantWork = grantCenter($, api, openView);
const showMemory = memoryView($, intentFor, organization => {
  selectGrant(organization);
  openView('grants');
});
const openEmail = id => {
  openView('home');
  follow.sent();
  return handle.openRecent({ source: 'email', id });
};
const sorted = sortedEmail({ $, api, openEmail, openView, demo: () => $('demo').checked });
const notifications = notificationsScreen({ $, openView });
const getShortcut = shortcuts($);
const calendar = homeCalendar({ $, api, onChange(label) {
  try { work.log(label); } catch { /* Calendar edits are saved independently of local activity. */ }
} });
document.querySelectorAll('[data-open-view]').forEach(link => link.addEventListener('click', event => {
  event.preventDefault();
  openView(link.dataset.openView);
}));
$('go-home').addEventListener('click', () => openView('home'));
$('go-chat').addEventListener('click', () => openView('home'));
$('go-back').addEventListener('click', () => {
  if (currentView !== 'home' && history.state?.screens) history.back();
  else openView('home');
});
window.addEventListener('popstate', () => openView(location.hash.slice(1), { navigate: false }));
// The grouped tool menu behaves like a lightweight app menu, not a separate screen.
const toolsMenu = $('tools-menu');
document.addEventListener('click', event => {
  if (toolsMenu.open && !toolsMenu.contains(event.target)) toolsMenu.open = false;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && toolsMenu.open) {
    toolsMenu.open = false;
    toolsMenu.querySelector('summary').focus();
  }
});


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

let messagesPilotLoading = false;
async function refreshMessagesPilot(enabled = true) {
  if (!enabled || messagesPilotLoading) {
    if (!enabled) $('messages-pilot-status').textContent = 'Sign in to pair a Mac.';
    return;
  }
  messagesPilotLoading = true;
  try {
    const state = await api('messages-pilot');
    $('messages-pilot-status').textContent = state.connected
      ? state.online ? 'Mac helper connected.' : 'Mac helper is waiting or offline; no complete coverage promised.'
      : 'Not connected.';
    $('messages-pilot-pair').hidden = state.connected;
    $('messages-pilot-revoke').hidden = !state.connected;
  } finally { messagesPilotLoading = false; }
}
$('messages-pilot-pair').addEventListener('click', async () => {
  const btn = $('messages-pilot-pair'); btn.disabled = true;
  try {
    const { token } = await api('messages-pilot/pair', { consent: 'selected-read-only-signals' });
    $('messages-pilot-token').value = token;
    $('messages-pilot-token-box').hidden = false;
    await refreshMessagesPilot();
  } catch (error) { $('messages-pilot-status').textContent = error.message; }
  finally { btn.disabled = false; }
});
$('messages-pilot-revoke').addEventListener('click', async () => {
  try {
    await api('messages-pilot/revoke', {});
    $('messages-pilot-token').value = '';
    $('messages-pilot-token-box').hidden = true;
    await refreshMessagesPilot();
    window.dispatchEvent(new Event('bob:proactive'));
  } catch (error) { $('messages-pilot-status').textContent = error.message; }
});

let smsPairPending = false;
async function refreshSmsPilot() {
  const state = await api('sms-pilot');
  if (state.enabled) { smsPairPending = false; $('sms-pilot-status').textContent = 'Texting connected. Send PING to ' + state.number + ' to test.'; }
  else if (!state.pending) { smsPairPending = false; $('sms-pilot-status').textContent = 'Not connected.'; }
  else if (!smsPairPending) $('sms-pilot-status').textContent = state.pending ? 'Waiting for your pairing text. Regenerate code if needed.' : 'Not connected.';
}
$('sms-pilot-pair').addEventListener('click', async () => {
  try {
    const result = await api('sms-pilot/pair', { consent:'dedicated-text-test' });
    smsPairPending = true;
    $('sms-pilot-status').textContent = 'Text ' + result.code + ' to ' + result.number + ' within 10 minutes.';
  } catch (error) { $('sms-pilot-status').textContent = error.message; }
});
$('sms-pilot-revoke').addEventListener('click', async () => {
  try { await api('sms-pilot/revoke', {}); smsPairPending = false; await refreshSmsPilot(); }
  catch (error) { $('sms-pilot-status').textContent = error.message; }
});
async function refresh() {
  const state = await api('status');
  const initial = firstStatus;
  const draftsChanged = JSON.stringify(savedWork) !== JSON.stringify(state.tasks);
  savedWork = state.tasks;
  modelEnabled = state.modelConfigured;
  $('model-status').textContent = modelEnabled
    ? 'Model assistance is on. Bob picks a quick or a deeper ' + (state.modelProvider ?? 'AI') + ' model for each request, checks your connected calendar, Gmail, and Drive when it helps, and sends request text, recent conversation, saved facts, photos you share, and a summary of open tasks to ' + (state.modelProvider === 'Claude' ? 'Anthropic' : state.modelProvider ?? 'the AI provider') + '. Every email, event, and task still waits for your approval.'
    : 'Bob is using built-in request matching and drafting.';
  const full = state.googleConnected && !state.googleNeedsReconnect;
  const ended = typeof state.googleEnded === 'string';
  showEnded(state);
  $('google-status').textContent = full ? 'Connected. Bob can read, write, and organize your Gmail and your Google calendars. Bob always asks before sending or deleting anything.' :
    ended ? 'Google ended Bob’s connection to ' + (state.googleEnded || 'your account') + '. Press Reconnect Google and pick the same account. Nothing was lost.' :
    state.googleNeedsReconnect ? 'Bob can do more now, such as deleting email and using all of your calendars. Press the button below and tick every box Google shows.' :
    state.googleCalendarConnected ? 'Google Calendar is connected. Connect Google email too if you want Bob to help with it.' :
    state.googleConfigured ? 'Connect Google so Bob can help with your Gmail and your calendar.' :
    state.signInRequired ? 'Google isn’t set up on this Bob yet.' : 'The pilot operator needs to configure Google. You can try demo mode now.';
  $('connect-google').hidden = full || !state.googleConfigured;
  $('connect-google').textContent = state.googleNeedsReconnect || ended ? 'Reconnect Google' : 'Connect Google email and calendar';
  $('connect-calendar').hidden = ended || state.googleConnected || state.googleCalendarConnected || !state.googleConfigured;
  $('connect-mail-search').hidden = ended || !state.googleConfigured || state.googleConnected || state.mailSearchConnected;
  // Several Google accounts are listed one by one. The first is the one Bob sends from unless told otherwise.
  const moreGoogle = (state.otherMail ?? []).filter(account => account.provider === 'google');
  const mainGoogle = state.googleConnected || state.googleCalendarConnected || state.mailSearchConnected;
  $('add-google').hidden = !state.googleConfigured || !(mainGoogle || moreGoogle.length);
  $('google-blocked').hidden = !state.googleConfigured;
  $('google-blocked-help').textContent = state.account?.admin ?
    'Google only lets in the addresses on its test list while Bob’s Google app is in Testing. In Google Cloud, open Google Auth Platform, then Audience. Under Test users, press Add users, type the exact Gmail address, and save. Then come back and try again. In Testing, Google also ends every connection after 7 days.' :
    'Google doesn’t know this address is allowed to use Bob yet. Tell the person who runs Bob the exact Gmail address you picked, and ask them to add it as a test user. Then try again.';
  $('google-list').hidden = !moreGoogle.length;
  $('google-list').replaceChildren(...(state.googleConnected && moreGoogle.length ? [accountRow(state.googleEmail ?? 'Your first Google account', 'main account', disconnectGoogle)] : []),
    ...moreGoogle.map(account => accountRow(account.email, account.reconnect ? 'needs to be connected again' : 'email and calendars', () => removeAccount(account), account.reconnect && '/auth/google/add?account=' + account.id)));
  if (!mainGoogle && !ended && moreGoogle.length) {
    $('google-status').textContent = 'Bob is using the Google accounts below.';
    $('connect-google').hidden = $('connect-calendar').hidden = $('connect-mail-search').hidden = true;
  }
  $('disconnect-google').hidden = !state.googleCalendarConnected && !state.googleConnected || (state.googleConnected && moreGoogle.length > 0);
  $('connect-drive-search').hidden = !state.googleConfigured || state.driveSearchConnected;
  $('disconnect-search').hidden = !state.separateSearch;
  $('connected-search-status').textContent = state.googleConfigured ?
    (state.driveSearchConnected ? 'Google Drive is connected. Bob can find your files there.' : state.driveEnded ? 'Google ended Bob’s connection to Google Drive. Connect it again below.' : 'Connect Google Drive so Bob can find your files there.') :
    'Google Drive needs Google setup on this Bob.';
  $('sms-pilot-section').hidden = !state.smsPilotAvailable;
  if (state.smsPilotAvailable) refreshSmsPilot().catch(() => {});
  $('messages-pilot-section').hidden = !state.messagesPilotEnabled;
  if (state.messagesPilotEnabled) refreshMessagesPilot().catch(() => {});
  $('device').textContent = state.device
    ? state.device.name + (state.device.online ? ' is connected' : ' is offline')
    : 'Set up your computer so Bob can find your files.';
  $('unpair').hidden = !state.device;
  otherMail?.render(state);
  filesAccess.render(state);
  $('account-row').hidden = !(state.account?.email || state.account?.login);
  $('admin-link').hidden = $('admin-nav').hidden = $('requests-nav').hidden = !state.account?.admin;
  $('asks-logged').hidden = !state.asksLogged;
  asksLogged = state.asksLogged === true;
  if (state.asksNotice) showAsksNotice();
  $('account-name').textContent = state.account?.email
    ? 'Signed in as ' + (state.account.name ? state.account.name + ' (' + state.account.email + ')' : state.account.email)
    : state.account?.login ? 'Signed in as ' + state.account.name : '';
  if (!state.pairingPending && pairingTimer) {
    clearInterval(pairingTimer);
    pairingTimer = null;
    $('pairing').hidden = true;
  }
  if (firstStatus) {
    firstStatus = false;
    // Sample emails and events are only for trying Bob without an account. Someone who signed in with
    // Google never sees them: until they connect Google, Bob asks them to connect instead.
    $('demo').checked = !state.signInRequired && !state.calendarConnected;
    $('demo').closest('label').hidden = Boolean(state.signInRequired);
    const needsGoogle = Boolean(state.signInRequired) && !state.googleConnected && !state.calendarConnected && !state.otherMail?.length && !ended;
    handle.headsUp({ needsGoogle, outlook: state.microsoftConfigured });
    // First time here: Bob introduces itself and asks a few friendly questions.
    if (!facts().length && !thread().length && !localStorage.getItem('bob-intro-done') && currentView === 'home') handle.introduce();
    // One request at a time: notifications are offered once the introduction and the first connection are done.
    else if (!needsGoogle) offerNotifications($);
  }
  calendar.update({ calendarConnected: state.calendarConnected });
  $('empty').hidden = state.tasks.length > 0;
  $('tasks').replaceChildren(...state.tasks.map(task => {
    const row = document.createElement('li');
    row.textContent = task.title + (task.mode === 'demo' ? ' (demo)' : '');
    if (task.status !== 'saved') {
      row.append(' (draft needs verification)');
    } else if (task.mode === 'live' && task.draftId?.startsWith('x_')) {
      row.append(' · in your Drafts folder');
    } else if (task.mode === 'live' && task.draftId) {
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
  if (initial && currentView === 'today') productivity?.show('today');
  else if (draftsChanged) productivity?.refreshDrafts();
  grantWork.poll();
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
$('sign-out').addEventListener('click', async () => {
  try {
    await linkedDevices.backupNow();
    await turnOffHere();
    await api('signout', {});
    clearLocalWork();
  } finally { location.assign('/'); }
});
$('unpair').addEventListener('click', async () => {
  try { await api('unpair', {}); await refresh(); }
  catch (error) { report(error); }
});
// Everyone is told, once, that the person who runs Bob can see their requests. It stays until they press OK.
function showAsksNotice() {
  const box = $('asks-notice');
  if (!box.hidden) return;
  const text = document.createElement('p');
  text.textContent = '👋 So Bob can get better, the person who runs Bob can now see what you ask and whether it worked. They can’t see Bob’s answers, your email, or your files there. Requests are deleted after 30 days.';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'quiet';
  ok.textContent = 'OK, got it';
  ok.addEventListener('click', () => { box.hidden = true; api('asks/told', {}).catch(() => { box.hidden = false; }); });
  box.replaceChildren(text, ok);
  box.hidden = false;
}
// On the main screen, because this can happen weekly and nothing else would show it.
function showEnded(state) {
  const lost = [...(typeof state.googleEnded === 'string' ? [[state.googleEnded || 'your Google account', '/auth/google']] : []),
    ...(state.otherMail ?? []).filter(account => account.provider === 'google' && account.reconnect).map(account => [account.email, '/auth/google/add?account=' + account.id]),
    ...(state.driveEnded ? [['Google Drive', '/auth/drive']] : [])];
  const box = $('google-ended');
  const key = JSON.stringify(lost);
  if (box.dataset.shown === key) return;
  box.dataset.shown = key;
  box.hidden = !lost.length;
  box.replaceChildren(...lost.flatMap(([name, href]) => {
    const text = document.createElement('p');
    text.textContent = '🔌 Google ended my connection to ' + name + ', so I can’t look there until you connect it again. Nothing was lost.';
    const link = document.createElement('a');
    link.className = 'button-link big-button primary';
    link.href = href;
    link.textContent = 'Reconnect ' + name;
    return [text, link];
  }));
}
function accountRow(email, note, disconnect, again) {
  const item = document.createElement('li');
  const label = document.createElement('span');
  label.textContent = email + ' · ' + note;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'quiet';
  button.textContent = 'Disconnect';
  button.setAttribute('aria-label', 'Disconnect ' + email);
  button.addEventListener('click', disconnect);
  item.append(label);
  if (again) {
    const link = document.createElement('a');
    link.className = 'action-link';
    link.href = again;
    link.textContent = 'Reconnect';
    item.append(link);
  }
  item.append(button);
  return item;
}
async function removeAccount(account) {
  if (!confirm('Disconnect ' + account.email + ' from Bob? Its emails and events stay where they are.')) return;
  try { await api('mail-accounts/remove', { id: account.id }); await refresh(); }
  catch (error) { $('google-status').textContent = error.message; }
}
$('disconnect-google').addEventListener('click', disconnectGoogle);
async function disconnectGoogle() {
  try { await api('disconnect-google', {}); await refresh(); }
  catch (error) { report(error); }
}
$('disconnect-search').addEventListener('click', async () => {
  try { await api('disconnect-search', {}); await refresh(); }
  catch (error) { report(error); }
});

const showLiveGrant = liveGrants($);
function openLiveGrant(organization, application) {
  showLiveGrant(organization, application);
  openView('live-grant');
}
$('grant-live-open').addEventListener('click', () => openLiveGrant($('grant-profile').value));

// One ongoing conversation, like texting a friend: earlier messages stay, with a day marker.
function renderTranscript(skip = 0) {
  const turns = thread();
  const shown = turns.slice(0, turns.length - skip).slice(-20);
  let lastDay = '';
  const nodes = [];
  for (const turn of shown) {
    const day = turn.created ? new Date(turn.created).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) : '';
    if (day && day !== lastDay) {
      const marker = document.createElement('p');
      marker.className = 'transcript-day';
      marker.textContent = day === new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) ? 'Today' : day;
      nodes.push(marker);
      lastDay = day;
    }
    const node = document.createElement('p');
    node.className = turn.role === 'user' ? 'request-turn' : 'reply-turn';
    node.textContent = turn.text;
    nodes.push(node);
  }
  $('transcript').replaceChildren(...nodes);
  $('transcript').scrollTop = $('transcript').scrollHeight;
  $('transcript').hidden = !shown.length;
  $('new-conversation').hidden = !turns.length;
}
$('new-conversation').addEventListener('click', () => {
  if (!confirm('Clear the conversation from the screen? Bob still remembers what it learned about you.')) return;
  clearConversation();
  $('request-turn').hidden = true;
  $('answer').hidden = true;
  renderTranscript();
  side.close();
  $('request').focus();
});
renderTranscript();

$('more-ideas').addEventListener('click', () => {
  const open = $('extra-ideas').hidden;
  $('extra-ideas').hidden = !open;
  $('more-ideas').setAttribute('aria-expanded', String(open));
  $('more-ideas').textContent = open ? 'Fewer ideas' : 'More ideas';
});

const calendarPreference = 'bob-home-calendar';
function showHomeCalendar(show) {
  $('calendar').classList.toggle('calendar-collapsed', !show);
  $('calendar-toggle').setAttribute('aria-expanded', String(show));
  $('calendar-toggle').textContent = show ? 'Hide calendar' : 'Show calendar';
}
showHomeCalendar(localStorage.getItem(calendarPreference) === 'shown');
$('calendar-toggle').addEventListener('click', () => {
  const show = $('calendar').classList.contains('calendar-collapsed');
  localStorage.setItem(calendarPreference, show ? 'shown' : 'hidden');
  showHomeCalendar(show);
});

const filesAccess = computerFiles({ api, $, refresh });
const handle = createEveryday({ $, api, filesAccess, refresh, openView, openFolder, getShortcut, openLiveGrant,
  onTurn: () => renderTranscript(2),
  async openProductivity(intent, speak) {
    if (intent.action === 'workflow') return library.run(intent.name);
    if (intent.action === 'note') return library.note({ text: intent.text });
    if (intent.action === 'grant-schedule' || intent.action === 'grant-check') {
      await openView('queue');
      return intent.action === 'grant-schedule' ? grantWork.schedule(intent) : grantWork.check();
    }
    return productivity.run(intent, speak);
  },
  logAsk: data => asksLogged ? api('asks', data).catch(() => {}) : null,
  prepareEvent: calendar.openEditor, removeEvent: calendar.removeEvent, modelEnabled: () => modelEnabled, submitProposal(intent) {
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

const selectGrant = createGrants($, (url, organization) => {
  if ($('ask').disabled) return;
  openView('home', { focus: false });
  $('request-turn').textContent = 'Inspect grant application ' + url;
  $('request-turn').hidden = false;
  handle('Inspect grant application ' + url, { organization });
}, openLiveGrant, grantWork.packet);

productivity = productivityTools({
  $, api, openView, calendar, store: work, savedWork: () => savedWork,
  openNote: row => library.note(row),
  openGrant(organization, application) {
    selectGrant(organization, application);
    openView('grants');
  },
  findFiles(query) {
    const keyword = query.replace(/["“”]/g, '').trim();
    if (!keyword) return;
    openView('home');
    $('request').value = 'Find a file called “' + keyword + '”';
    submitRequest();
  },
});
$('demo').addEventListener('change', () => { if (currentView === 'today') productivity.show('today'); });

function submitRequest(options = {}) {
  const input = $('request');
  const image = photos.get();
  const request = input.value.trim() || (image ? 'What can you tell me about this photo?' : '');
  if (!request || $('ask').disabled) return;
  if (image) { options = { ...options, image }; photos.clear(); }
  renderTranscript();
  const turn = $('request-turn');
  turn.textContent = request;
  turn.hidden = false;
  // The previous reply is now in the transcript. Never show it under the new message.
  $('answer').hidden = true;
  $('proposal-panel').hidden = true;
  input.value = '';
  follow.sent();
  handle(request, options);
}

const photos = photoPicker({ $ });

// One chat window: the conversation scrolls up, the message box stays at the bottom.
fitToScreen();
const follow = followConversation($, document.querySelector('main'));
function askBob(request) {
  if ($('ask').disabled) return;
  openView('home', { focus: false });
  $('request').value = request;
  submitRequest();
}
const side = sidePanel({
  $, api, openView,
  ask: askBob,
  drafts: () => savedWork,
  // Adds a reference to the message box, so the person can finish the sentence.
  mention(words) {
    openView('home', { focus: false });
    const input = $('request');
    const before = input.value.trim();
    input.value = (before ? before + ' ' : 'Tell me about ') + words + ' ';
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  },
  openRecent(item) {
    if ($('ask').disabled) return;
    openView('home', { focus: false });
    if (item.source === 'drive' && item.url) {
      window.open(item.url, '_blank', 'noopener');
      return;
    }
    renderTranscript();
    $('request-turn').textContent = (item.source === 'email' ? 'Open the email “' : 'Find “') + item.title + '”';
    $('request-turn').hidden = false;
    follow.sent();
    handle.openRecent(item);
  },
  quickAsks: [
    ['🔎 Find something I lost', () => askBob('Help me find something I lost')],
    ['✉️ What’s new in my email?', () => askBob('What’s new in my email?')],
    ['⏰ Set a reminder', () => { openView('home', { focus: false }); follow.sent(); handle.reminderPrompt(); }],
    ['📷 Explain a letter or bill', () => { openView('home', { focus: false }); follow.sent(); handle.letterPrompt(); }],
    ['📅 Plan my day', () => askBob('What needs my attention today?')],
  ],
});

$('request-form').addEventListener('submit', event => {
  event.preventDefault();
  submitRequest();
});
document.querySelectorAll('.prompt-suggestions button[data-request]').forEach(button => {
  button.addEventListener('click', () => {
    if ($('ask').disabled) return;
    $('request').value = button.dataset.request;
    $('request-form').requestSubmit();
  });
});
$('suggest-reminder').addEventListener('click', () => { if (!$('ask').disabled) { follow.sent(); handle.reminderPrompt(); } });
$('suggest-letter').addEventListener('click', () => { if (!$('ask').disabled) { follow.sent(); handle.letterPrompt(); } });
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
const mailLink = new URLSearchParams(location.search).get('mail');
if (google || mailLink) history.replaceState(null, '', '/');
const [initialView, viewQuery] = location.hash.slice(1).split('?');
if (initialView === 'devices' && viewQuery) {
  linkedDevices.invitation(new URLSearchParams(viewQuery).get('invite') ?? '');
  history.replaceState(null, '', '/#devices');
}
// A tapped email notification opens that email, with the sorted list one step back.
const alertEmail = url => {
  const [view, query] = new URL(url, location.origin).hash.slice(1).split('?');
  return view === 'sorted' ? new URLSearchParams(query).get('email') : null;
};
const tappedEmail = alertEmail(location.href);
if (tappedEmail) history.replaceState(null, '', '/#sorted');
navigator.serviceWorker?.addEventListener('message', event => {
  const url = event.data?.open;
  if (typeof url !== 'string' || !url.startsWith('/#')) return;
  const email = alertEmail(url);
  if (email) openEmail(email);
  else openView(url.slice(2).split('?')[0]);
});
openView(google || mailLink ? 'connections' : initialView, { navigate: Boolean(google || mailLink), focus: false });
const helper = helperSetup({
  api, $,
  onConnected: () => refresh().then(() => Promise.all([otherMail?.helperReady(), filesAccess.helperReady()])).catch(() => {}),
  onAllFiles() {
    openView('connections');
    window.dispatchEvent(new Event('bob:files'));
  },
  ask: request => {
    openView('home');
    $('request').value = request;
    $('request-form').requestSubmit();
  },
});
// Reminders and check-ins: a card on the home screen when one is due.
checkIns({
  api, $,
  onReply: question => {
    openView('home');
    renderTranscript();
    $('request').placeholder = 'Tell Bob how it went…';
    $('request').focus();
  },
}).start();
proactiveNotices({ api, $, openView, openEmail }).start();
otherMail = otherEmail({ api, $, refresh, onConnected: () => helper.offer().catch(() => {}) });
refresh().then(() => {
  if (tappedEmail) openEmail(tappedEmail);
  if (mailLink) $('other-mail-title').scrollIntoView({ block: 'start' });
  if (mailLink === 'error') $('other-mail-status').textContent = 'Outlook didn’t finish connecting. Please try again.';
  if (mailLink === 'approval') $('other-mail-status').textContent = 'Your workplace has to allow Bob before this Outlook account can connect. Ask the person who looks after your work email to approve Bob, then try again.';
  if (mailLink === 'connected') {
    $('other-mail-status').textContent = '🎉 Outlook is connected, with its email and calendar.';
    return helper.offer();
  }
  if (google === 'error') $('google-status').textContent = 'Google didn’t finish connecting. Try again, and tick every box on the page where Google asks what Bob can do.';
  if (google === 'added') $('google-status').textContent = '🎉 Your other Google account is connected, with its email and calendars.';
  // Right after someone connects Gmail, the next thing they need is the computer helper.
  if (['connected', 'added', 'mail'].includes(google)) return helper.offer();
}).catch(report);
keepSignedUp();
window.addEventListener('bob:push', () => localStorage.removeItem('bob-push-later'));
setInterval(() => {
  if (!pairingTimer && !document.hidden) refresh().catch(() => {});
}, 8000);
setInterval(() => {
  if (!document.hidden && ['today', 'queue'].includes(currentView)) grantWork.poll(currentView === 'queue');
}, 2000);
