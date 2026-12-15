// "Reminders on this phone": turns on server-sent notifications (Web Push) for this browser, so
// reminders arrive even when Bob is closed. Lists the devices that get them, with a test and Remove.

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

// Turns reminders on for this browser. Returns a plain sentence for the person.
export async function turnOnPhoneReminders() {
  if (!pushSupported()) {
    return iPhone() && !installed()
      ? 'On iPhone, first add Bob to your Home Screen: tap the Share button, then “Add to Home Screen”. Open Bob from that icon and press this button again.'
      : 'This browser can’t get reminders while Bob is closed. Try Chrome, Edge, or Safari on a newer phone.';
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'Okay. Reminders will show when Bob is open. You can turn them on later here.';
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
  await post('push/subscribe', { subscription: subscription.toJSON(), label: deviceName() });
  return 'Done. Bob will send reminders to this ' + deviceName().toLowerCase().replace('windows computer', 'computer') + ', even when Bob is closed.';
}

export function phoneReminders({ $, notify }) {
  const box = $('push-panel');
  if (!box) return { render() {} };
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (label, className, run) => {
    const node = element('button', label, className);
    node.type = 'button';
    node.addEventListener('click', async () => {
      node.disabled = true;
      try { await run(); } catch (error) { notify(error.message); } finally { node.disabled = false; }
    });
    return node;
  };

  async function render() {
    let data = { devices: [] };
    try { data = await (await fetch('/api/push')).json(); } catch { /* shown as none */ }
    const list = element('ul', '', 'work-list');
    for (const device of data.devices ?? []) {
      const item = element('li');
      const last = device.lastOk ? ' · last reached ' + new Date(device.lastOk).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
      item.append(element('span', '📱 ' + device.label + last), button('Remove', 'quiet', async () => {
        await post('push/remove', { id: device.id });
        notify('That device won’t get reminders anymore.');
        render();
      }));
      list.append(item);
    }
    const count = data.devices?.length ?? 0;
    const status = element('p', count ? 'Reminders go to ' + count + (count === 1 ? ' device' : ' devices') + ', even when Bob is closed.'
      : 'Reminders only show while Bob is open. Turn this on so they reach you anyway.', 'muted');
    const actions = element('div', '', 'checkin-actions');
    actions.append(button('Send reminders to this ' + (/(phone|iPhone|iPad)/.test(deviceName()) ? 'phone' : 'device'), 'primary big-button', async () => {
      notify(await turnOnPhoneReminders());
      render();
    }));
    if (count) {
      actions.append(button('Send a test', 'quiet big-button', async () => {
        const { results } = await post('push/test');
        const reached = results.filter(row => row.accepted).length;
        notify(reached ? 'Sent. It should pop up in a few seconds. If it doesn’t, check the phone’s notification settings for Bob.'
          : 'The notification service didn’t take it. Press “Send reminders to this phone” again on that device.');
        render();
      }));
    }
    box.replaceChildren(element('h3', 'Reminders on your phone'), status, actions, list);
  }
  return { render };
}
