import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { approvalMinutes, approvalStore } from '../approvals.mjs';
import { sealer } from '../token-vault.mjs';
import { emailFiles, largestEmail } from '../email-files.mjs';
import { mentionsAttachment } from '../public/attach.js';
import { simpleParser } from 'mailparser';
import { intentFor } from '../public/everyday.js';

test('an approval holds one exact action, works once, and runs out', () => {
  const db = new DatabaseSync(':memory:');
  const store = approvalStore(db, sealer(randomBytes(32)));
  const { approval } = store.ask('send-email', { recipient: 'lily@friends.example' }, { title: 'Send it?', lines: ['To: Lily', false], yes: 'Yes' });
  assert.deepEqual(approval.lines, ['To: Lily']);
  assert.doesNotMatch(db.prepare('SELECT action FROM approvals').get().action, /lily/, 'the action is sealed');
  assert.deepEqual(store.take(approval.id), { kind: 'send-email', title: 'Send it?', action: { recipient: 'lily@friends.example' } });
  assert.throws(() => store.take(approval.id), { status: 409 });
  const late = store.ask('send-email', {}, { title: 'Later?' }).approval;
  assert.throws(() => store.take(late.id, Date.now() + approvalMinutes * 60000 + 1), { status: 410 });
  const no = store.ask('send-email', {}, { title: 'No?' }).approval;
  assert.equal(store.decline(no.id), true);
  assert.throws(() => store.take(no.id), { status: 409 });
  assert.throws(() => store.take('made-up'), { status: 404 });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM approvals WHERE action IS NOT NULL').get().count, 0);
});

test('plain requests to delete an event are understood, and never mistaken for email', () => {
  assert.deepEqual(intentFor('Delete the dentist appointment'), { kind: 'event-delete', title: 'dentist' });
  assert.deepEqual(intentFor('Take book club off my calendar'), { kind: 'event-delete', title: 'book club' });
  assert.notEqual(intentFor('Delete the email from Mark about the meeting').kind, 'event-delete');
});

test('sending and deleting are only ever done from an approval', () => {
  const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const actions = server.slice(server.indexOf('const approvedActions'), server.indexOf('async function approve('));
  for (const [name, uses] of [['trashMail', 2], ['deleteEvent', 2], ['respondToEvent', 2]]) {
    assert.match(actions, new RegExp(name));
    assert.equal(server.match(new RegExp('\\b' + name + '\\b', 'g')).length, uses, name + ' is only named where it is written and in the approved actions');
  }
  assert.equal(server.match(/deliverEmail\(session, \w+, true\)/g).length, 1);
});

test('files wait for one email, and a missing one is never skipped quietly', () => {
  const files = emailFiles({ most: 10 });
  const one = files.add({ name: '../../notes\r\nBcc: x.txt', type: 'text/plain\r\nX: y', content: Buffer.from('123456') });
  assert.equal(one.name, '.._.._notes__Bcc: x.txt');
  assert.equal(files.get([one.id])[0].type, 'application/octet-stream');
  assert.throws(() => files.add({ name: 'empty', content: Buffer.alloc(0) }), { status: 400 });
  assert.throws(() => files.add({ name: 'huge', content: Buffer.alloc(largestEmail + 1) }), { status: 413 });
  const two = files.add({ name: 'b.txt', type: 'text/plain', content: Buffer.from('123456') });
  assert.throws(() => files.get([one.id, two.id]), { status: 410 }, 'the oldest made room');
  assert.throws(() => files.get([two.id], Date.now() + 13 * 3600000), { status: 410 });
  assert.deepEqual(files.get(undefined), []);
});

test('Bob notices an email that mentions a file it doesn’t have', () => {
  assert.equal(mentionsAttachment('Hi Joe, the estimate is attached.'), true);
  assert.equal(mentionsAttachment('See you at lunch.'), false);
  assert.equal(mentionsAttachment('FYI\n\n---------- Forwarded message ----------\nSee the attached file.'), false);
});

