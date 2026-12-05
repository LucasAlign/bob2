import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { pageFields } from '../extension/page-fields.js';
import { grantPrefill } from '../extension/grant-matching.js';

test('live grant autofill validates the field again and leaves existing answers and sensitive fields alone', async () => {
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() =>
    chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
  try {
    const page = await browser.newPage();
    await page.route('https://grant.example.org/apply', route => route.fulfill({
      contentType: 'text/html',
      body: `<h1>Grant application</h1><form>
        <label>Organization name <input name="org"></label>
        <label>Mission statement <textarea name="mission"></textarea></label>
        <label>Contact name <input name="contact" value="Existing contact"></label>
        <label>State <select name="region"><option value="">Choose</option><option value="NY">New York</option></select></label>
        <label>Tax identification number <input name="ein"></label>
        <button>Submit application</button>
      </form><script>
        window.changes = [];
        document.addEventListener('change', event => changes.push(event.target.name));
        document.querySelector('form').addEventListener('submit', event => {
          event.preventDefault();
          window.submitted = true;
        });
      </script>`,
    }));
    await page.goto('https://grant.example.org/apply');
    await page.addScriptTag({ content: 'window.pageFields = ' + pageFields.toString() });
    const inspected = await page.evaluate(() => window.pageFields('inspect', 'first'));
    assert.deepEqual(inspected.fields.map(field => [field.label, field.occupied]), [
      ['Organization name', false], ['Mission statement', false], ['Contact name', true], ['State', false],
    ]);
    const profile = { facts: { name: 'Harbor Literacy', mission: 'Free reading classes.', contact: 'Jamie Example', state: 'New York' } };
    const values = grantPrefill(profile, inspected.fields.filter(field => !field.occupied));
    await page.getByLabel('Mission statement').fill('Written while Bob was reviewing');
    const result = await page.evaluate(values => window.pageFields('fill', 'first', values), values);
    assert.deepEqual(result, { filled: ['Organization name', 'State'], skipped: ['Mission statement'],
      saved: [[0, 'Harbor Literacy'], [3, 'NY']] });
    assert.equal(await page.getByLabel('Organization name').inputValue(), 'Harbor Literacy');
    assert.equal(await page.getByLabel('Mission statement').inputValue(), 'Written while Bob was reviewing');
    assert.equal(await page.getByLabel('Contact name').inputValue(), 'Existing contact');
    assert.equal(await page.getByLabel('Tax identification number').inputValue(), '');
    assert.deepEqual(await page.evaluate(() => window.changes), ['org', 'region']);
    assert.equal(await page.evaluate(() => window.submitted), undefined);
    await page.evaluate(() => {
      window.pageFields('inspect', 'second');
      history.replaceState(null, '', '/different-step');
    });
    await assert.rejects(page.evaluate(() => window.pageFields('fill', 'second', [])), /tab changed/);
  } finally { await browser.close(); }
});
