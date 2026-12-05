import { grantPrefill } from './grant-matching.js';
import { pageFields } from './page-fields.js';

const $ = id => document.getElementById(id);
const say = message => { $('status').textContent = message; };
const review = $('review');
const fill = review.querySelector('button');

async function inTab(tabId, ...args) {
  const [response] = await chrome.scripting.executeScript({ target: { tabId }, func: pageFields, args });
  if (!response?.result) throw new Error('Bob could not read this tab.');
  return response.result;
}

async function checkpointKey(page) {
  const signature = JSON.stringify([page.address, page.fields.map(field => [field.label, field.type])]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function start() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const windowId = tab?.windowId;
  if (!tab) return;
  const request = await chrome.runtime.sendMessage({ type: 'pending', windowId });
  if (!request) {
    say('Open Bob in this window and say “Help me fill out this grant” to select an organization.');
    $('open-bob').hidden = false;
    return;
  }
  $('cancel').hidden = false;
  $('cancel').addEventListener('click', async () => {
    const result = await chrome.runtime.sendMessage({ type: 'clear', windowId, id: request.id }).catch(() => null);
    if (!result?.ok) { say('Bob could not end this grant session. Try again.'); return; }
    review.hidden = true;
    $('cancel').hidden = true;
    say('Grant session ended.');
  });
  if (tab.id === request.bobTab) {
    say('Switch to the grant application and open Bob Grant Autofill from its toolbar.');
    return;
  }
  const id = crypto.randomUUID();
  let page;
  try { page = await inTab(tab.id, 'inspect', id, []); }
  catch { say('Bob cannot read this tab. Open a grant form in a regular web tab and reopen the extension.'); return; }
  const application = request.application;
  if (application?.origin && page.origin !== application.origin) {
    say('This tab is on ' + page.site + '. Open the saved application site for ' + application.title + '.');
    return;
  }
  const pageKey = application ? await checkpointKey(page) : '';
  const checkpoint = new Map(application?.pages.find(row => row.key === pageKey)?.values ?? []);

  const candidates = page.fields.filter(field => !field.occupied);
  const approved = new Map(grantPrefill({ answers: application?.approved ?? [] }, candidates));
  const matches = new Map(grantPrefill(request.profile, candidates));
  const proposed = new Map(candidates.flatMap(field => {
    const value = approved.get(field.id) ?? checkpoint.get(field.id) ?? matches.get(field.id);
    if (!value || (field.maxLength >= 0 && value.length > field.maxLength) ||
        (field.choices && !field.choices.some(choice => choice.value === value))) return [];
    return [[field.id, value]];
  }));
  const missing = candidates.filter(field => field.required && !proposed.has(field.id));
  $('destination').textContent = request.profile.facts.name + (application ? ' · ' + application.title : '') +
    ' → ' + page.site + (page.title ? ' · ' + page.title : '');
  $('missing').textContent = missing.length ? 'Required fields for you to complete: ' + missing.map(field => field.label).join(', ') : '';
  if (!proposed.size) {
    say('No blank fields matched saved answers on ' + page.site + '. You can still paste questions into Bob’s Grants workspace.');
    return;
  }
  const checks = [];
  for (const field of candidates) {
    if (!proposed.has(field.id)) continue;
    const value = proposed.get(field.id);
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = true;
    const shown = document.createElement('span');
    shown.textContent = field.choices?.find(option => option.value === value)?.label ?? value;
    label.append(check, field.label, shown);
    $('fields').append(label);
    checks.push({ check, id: field.id, value });
    check.addEventListener('change', () => { fill.disabled = !checks.some(item => item.check.checked); });
  }
  review.hidden = false;
  say(checkpoint.size ? 'Review your saved progress and matches for this page.' : 'Review the matches for the page you opened.');
  review.addEventListener('submit', async event => {
    event.preventDefault();
    fill.disabled = true;
    $('cancel').disabled = true;
    try {
      const [active] = await chrome.tabs.query({ active: true, windowId });
      const latest = await chrome.runtime.sendMessage({ type: 'pending', windowId });
      if (active?.id !== tab.id || latest?.id !== request.id) throw new Error('The tab or grant session changed.');
      const values = checks.filter(item => item.check.checked).map(item => [item.id, item.value]);
      const { filled, skipped, saved } = await inTab(tab.id, 'fill', id, values);
      review.hidden = true;
      let progress = '';
      if (application && saved.length) {
        const result = await chrome.runtime.sendMessage({
          type: 'checkpoint', windowId, id: request.id,
          page: { key: pageKey, site: page.site, title: page.title, values: saved },
        }).catch(() => null);
        progress = result?.ok ? ' Progress saved in Bob.' : ' Bob could not save progress for this page.';
      }
      say('Filled ' + filled.length + ' ' + (filled.length === 1 ? 'field' : 'fields') + ' on ' + page.site + '. Review the application on the page.' +
        (skipped.length ? ' Check these fields manually: ' + skipped.join(', ') + '.' : '') + progress);
    } catch {
      review.hidden = true;
      say('Bob could not finish filling this tab. Review the page, then reopen the extension to try again.');
    } finally { $('cancel').disabled = false; }
  });
}

start().catch(() => say('Bob could not open grant autofill. Close this panel and try again.'));
