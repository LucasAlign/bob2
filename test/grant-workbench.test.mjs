import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applicationUrl, attachmentList, grantApplications, savePageProgress, updateApplication } from '../public/grant-application-store.js';
import { evidenceFor } from '../public/grant-sources.js';
import { readGrantDocument } from '../public/grant-document.js';

test('past documents supply a precise source and do not answer proposed figures', async () => {
  const file = new File(['Summary\n\nLast year the reading program served 124 adult learners.'], '2025 report.txt');
  const passages = await readGrantDocument(file);
  const sources = [{ name: file.name, passages }];
  assert.deepEqual(evidenceFor(sources, 'How many adult learners did the reading program serve?'), {
    text: 'Last year the reading program served 124 adult learners.', source: '2025 report.txt · Paragraph 2',
  });
  assert.equal(evidenceFor(sources, 'How many adult learners will the proposed reading program serve?'), null);
});

test('drafts and page progress stay scoped to the organization and grant', () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const key = 'a'.repeat(64);
  const otherPage = 'b'.repeat(64);
  const page = { key, site: 'grant.example.org', title: 'First page', values: [[0, 'Reading program']] };
  const draft = { question: 'Describe your program', text: 'My reviewed draft' };
  updateApplication('org-a', 'grant-a', () => ({ title: 'Reading grant', drafts: [draft], attachments: [] }), storage);
  updateApplication('org-b', 'grant-a', () => ({ title: 'Other organization', attachments: [] }), storage);
  savePageProgress('org-a', 'grant-a', page, storage);
  savePageProgress('org-a', 'grant-a', { ...page, key: otherPage, title: 'Second page' }, storage);
  savePageProgress('org-a', 'grant-a', { ...page, values: [[1, 'Second answer']] }, storage);
  const [grant] = grantApplications('org-a', storage);
  assert.deepEqual(grant.drafts, [draft]);
  assert.equal(grant.pages.length, 2);
  assert.deepEqual(grant.pages.find(row => row.key === key).values, [[0, 'Reading program'], [1, 'Second answer']]);
  assert.equal(grantApplications('org-b', storage)[0].pages, undefined);
  assert.throws(() => savePageProgress('org-a', 'missing', page, storage), /no longer available/);
});

test('tracker preserves checked attachments when the list is edited', () => {
  assert.deepEqual(attachmentList('Budget\n\nResume\nBudget', [{ name: 'Budget', ready: true }]),
    [{ name: 'Budget', ready: true }, { name: 'Resume', ready: false }]);
  assert.equal(applicationUrl(' https://grant.example.org/apply '), 'https://grant.example.org/apply');
  assert.throws(() => applicationUrl('https://user:secret@grant.example.org/'), /HTTPS/);
});
