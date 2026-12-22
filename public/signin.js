// The name-and-password part of the sign-in page, for people without a Google account.
const $ = id => document.getElementById(id);

function open() {
  $('password-form').hidden = false;
  $('show-password').hidden = true;
  $('show-password').setAttribute('aria-expanded', 'true');
  $('login-name').focus();
}
$('show-password').addEventListener('click', open);
// The link an admin shares opens straight to the name and password boxes.
if (location.hash === '#password') open();

$('show-typing').addEventListener('change', () => { $('login-password').type = $('show-typing').checked ? 'text' : 'password'; });

$('password-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter ?? event.target.querySelector('[type=submit]');
  button.disabled = true;
  $('login-problem').hidden = true;
  try {
    const response = await fetch('/api/signin', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: $('login-name').value, password: $('login-password').value }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error ?? 'Something went wrong. Please try again.');
    location.replace('/');
  } catch (error) {
    $('login-problem').textContent = error instanceof TypeError ? 'Bob can’t be reached right now. Check your internet and try again.' : error.message;
    $('login-problem').hidden = false;
    button.disabled = false;
  }
});
