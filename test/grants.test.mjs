import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPublicPage } from '../browser-use.mjs';
import { publicPageUrl } from '../public-page.mjs';
import { intentFor } from '../public/everyday.js';
import { grantAnswer, grantPrefill } from '../public/grants.js';

const literacy = {
  facts: { name: 'Harbor Literacy', state: 'New York', mission: 'Help adults build reading skills.' },
  answers: [{ question: 'What is your mission statement?', text: 'We offer free reading classes for adults.' }],
};
const garden = { facts: { name: 'Green Block Garden', mission: 'Grow food for our neighbors.' }, answers: [] };

test('routes conversational grant requests and explicitly requested public links', () => {
  assert.deepEqual(intentFor('Help me fill out this grant'), { kind: 'live-grant' });
  assert.deepEqual(intentFor('Could you autofill the grant in this tab?'), { kind: 'live-grant' });
  assert.deepEqual(intentFor('Can you help me fill out a grant application?'), { kind: 'view', view: 'grants' });
  assert.deepEqual(intentFor('Help me with the grant application at https://example.org/apply'), {
    kind: 'public-page', url: 'https://example.org/apply',
  });
  assert.equal(intentFor('Draft an email with the message see https://example.org').kind, 'email');
  assert.equal(intentFor('Try browser registration').kind, 'browser');
});

test('uses the selected organization’s saved answers and flags project-specific questions', () => {
  assert.equal(grantAnswer(literacy, 'What is your mission statement?').text, 'We offer free reading classes for adults.');
  assert.equal(grantAnswer(garden, 'What is your mission statement?').text, 'Grow food for our neighbors.');
  assert.equal(grantAnswer(garden, 'What is the phone number?'), null);
  assert.equal(grantAnswer(literacy, 'How will the proposed project advance your mission?'), null);
  assert.equal(grantAnswer(literacy, 'Amount requested'), null);
  assert.equal(grantAnswer(literacy, 'Describe your mission and target population.'), null);
  assert.deepEqual(grantPrefill(literacy, [
    { id: 0, label: 'Organization name', type: 'text' },
    { id: 1, label: 'State', type: 'select', choices: [{ value: 'NY', label: 'New York' }] },
    { id: 2, label: 'Funding amount', type: 'number' },
  ]), [[0, 'Harbor Literacy'], [1, 'NY']]);
});

test('the public preview accepts only public HTTPS hostnames on the default port', () => {
  assert.equal(publicPageUrl('https://example.org/apply#top').href, 'https://example.org/apply');
  for (const blocked of ['http://example.org/', 'https://name@example.org/', 'https://example.org:3210/',
    'https://localhost/', 'https://127.0.0.1/', 'https://[::ffff:127.0.0.1]/', 'https://printer.local/']) {
    assert.throws(() => publicPageUrl(blocked), /public HTTPS/);
  }
});

test('the browser inspects and fills a public grant snapshot with scripts inert', async () => {
  const options = { signal: AbortSignal.timeout(25000), progress() {} };
  const snapshot = {
    url: 'https://example.org/grants/',
    html: `<!doctype html><title>Community grants</title><main><h1>Apply for a grant</h1>
      <a href="../guide">Application guide</a><a href="https://other.example/">Off-site</a>
      <form action="https://example.org/submit" method="post">
        <label>Organization name <input required name="org"></label>
        <label>Mission statement <textarea name="mission"></textarea></label>
        <label>Bank account <input name="account"></label>
        <label>State <select name="state"><option value="">Select</option><option value="NY">New York</option></select></label>
      </form>
      <form><label>Account email <input name="email"></label><input type="password"></form>
      <script>document.querySelector('h1').innerText = 'Script executed';</script></main>`,
  };
  const { result } = await previewPublicPage(snapshot, null, options);
  assert.equal(result.title, 'Apply for a grant');
  assert.deepEqual(result.links, [{ label: 'Application guide', url: 'https://example.org/guide' }]);
  assert.deepEqual(result.fields.map(field => field.label), ['Organization name', 'Mission statement', 'State']);
  assert.equal(result.fields[0].required, true);
  const filled = await previewPublicPage(snapshot, { 0: 'Harbor Literacy', 1: 'Line one\nLine two', 2: '123', 3: 'NY' }, options);
  assert.deepEqual(filled.result.filled, [
    { label: 'Organization name', value: 'Harbor Literacy' },
    { label: 'Mission statement', value: 'Line one\nLine two' },
    { label: 'State', value: 'New York' },
  ]);
  assert.equal(filled.screenshot[0], 0xff);
});
