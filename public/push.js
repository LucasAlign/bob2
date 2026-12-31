// Notifications on this phone or computer (Web Push), so Bob can reach the person while it's closed:
// signing this browser up or off, the offer on the main screen, and the Notifications screen.

const fromBase64 = value => {
  const text = value.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(text + '='.repeat((4 - text.length % 4) % 4));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
};

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const iPhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function deviceName() {
  const agent = navigator.userAgent;
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent) || iPhone()) return 'iPad';
  if (/Android/.test(agent)) return 'Android phone';
  if (/Windows/.test(agent)) return 'Windows computer';
  if (/Mac/.test(agent)) return 'Mac';
  return 'This device';
}

async function post(path, body) {
  const response = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Bob couldn’t do that just now.');
  return data;
}

async function registration() {
  return navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

const deviceKey = 'bob-push-device';
const deviceWord = () => deviceName().toLowerCase().replace('iphone', 'iPhone').replace('ipad', 'iPad').replace('mac', 'Mac').replace('windows computer', 'computer').replace('android phone', 'phone').replace('this device', 'device');
const blockedHelp = () => 'Notifications are blocked for Bob on this ' + deviceWord() + '. ' + (iPhone()
  ? 'Open the Settings app, tap Notifications, tap Bob, and switch on Allow Notifications. Then come back here.'
  : 'Press the small icon to the left of Bob’s web address, choose Allow next to Notifications, and then reload Bob.');
const iPhoneSteps = ['Tap the Share button (the square with an arrow pointing up).', 'Tap “Add to Home Screen”, then “Add”.', 'Open Bob from the new icon on your Home Screen.', 'Press “Turn on notifications” there.'];

// 'on', 'off', 'blocked', 'install' (an iPhone needs Bob on its Home Screen first), or 'unsupported'.
async function pushState() {
  if (!pushSupported()) return iPhone() && !installed() ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'off';
  const worker = await navigator.serviceWorker.getRegistration('/');
  return await worker?.pushManager.getSubscription() ? 'on' : 'off';
}

async function register(subscription) {
  const { device } = await post('push/subscribe', { subscription: subscription.toJSON(), label: deviceName(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  localStorage.setItem(deviceKey, device.id);
}

// Stops notifications in this browser: on sign-out, when someone else signs in, or when removed from the list.
export async function turnOffHere() {
  try {
    const worker = await navigator.serviceWorker?.getRegistration('/');
    await (await worker?.pushManager.getSubscription())?.unsubscribe();
  } catch { /* Nothing was signed up. */ }
  localStorage.removeItem(deviceKey);
}

// On opening Bob: tells the server this device's current address and time zone, so alerts keep arriving after
// travel or a browser update. A device that was removed from the list stays off.
export async function keepSignedUp() {
  try {
    if (await pushState() !== 'on') return;
    const saved = localStorage.getItem(deviceKey);
    const { devices } = await (await fetch('/api/push')).json();
    if (saved && !devices.some(device => device.id === saved)) return await turnOffHere();
    const worker = await navigator.serviceWorker.getRegistration('/');
    await register(await worker.pushManager.getSubscription());
  } catch { /* Tried again next time Bob opens. */ }
}

// Turns notifications on for this browser. Returns a plain sentence for the person.
export async function turnOnNotifications() {
  if (!pushSupported()) {
    return iPhone() && !installed()
      ? 'On an iPhone or iPad, Bob has to be on your Home Screen first. ' + iPhoneSteps.join(' ')
      : 'This browser can’t show notifications while Bob is closed. Try Chrome, Edge, or Safari on a newer phone.';
  }
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return blockedHelp();
  if (permission !== 'granted') return 'Okay, notifications stay off. You can ask Bob to open notifications any time.';
  const { publicKey } = await (await fetch('/api/push')).json();
  const worker = await registration();
  await navigator.serviceWorker.ready;
  let subscription = await worker.pushManager.getSubscription();
  const current = subscription && new Uint8Array(subscription.options.applicationServerKey ?? []);
  const wanted = fromBase64(publicKey);
  if (subscription && (!current || current.length !== wanted.length || current.some((byte, index) => byte !== wanted[index]))) {
    await subscription.unsubscribe();
    subscription = null;
  }
  try { subscription ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted }); }
  catch { return 'This browser couldn’t sign up for notifications just now. Check that notifications are allowed for Bob, then try again.'; }
  await register(subscription);
  window.dispatchEvent(new Event('bob:push'));
  return 'Done. Bob can now reach you on this ' + deviceWord() + ', even when Bob is closed.';
}

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const button = (label, className, run, say) => {
  const node = element('button', label, className);
  node.type = 'button';
  node.addEventListener('click', async () => {
    node.disabled = true;
    try { await run(); } catch (error) { say(error.message); } finally { node.disabled = false; }
  });
  return node;
};
const stepList = () => {
  const list = element('ol', '', 'push-steps');
  list.append(...iPhoneSteps.map(step => element('li', step)));
  return list;
};

// The offer on the main screen. Shown until notifications are on here, or for a month after "Not now".
export async function offerNotifications($) {
  const box = $('push-offer');
  const laterKey = 'bob-push-later';
  const state = await pushState().catch(() => 'unsupported');
  const waiting = Number(localStorage.getItem(laterKey)) > Date.now();
  if (waiting || !['off', 'install'].includes(state)) { box.hidden = true; return; }
  const say = message => box.replaceChildren(element('p', message));
  const later = button('Not now', 'quiet big-button', () => {
    localStorage.setItem(laterKey, String(Date.now() + 30 * 86400000));
    box.hidden = true;
  }, say);
  const actions = element('div', '', 'checkin-actions');
  actions.append(button('Turn on notifications', 'primary big-button', async () => {
    if (state === 'install') return box.replaceChildren(element('p', 'On an iPhone or iPad, Bob has to be on your Home Screen first:'), stepList(), later);
    say(await turnOnNotifications());
  }, say), later);
  box.replaceChildren(element('p', '🔔 Want me to let you know when something matters?'),
    element('p', 'I’ll sort your new email and only interrupt you for what’s important. I’ll also tell you about reminders and events coming up.', 'muted'), actions);
  box.hidden = false;
}

const kinds = [
  ['email', 'Important email', 'As it arrives, with a one-line summary. Bob reads and sorts your new email to do this.'],
  ['roundup', 'Morning email roundup', 'Once a day after 8 am: what needs you and what can wait.'],
  ['calendar', 'Calendar events', 'About 15 minutes before they start.'],
  ['checkin', 'Bob’s check-ins', 'Such as “How did the dentist go?”'],
];

// The Notifications screen.
export function notificationsScreen({ $, openView }) {
  const status = $('push-status');
  const say = message => { status.textContent = message; };

  async function render() {
    const [state, data, proactive] = await Promise.all([pushState(), fetch('/api/push').then(response => response.json()),
      fetch('/api/proactive').then(response => response.json())]);
    const enabled = proactive.preference === 'on';
    $('proactive-settings').replaceChildren(
      element('h3', 'Proactive updates in chat'),
      element('p', enabled ? 'Bob is watching connected email and calendar and will post important updates in our conversation.' :
        'Let Bob watch connected email and calendar and post important updates in our conversation, even without device notifications.'),
      button(enabled ? 'Turn off chat updates' : 'Turn on chat updates', 'quiet big-button', async () => {
        await post('proactive/settings', { on: !enabled, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        window.dispatchEvent(new Event('bob:proactive'));
        await render();
        say(enabled ? 'Chat updates are off.' : 'Chat updates are on.');
      }, say));
    const devices = data.devices ?? [];
    const here = localStorage.getItem(deviceKey);
    const top = $('push-top');
    if (state === 'install') top.replaceChildren(element('p', 'On an iPhone or iPad, Bob has to be on your Home Screen first:'), stepList());
    else if (state === 'blocked') top.replaceChildren(element('p', blockedHelp()));
    else if (state === 'unsupported') top.replaceChildren(element('p', 'This browser can’t show notifications while Bob is closed. Try Chrome, Edge, or Safari on a newer phone.'));
    else if (state === 'off') top.replaceChildren(button('Turn on notifications', 'primary big-button', async () => { const message = await turnOnNotifications(); await render(); say(message); }, say));
    else top.replaceChildren(element('p', '✅ Notifications are on for this ' + deviceWord() + '.'));
    if (devices.length) {
      top.append(button('Send a test', 'quiet big-button', async () => {
        const { results } = await post('push/test');
        await render();
        say(results.some(row => row.accepted) ? 'Sent. It should pop up in a few seconds. If it doesn’t, check that notifications are allowed for Bob in your phone or computer settings.'
          : 'The test didn’t go through. Turn notifications off and on again on that device.');
      }, say));
    }
    $('push-kinds').replaceChildren(...kinds.map(([kind, title, about]) => {
      const label = element('label', '', 'push-kind');
      const box = element('input');
      box.type = 'checkbox';
      box.checked = data.alerts?.[kind] !== false;
      box.addEventListener('change', async () => {
        try { await post('push/settings', { kind, on: box.checked }); say(title + (box.checked ? ' is on.' : ' is off.')); }
        catch (error) { box.checked = !box.checked; say(error.message); }
      });
      const words = element('span');
      words.append(element('strong', title), element('small', about));
      label.append(box, words);
      return label;
    }));
    const missing = [!data.available?.email && 'email', !data.available?.calendar && 'calendar'].filter(Boolean);
    $('push-missing').replaceChildren(...(missing.length ? [element('span', 'Bob can’t watch your ' + missing.join(' or ') + ' until you connect ' + (missing.length > 1 ? 'them' : 'it') + '. '),
      button('Open Connections', 'quiet', () => openView('connections'), say)] : []));
    $('push-devices').replaceChildren(...devices.map(device => {
      const item = element('li');
      const last = device.lastOk ? ' · last reached ' + new Date(device.lastOk).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
      item.append(element('div', '📱 ' + device.label + (device.id === here ? ' (this one)' : '') + last), button('Turn off', 'quiet', async () => {
        await post('push/remove', { id: device.id });
        if (device.id === here) await turnOffHere();
        await render();
        say('Bob won’t send notifications to that device anymore.');
      }, say));
      return item;
    }));
    if (!devices.length) $('push-devices').append(element('li', 'None yet.'));
  }
  const show = () => { say(''); return render().catch(() => say('Bob couldn’t load this just now. Try again in a moment.')); };
  return { show };
}
