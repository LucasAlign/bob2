import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { grantJobs } from '../grant-jobs.mjs';
import { deadlineReport, nextWeekly, packetHtml } from '../public/grant-job-data.js';
import { forgetPhrase, resolvePhrase, savePhrase } from '../public/memory.js';
import { intentFor } from '../public/everyday.js';

const ny = 'America/New_York';

test('weekly schedules follow local DST and run a repeated clock time once', () => {
  assert.equal(new Date(nextWeekly({ weekday: 0, time: '02:30', zone: ny }, Date.parse('2026-03-07T15:00:00Z'))).toISOString(),
    '2026-03-08T07:00:00.000Z');
  assert.equal(new Date(nextWeekly({ weekday: 0, time: '01:30', zone: ny }, Date.parse('2026-11-01T05:45:00Z'))).toISOString(),
    '2026-11-08T06:30:00.000Z');
});

test('deadline reports include overdue grants and missing attachments for the local window', () => {
  const grant = { id: 'grant', organization: 'Literacy Group', title: 'Library grant', deadline: '2026-12-03',
    attachments: [{ name: 'Budget', ready: true }, { name: 'Letter', ready: false }] };
  const report = deadlineReport([grant, { ...grant, id: 'done', stage: 'Submitted' }, { ...grant, id: 'later', deadline: '2026-12-20' }],
    { zone: ny, days: 7 }, Date.parse('2026-12-04T06:00:00Z'));
  assert.deepEqual(report.alerts, [{ title: 'Library grant', organization: 'Literacy Group', deadline: '2026-12-03',
    overdue: true, missing: ['Letter'] }]);
});

test('the server runs due work once, keeps browsers isolated, and gates packet approval', () => {
  const db = new DatabaseSync(':memory:');
  let now = Date.parse('2026-12-04T13:00:00Z');
  try {
    const { dispatch, tick } = grantJobs(db, () => now);
    dispatch('owner', 'publish', { grants: [{ id: 'grant', title: 'Library grant', deadline: '2026-12-05' }] });
    const { schedule } = dispatch('owner', 'schedule', { weekday: 5, time: '09:00', zone: ny, days: 14 });
    now = schedule.next;
    tick();
    tick();
    const calls = dispatch('owner', 'status').jobs;
    assert.equal(calls.length, 1);
    assert.equal(calls[0].status, 'Ready');
    assert.equal(calls[0].result.alerts[0].title, 'Library grant');
    assert.deepEqual(dispatch('stranger', 'status').jobs, []);
    assert.throws(() => dispatch('stranger', 'seen', { id: calls[0].id }), /no longer/);
    dispatch('owner', 'pause');
    now += 14 * 86400000;
    tick();
    assert.equal(dispatch('owner', 'status').jobs.length, 1);
    const { id } = dispatch('owner', 'enqueue', { kind: 'packet', packet: { title: 'Library grant', organization: 'Literacy Group' } });
    assert.throws(() => dispatch('owner', 'approve', { id }), /no longer available/);
    tick();
    assert.equal(dispatch('owner', 'status').jobs[0].status, 'Needs review');
    dispatch('owner', 'approve', { id });
    assert.equal(dispatch('owner', 'status').jobs[0].status, 'Ready');
  } finally { db.close(); }
});

test('printable packets show sources and escape imported text', () => {
  const output = packetHtml({ title: 'Library <grant>', organization: 'Literacy Group',
    drafts: [{ question: 'Mission', text: '<script>alert(1)</script>', basis: '2025 report · Page 2', historical: true }],
    budget: [{ text: 'Supplies | 500', source: 'Budget.xlsx · Row 2' }],
    attachments: [{ name: 'Letter of support', ready: false }] });
  assert.doesNotMatch(output, /<script>/);
  assert.match(output, /Historical source: 2025 report · Page 2/);
  assert.match(output, /Budget\.xlsx · Row 2/);
  assert.match(output, /Letter of support — Still needed/);
});

test('organization phrases override globals only in the selected organization', () => {
  const entries = new Map();
  const storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) };
  const common = { phrase: 'Plan my day', meaning: 'Open calendar' };
  const scoped = { ...common, meaning: 'Open projects', organization: 'org-a' };
  savePhrase(common, undefined, storage);
  savePhrase(scoped, undefined, storage);
  assert.equal(resolvePhrase('Plan my day', storage), 'Open calendar');
  entries.set('bob-active-memory-organization', 'org-a');
  assert.equal(resolvePhrase('Plan my day!', storage), 'Open projects');
  savePhrase({ ...scoped, phrase: 'Plan this project' }, scoped, storage);
  assert.equal(resolvePhrase('Plan my day', storage), 'Open calendar');
  forgetPhrase(common, storage);
  assert.equal(resolvePhrase('Plan my day', storage), 'Plan my day');
  assert.deepEqual(intentFor('Every Monday at 9 a.m., check grant deadlines and attachments'), {
    kind: 'productivity', action: 'grant-schedule', weekday: 1, time: '09:00',
  });
  assert.deepEqual(intentFor('Check my grant deadlines'), { kind: 'productivity', action: 'grant-check' });
});
