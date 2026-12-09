import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { workspaces } from '../workspace.mjs';
import { syncDirection, validSnapshot } from '../public/workspace-data.js';
import { authorizationUrl, searchDrive, searchMail } from '../google.mjs';
import { intentFor } from '../public/everyday.js';

test('linked workspaces isolate browsers, consume invitations once, and reject stale writes', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const workspace = workspaces(db);
    const data = { 'bob-notes-v1': [{ id: 'one', title: 'Budget', text: 'Draft figures' }] };
    assert.equal(workspace('stranger', 'status').workspace, null);
    assert.equal(workspace('desk', 'create', { data }).workspace.revision, 1);
    const { code } = workspace('desk', 'invite');
    assert.deepEqual(workspace('phone', 'join', { code }).workspace.data, data);
    assert.throws(() => workspace('stranger', 'join', { code }), /expired|already used/);
    assert.throws(() => workspace('phone', 'invite'), /created this workspace/);
    workspace('phone', 'save', { revision: 1, data });
    assert.throws(() => workspace('desk', 'save', { revision: 1, data }), /Another device/);
    assert.equal(workspace('desk', 'status').workspace.revision, 2);
    workspace('desk', 'revoke');
    assert.equal(workspace('phone', 'status').workspace, null);
  } finally { db.close(); }
});

test('linked workspaces distinguish a clean device from conflicting edits', () => {
  const state = { base: { local: 'starting', revision: 2 }, revision: 3, remote: 'other' };
  assert.equal(syncDirection({ ...state, local: 'starting' }), 'pull');
  assert.equal(syncDirection({ ...state, local: 'changed' }), 'conflict');
  assert.equal(syncDirection({ ...state, local: 'changed', revision: 2 }), 'push');
  assert.equal(validSnapshot({ 'bob-linked-workspace-base': [] }), false);
  assert.equal(validSnapshot({ 'bob-notes-v1': [{ id: 'one', title: 'Budget' }] }), false);
});

test('voice routes provider search, notes, workflows, and inbox independently', () => {
  assert.deepEqual(intentFor('Search Gmail for grant budget'), { kind: 'productivity', action: 'search', provider: 'mail', query: 'grant budget' });
  assert.deepEqual(intentFor('Search Drive for budget.xlsx'), { kind: 'productivity', action: 'search', provider: 'drive', query: 'budget.xlsx' });
  assert.deepEqual(intentFor('Check my inbox'), { kind: 'productivity', action: 'inbox' });
  assert.deepEqual(intentFor('Take a note: Call Jamie'), { kind: 'productivity', action: 'note', text: 'Call Jamie' });
  assert.deepEqual(intentFor('Run workflow monthly close'), { kind: 'productivity', action: 'workflow', name: 'monthly close' });
});

test('connected search can organize but not send mail, and returns original app links', async context => {
  const scope = service => new URL(authorizationUrl('http://localhost:3210', 'state', 'pkce', service)).searchParams.get('scope');
  assert.match(scope('mail'), /gmail\.modify$/);
  assert.doesNotMatch(scope('mail'), /compose|send|calendar|mail\.google\.com/);
  assert.match(scope('drive'), /drive\.metadata\.readonly$/);
  context.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(options.headers.Authorization, 'Bearer token');
    if (url.hostname === 'www.googleapis.com') {
      assert.equal(url.searchParams.get('q'), "trashed = false and (name contains 'Jamie\\'s reports' or fullText contains 'Jamie\\'s reports')");
      return Response.json({ files: [{ id: 'file123', name: 'Report', webViewLink: 'https://outside.example/redirect' }] });
    }
    assert.equal(url.hostname, 'gmail.googleapis.com');
    if (url.pathname.endsWith('/messages')) {
      assert.equal(url.searchParams.get('q'), 'in:inbox {is:unread is:starred}');
      return Response.json({ messages: [{ id: 'abc', threadId: 'xyz' }] });
    }
    assert.deepEqual(url.searchParams.getAll('metadataHeaders'), ['Subject', 'From']);
    assert.equal(url.searchParams.get('format'), 'metadata');
    return Response.json({ internalDate: '800', payload: { headers: [{ name: 'Subject', value: 'Budget' }] } });
  });
  const [mail, drive] = await Promise.all([searchMail('token', '', true), searchDrive('token', "Jamie's reports")]);
  assert.equal(mail[0].url, 'https://mail.google.com/mail/u/0/#all/xyz');
  assert.equal(drive[0].url, 'https://drive.google.com/open?id=file123');
});
