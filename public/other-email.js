// "Add an email account" for mail that isn't Gmail. Outlook/Hotmail uses a Microsoft sign-in button.
// Yahoo, iCloud, AOL, and others need an app password, so the steps are spelled out in plain words.
import { waitForWindows } from './everyday.js';

const guides = {
  yahoo: {
    name: 'Yahoo', help: 'https://login.yahoo.com/account/security/app-passwords',
    steps: ['Click <b>Make an app password</b> below. Yahoo opens in a new tab. Sign in if it asks.',
      'Type <b>Bob</b> as the app name and click <b>Generate password</b>.',
      'Copy the password Yahoo shows you, come back to this tab, and paste it below.'],
  },
  icloud: {
    name: 'iCloud', help: 'https://account.apple.com/account/manage',
    steps: ['Click <b>Make an app password</b> below. Your Apple Account opens in a new tab. Sign in.',
      'Click <b>Sign-In and Security</b>, then <b>App-Specific Passwords</b>, then the <b>+</b> button. Call it <b>Bob</b>.',
      'Copy the password Apple shows you, come back to this tab, and paste it below. Use your @icloud.com address.'],
  },
  aol: {
    name: 'AOL', help: 'https://login.aol.com/account/security/app-passwords',
    steps: ['Click <b>Make an app password</b> below. AOL opens in a new tab. Sign in if it asks.',
      'Click <b>Generate app password</b>, type <b>Bob</b>, and click <b>Generate</b>.',
      'Copy the password AOL shows you, come back to this tab, and paste it below.'],
  },
  other: {
    name: 'your', help: null,
    steps: ['Ask your email provider (or check their help pages) for an <b>app password</b> and the names of the <b>incoming (IMAP)</b> and <b>outgoing (SMTP)</b> mail servers.',
      'Type them below.'],
  },
};

