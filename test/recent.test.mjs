import assert from 'node:assert/strict';
import test from 'node:test';
import { clearRecent, recentItems, rememberRecent } from '../public/recent.js';

function memoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

test('Recent panel keeps the newest files and emails first, without duplicates', () => {
  const storage = memoryStorage();
  rememberRecent({ source: 'file', kind: 'document', title: 'Winter birds.docx', folder: 'Documents', preview: 'secret text' }, storage);
  rememberRecent({ source: 'email', id: 'm1', title: 'Roof estimate', detail: 'Mark <mark@example.com>' }, storage);
  rememberRecent({ source: 'file', kind: 'document', title: 'Winter birds.docx', folder: 'Documents' }, storage);
  const rows = recentItems(storage);
  assert.deepEqual(rows.map(row => row.title), ['Winter birds.docx', 'Roof estimate']);
  assert.equal(rows[1].id, 'm1');
  assert.equal(rows[0].preview, undefined, 'file contents are never kept');
  for (let i = 0; i < 20; i++) rememberRecent({ source: 'file', title: 'File ' + i }, storage);
  assert.equal(recentItems(storage).length, 12);
  clearRecent(storage);
  assert.deepEqual(recentItems(storage), []);
});

test('Only https Drive links are kept', () => {
  const storage = memoryStorage();
  rememberRecent({ source: 'drive', title: 'Budget', url: 'javascript:alert(1)' }, storage);
  assert.equal(recentItems(storage)[0].url, undefined);
});