test('Google: read, organize, delete, and send email, and change every calendar, asking before anything risky', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-full-'));
  const port = 14000 + Math.floor(Math.random() * 400) * 2;
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/google-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
      GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', BOB_ALLOWED_EMAILS: '', BOB_ADMIN_EMAILS: 'ann@gmail.example' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.stderr.on('data', chunk => process.stderr.write(chunk));
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  // A signed-in person, made directly in the databases (signing in has its own tests).
  const { accessList } = await import('../access.mjs');
  const { hashPassword } = await import('../passwords.mjs');
  const access = accessList({ dataDir: dir, DatabaseSync });
  access.addLogin('Ann', await hashPassword('garden-party-7'), 'ann@gmail.example');
  const signin = await fetch(origin + '/api/signin', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ann', password: 'garden-party-7' }) });
  const cookie = signin.headers.get('set-cookie').split(';')[0];
  const get = path => fetch(origin + path, { headers: { cookie }, redirect: 'manual' });
  const post = async (path, body) => {
    const response = await fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify({ timeZone: 'America/New_York', ...body }) });
    return { status: response.status, body: await response.json() };
  };
  const yes = result => { assert.ok(result.body.approval, JSON.stringify(result.body)); return post('approvals/approve', { id: result.body.approval.id }); };
  const google = async () => (await fetch('http://127.0.0.1:' + (port + 1))).json();
  const status = async () => (await get('/api/status')).json();
  async function connect(code) {
    const url = new URL((await get('/auth/google')).headers.get('location'));
    return { url, back: await get('/auth/callback?code=' + code + '&state=' + url.searchParams.get('state')) };
  }

  const refused = await connect('limited');
  assert.match(refused.url.searchParams.get('scope'), /gmail\.modify.*calendar\.calendarlist\.readonly.*auth\/calendar\.events$/);
  assert.equal(refused.back.headers.get('location'), '/?google=error', 'missing permissions are not accepted');
  await connect('full');
  const connected = await status();
  assert.deepEqual([connected.googleConnected, connected.googleNeedsReconnect, connected.calendarConnected, connected.mailSearchConnected], [true, false, true, true]);

  // Reading: the text, everyone on it, and attached files.
  const message = (await post('mail/message', { id: 'm1' })).body;
  assert.deepEqual([message.body, message.cc, message.me], ['Hello from Garden club', 'pat@friends.example', 'ann@gmail.example']);
  assert.deepEqual(message.attachments, [{ ref: '1', name: 'Plan "A".pdf', type: 'application/pdf', size: 5 }]);
  const file = await get('/api/mail/attachment?id=m1&file=1');
  assert.equal(await file.text(), '%PDF-');
  assert.match(file.headers.get('content-disposition'), /^attachment;/);
  assert.equal(file.headers.get('content-type'), 'application/octet-stream');

  // Organizing goes straight through and can be undone.
  const [filed] = (await post('mail/organize', { items: [{ id: 'm1', op: 'move', folderName: 'Recipes' }] })).body.items;
  assert.deepEqual((await google()).labels.m1.sort(), ['Label_1', 'UNREAD']);
  await post('mail/organize', { items: [{ id: filed.id, ...filed.undo }] });
  assert.deepEqual((await google()).labels.m1.sort(), ['INBOX', 'UNREAD']);
  assert.equal((await post('mail/organize', { items: [{ id: 'm1', op: 'move', folderName: 'Nope' }] })).status, 404);
  assert.equal((await post('mail/organize', { items: [{ id: 'm1', op: 'delete' }] })).status, 400, 'deleting is not a way of organizing');
  const [spam] = (await post('mail/organize', { items: [{ id: 'm2', op: 'spam' }] })).body.items;
  await post('mail/organize', { items: [{ id: 'm2', ...spam.undo }] });
  assert.deepEqual((await google()).labels.m2, ['INBOX']);

  // Deleting.
  const trash = await post('mail/trash', { ids: ['m1', 'm2'] });
  assert.equal(trash.body.approval.title, 'Delete these 2 emails?');
  assert.ok(!(await google()).labels.m1.includes('TRASH'));
  assert.equal((await yes(trash)).body.trashed, 2);
  assert.ok((await google()).labels.m2.includes('TRASH'));
  assert.equal((await yes(trash)).status, 409, 'a yes works once');
  await post('mail/organize', { items: [{ id: 'm1', op: 'restore' }] });
  assert.ok((await google()).labels.m1.includes('INBOX'));

  // Sending: what goes out is what was asked about, whatever comes with the yes.
  const { id } = (await post('prepare-email', { recipient: 'lily@friends.example', threadId: 't-m1' })).body;
  const email = { id, subject: 'Hello', body: 'See you there.', cc: ['pat@friends.example'], send: true };
  assert.equal((await post('commit', { ...email, cc: ['not an address'] })).status, 400);
  const asked = await post('commit', email);
  assert.match(asked.body.approval.title, /lily@friends\.example, pat@friends\.example/);
  assert.equal((await google()).sent.length, 0);
  const sent = await post('approvals/approve', { id: asked.body.approval.id, subject: 'Changed', recipient: 'stranger@evil.example' });
  assert.equal(sent.body.sent, true);
  const [raw] = (await google()).sent;
  assert.match(raw, /^To: lily@friends\.example\r\nCc: pat@friends\.example\r\n/);
  assert.equal((await post('commit', email)).body.approval, undefined, 'the same email is not sent again');

  // Attaching: one picked file and one from an email being forwarded, both named in the question.
  const upload = (name, type, content, headers = {}) => fetch(origin + '/api/mail/files?' + new URLSearchParams({ name, type }),
    { method: 'POST', headers: { cookie, origin, 'content-type': 'application/octet-stream', ...headers }, body: content });
  assert.equal((await upload('x', '', 'x', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await upload('big.bin', '', Buffer.alloc(18 * 1024 * 1024 + 1))).status, 413);
  const photo = Buffer.from(Array.from({ length: 5000 }, (_, index) => index % 256));
  const picked = await (await upload('Été "photo".jpg', 'image/jpeg', photo)).json();
  const kept = (await post('mail/files/from-email', { id: 'm1', file: '1' })).body;
  assert.deepEqual([picked.name, picked.size, kept.name], ['Été "photo".jpg', 5000, 'Plan "A".pdf']);
  const next = (await post('prepare-email', { recipient: 'lily@friends.example', threadId: 't-m1' })).body;
  const withFiles = { id: next.id, subject: 'Photos', body: 'Here they are.', files: [picked.id, kept.id], send: true };
  assert.equal((await post('commit', { ...withFiles, files: [picked.id, 'gone'] })).status, 410, 'never sent with a file missing');
  const question = await post('commit', withFiles);
  assert.match(question.body.approval.title, /with 2 files to lily/);
  assert.deepEqual(question.body.approval.lines.slice(-2), ['Attached: Été "photo".jpg (5 KB)', 'Attached: Plan "A".pdf (1 KB)']);
  assert.equal((await google()).sent.length, 1);
  await yes(question);
  const source = (await google()).sent[1];
  assert.match(source, /^Thread: t-m1\r\nTo: lily/);
  const parsed = await simpleParser(source);
  assert.equal(parsed.text.trim(), 'Here they are.');
  assert.deepEqual(parsed.attachments.map(row => [row.filename, row.contentType, row.content.length]), [['Été "photo".jpg', 'image/jpeg', 5000], ['Plan "A".pdf', 'application/pdf', 5]]);
  assert.ok(parsed.attachments[0].content.equals(photo));
  const again = (await post('prepare-email', { recipient: 'lily@friends.example' })).body;
  assert.equal((await post('commit', { ...withFiles, id: again.id })).status, 410, 'files are dropped once the email is out');

  // Calendars: all of them, with what can be changed.
  const events = Object.fromEntries((await post('brief', { period: 'home', anchor: '2026-12-27', length: 7 })).body.events.map(event => [event.title, event]));
  assert.deepEqual(Object.keys(events), ['Dentist', 'Birthday lunch', 'Board meeting', 'Choir', 'New Year', 'Family picnic']);
  assert.deepEqual([events['Family picnic'].editable, events['New Year'].editable, events['Board meeting'].editable, events['Board meeting'].invited], [true, false, false, true]);
  assert.deepEqual((await (await get('/api/calendars')).json()).calendars, [{ id: 'google', name: 'Google Calendar' }, { id: 'google:family@group', name: 'Family' }]);

  // Without guests, Save is enough. With guests, they are only emailed after a yes.
  const later = { dateTime: '2026-12-28T18:00:00Z', endDateTime: '2026-12-28T19:00:00Z' };
  assert.equal((await post('calendar/save', { ...events.Dentist, ...later })).body.event.dateTime, '2026-12-28T18:00:00.000Z');
  assert.equal((await post('calendar/save', { ...events.Dentist, title: 'Stale' })).status, 409);
  assert.equal((await post('calendar/save', { ...events['Family picnic'], title: 'Big picnic' })).body.event.id, events['Family picnic'].id);
  assert.deepEqual((await google()).notified, []);
  const change = await post('calendar/save', { ...events['Birthday lunch'], ...later, guests: undefined, move: true });
  assert.match(change.body.approval.lines.join(' '), /lily@friends\.example/, 'the server notices guests the page left out');
  assert.equal((await google()).events['primary/party'].start.dateTime, '2026-12-29T15:00:00Z');
  await yes(change);
  const invite = await post('calendar/save', { ...events.Choir, version: '"1"', guests: ['pat@friends.example'] });
  await yes(invite);
  const now = await google();
  assert.deepEqual(now.notified, ['changed Birthday lunch', 'changed Choir']);
  assert.equal(now.events['primary/party'].attendees[1].responseStatus, 'accepted', 'answers are kept');
  const fresh = await post('calendar/save', { title: 'Swim', date: '2027-01-02', endDate: '2027-01-03', calendar: 'google:family@group', guests: [] });
  assert.match(fresh.body.event.id, /^g\./, 'it went to the family calendar');

  // Deleting events and answering invitations.
  const remove = await post('calendar/delete', { id: events.Dentist.id });
  assert.ok((await google()).events['primary/solo']);
  await yes(remove);
  assert.equal((await google()).events['primary/solo'], undefined);
  const stale = await post('calendar/delete', { id: events['Family picnic'].id });
  await post('calendar/save', { ...(await post('brief', { period: 'home', anchor: '2026-12-27', length: 7 })).body.events.find(event => event.title === 'Big picnic'), title: 'Bigger picnic' });
  assert.equal((await yes(stale)).status, 409, 'an event that changed after the question is not deleted');
  assert.equal((await post('calendar/delete', { id: events['New Year'].id })).status, 403);
  await yes(await post('calendar/respond', { id: events['Board meeting'].id, answer: 'accepted' }));
  assert.equal((await google()).events['primary/invite'].attendees[0].responseStatus, 'accepted');

  const history = (await (await get('/api/approvals')).json()).approvals;
  assert.ok(history.some(row => row.status === 'approved') && history.some(row => row.status === 'failed'));
});