export function otherEmail({ api, $, refresh, onConnected }) {
  const dialog = $('mail-dialog');
  let provider = null;
  let microsoftReady = false;
  let pcConnected = false;
  let admin = false;

  function show(step) {
    $('mail-pick').hidden = step !== 'pick';
    $('mail-form').hidden = step !== 'form';
    (step === 'pick' ? $('mail-dialog-title') : $('mail-form-title')).focus();
  }

  function open() {
    $('mail-pick-status').textContent = '';
    if (!dialog.open) dialog.showModal();
    show('pick');
  }

  const outlookSetup = () => admin ? 'Outlook needs a one-time setup before anyone can connect it. The steps are in Bob’s README, under “Other email”.' :
    'Outlook needs a one-time setup by the person who runs Bob. Ask them to turn on Outlook sign-in.';

  function choose(choice) {
    if (choice === 'microsoft') {
      if (microsoftReady) { location.assign('/auth/microsoft'); return; }
      $('mail-pick-status').textContent = outlookSetup();
      return;
    }
    provider = choice;
    const guide = guides[choice];
    $('mail-form-title').textContent = 'Connect ' + (choice === 'other' ? 'your email' : 'your ' + guide.name + ' email');
    $('mail-why').textContent = guide.name === 'your' ? 'Bob needs a few details from your email provider.' :
      guide.name + ' asks for a special “app password” for helpers like Bob. It’s different from your normal password, and you can cancel it any time in your ' + guide.name + ' account.';
    $('mail-steps').innerHTML = guide.steps.map(step => '<li>' + step + '</li>').join('');
    $('mail-help').hidden = !guide.help;
    if (guide.help) $('mail-help').href = guide.help;
    $('mail-servers').hidden = choice !== 'other';
    $('mail-status').textContent = '';
    show('form');
  }

  // Outlook on this person's own PC, read through the Bob helper. They say Yes on the computer itself.
  let afterHelper = false;
  async function connectPc() {
    const status = $('other-mail-status');
    afterHelper = false;
    $('outlook-pc').disabled = true;
    status.textContent = 'Checking your computer…';
    try {
      const { id, computer, needsHelper } = await api('mail-accounts/outlook-pc', {});
      if (needsHelper) {
        afterHelper = true;
        status.textContent = 'First, set up the Bob helper on the computer that has Outlook. Then Bob will ask about Outlook there.';
        window.dispatchEvent(new Event('bob:helper'));
        return;
      }
      status.textContent = 'Look at the screen of ' + computer + '. A small window called “Bob” should appear there within a few seconds. Press Yes in it. If you don’t see it, look behind your other windows.';
      const { connected } = await waitForWindows(api, id, 155000);
      status.textContent = '🎉 Bob can now use ' + connected + ' in Outlook. Try: “Find the email from last week about the bill.”';
      await refresh();
    } catch (error) { status.textContent = error.message; }
    finally { $('outlook-pc').disabled = false; }
  }
  $('outlook-pc').addEventListener('click', connectPc);
  // Asked for in the conversation, such as "connect to Outlook".
  window.addEventListener('bob:outlook', event => {
    $('other-mail-title').scrollIntoView({ block: 'start' });
    if (pcConnected) $('other-mail-status').textContent = 'Outlook on your computer is already connected. Try: “What’s new in my email?”';
    else if (microsoftReady && !event.detail.computer) $('other-mail-status').textContent = 'Press “Use Outlook on my computer” for the Outlook program on a PC, or “Connect Outlook” to sign in with Microsoft.';
    else connectPc();
  });

  for (const button of document.querySelectorAll('.mail-provider')) button.addEventListener('click', () => choose(button.dataset.provider));
  $('mail-cancel').addEventListener('click', () => dialog.close());
  $('mail-back').addEventListener('click', () => show('pick'));
  $('other-mail-add').addEventListener('click', open);
  $('outlook-connect').addEventListener('click', () => {
    if (microsoftReady) location.assign('/auth/microsoft');
    else $('other-mail-status').textContent = outlookSetup();
  });
  $('mail-form').addEventListener('submit', async event => {
    event.preventDefault();
    $('mail-connect').disabled = true;
    $('mail-status').textContent = 'Checking with your email provider…';
    try {
      const { connected } = await api('mail-accounts/connect', {
        provider, email: $('mail-email').value, password: $('mail-password').value,
        imapHost: $('mail-imap').value, smtpHost: $('mail-smtp').value,
      });
      $('mail-password').value = '';
      dialog.close();
      $('other-mail-status').textContent = '🎉 ' + connected + ' is connected. Try: “Find the email from last week about the bill.”';
      await refresh();
      onConnected?.();
    } catch (error) {
      $('mail-status').textContent = error.message;
    } finally { $('mail-connect').disabled = false; }
  });

  return {
    open,
    // Carries on with Outlook once the helper they were asked to set up is connected.
    helperReady() { if (afterHelper) return connectPc(); },
    render(state) {
      microsoftReady = Boolean(state.microsoftConfigured);
      pcConnected = (state.otherMail ?? []).some(account => account.provider === 'outlook-pc' && !account.readOnly);
      admin = Boolean(state.account?.admin);
      $('other-mail-list').replaceChildren(...(state.otherMail ?? []).filter(account => account.provider !== 'google').map(account => {
        const item = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = account.email + (account.provider === 'outlook-pc' ? ' · Outlook on your computer' + (account.readOnly ? ' (Bob only reads it)' : '') :
          account.calendar ? ' · email and calendar' : account.calendar === false ? ' · email only. Press Connect Outlook again to add the calendar.' : '');
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'quiet';
        remove.textContent = 'Disconnect';
        remove.addEventListener('click', async () => {
          if (!confirm('Disconnect ' + account.email + ' from Bob? Your emails stay where they are.')) return;
          try { await api('mail-accounts/remove', { id: account.id }); await refresh(); }
          catch (error) { $('other-mail-status').textContent = error.message; }
        });
        item.append(label, remove);
        return item;
      }));
    },
  };
}
