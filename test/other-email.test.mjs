import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { graphQuery, guessProvider, imapCriteria, imapSettings, linkedId, parseLinkedId, planFromQuery } from '../mail-accounts.mjs';

test('mail ids route back to the right account, and providers are recognized from the address', () => {
  const id = linkedId('0123456789abcdef', 'SU5CT1g_42');
  assert.deepEqual(parseLinkedId(id), { account: '0123456789abcdef', ref: 'SU5CT1g_42' });
  assert.equal(parseLinkedId('18c2f0aa9'), null, 'Gmail ids are left alone');
  assert.equal(guessProvider('ann@hotmail.com'), 'microsoft');
  assert.equal(guessProvider('ann@yahoo.co.uk'), 'yahoo');
  assert.equal(guessProvider('ann@me.com'), 'icloud');
  assert.equal(guessProvider('ann@aol.com'), 'aol');
  assert.equal(guessProvider('ann@family.org'), 'other');
});

test('IMAP searches use the words and dates from the request', () => {
  const criteria = imapCriteria({ terms: ['roof'], person: 'joe', since: '2026-11-01T00:00:00Z', until: '2026-11-15T00:00:00Z' });
  assert.equal(criteria.since.toISOString(), '2026-11-01T00:00:00.000Z');
  assert.equal(criteria.before.toISOString(), '2026-11-15T00:00:00.000Z');
  assert.deepEqual(criteria.or.slice(0, 3), [{ subject: 'roof' }, { from: 'roof' }, { body: 'roof' }]);
  assert.equal(criteria.or.length, 6);
  assert.deepEqual(imapCriteria({ terms: [] }), { all: true });
});

test('Gmail-style queries from the assistant become a plan other mailboxes understand', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const plan = planFromQuery('from:alex subject:(roof repair) newer_than:7d -unsubscribe OR budget is:unread', now);
  assert.equal(plan.person, 'alex');
  assert.deepEqual(plan.terms, ['roof', 'repair', 'budget']);
  assert.equal(plan.since, '2026-12-15T12:00:00.000Z');
  const sent = planFromQuery('to:"Mary Jo" after:2026/12/01', now);
  assert.equal(sent.person, 'Mary Jo');
  assert.equal(sent.sentByMe, true);
  assert.equal(sent.since, '2026-12-01T00:00:00.000Z');
});

test('Outlook searches use words, sender, dates, and the right folder, and never mix search with filter', () => {
  const read = plan => { const [path, query] = graphQuery(plan).split('?'); return { path, params: new URLSearchParams(query) }; };
  const words = read({ terms: ['roof'], person: 'Joe "x" Roofer', since: '2026-12-10T00:00:00Z' });
  assert.equal(words.path, '/me/messages');
  assert.equal(words.params.get('$search'), '"(roof OR from:(Joe  x  Roofer)) AND received>=2026-12-09"');
  assert.equal(words.params.has('$filter') || words.params.has('$orderby'), false);
  const dates = read({ terms: [], since: '2026-12-10T00:00:00Z' });
  assert.equal(dates.params.get('$filter'), 'receivedDateTime ge 2026-12-10T00:00:00.000Z');
  assert.equal(read({ terms: [] }).path, '/me/mailFolders/inbox/messages');
  assert.equal(read({ terms: ['roof'], sentByMe: true }).path, '/me/mailFolders/sentitems/messages');
});

test('IMAP settings fill in known providers and refuse private network addresses', () => {
  const yahoo = imapSettings('yahoo', { email: ' Ann@Yahoo.com ', password: 'abcd efgh ijkl mnop' });
  assert.equal(yahoo.email, 'ann@yahoo.com');
  assert.equal(yahoo.secret.password, 'abcdefghijklmnop', 'spaces in pasted app passwords are removed');
  assert.equal(yahoo.secret.imapHost, 'imap.mail.yahoo.com');
  assert.throws(() => imapSettings('other', { email: 'a@b.org', password: 'secret', imapHost: '192.168.1.5', smtpHost: 'smtp.b.org' }), /isn’t allowed/);
  assert.throws(() => imapSettings('other', { email: 'a@b.org', password: 'secret', imapHost: 'mail.localhost', smtpHost: 'smtp.b.org' }), /isn’t allowed/);
  assert.throws(() => imapSettings('yahoo', { email: 'not-an-email', password: 'x1234' }), /full email address/);
});

test('Outlook links per person, shows up in Find, opens, stars, and only sends after the reviewed Send', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-mail-'));
  const port = 10900 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/microsoft-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '',
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', MICROSOFT_CLIENT_ID: 'ms-client', MICROSOFT_CLIENT_SECRET: 'ms-secret' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const cookie = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const other = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const post = (path, body, who = cookie) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie: who, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async response => ({ status: response.status, body: await response.json() }));

  const start = await fetch(origin + '/auth/microsoft', { headers: { cookie }, redirect: 'manual' });
  const signIn = new URL(start.headers.get('location'));
  assert.equal(signIn.hostname, 'login.microsoftonline.com');
  assert.match(signIn.searchParams.get('scope'), /Mail\.ReadWrite/);
  const back = await fetch(origin + '/auth/microsoft/callback?code=abc&state=' + signIn.searchParams.get('state'), { headers: { cookie }, redirect: 'manual' });
  assert.equal(back.headers.get('location'), '/?mail=connected');
  const replay = await fetch(origin + '/auth/microsoft/callback?code=abc&state=' + signIn.searchParams.get('state'), { headers: { cookie }, redirect: 'manual' });
  assert.equal(replay.headers.get('location'), '/?mail=error', 'a sign-in link works once');
  const blocked = new URL((await fetch(origin + '/auth/microsoft', { headers: { cookie }, redirect: 'manual' })).headers.get('location'));
  const approval = await fetch(origin + '/auth/microsoft/callback?error=consent_required&error_description=AADSTS65001&state=' + blocked.searchParams.get('state'), { headers: { cookie }, redirect: 'manual' });
  assert.equal(approval.headers.get('location'), '/?mail=approval');

  const status = await (await fetch(origin + '/api/status', { headers: { cookie } })).json();
  assert.deepEqual(status.otherMail.map(account => account.email), ['ann@outlook.example']);
  const otherStatus = await (await fetch(origin + '/api/status', { headers: { cookie: other } })).json();
  assert.deepEqual(otherStatus.otherMail, [], 'another person never sees it');

  // The token is sealed in this person's own database.
  const key = cookie.match(/bob=([a-f0-9]{32})/)[1];
  const db = new DatabaseSync(join(dir, 'users', key, 'bob.sqlite'));
  const stored = db.prepare('SELECT data FROM mail_accounts').get().data;
  db.close();
  assert.doesNotMatch(stored, /ms-refresh|ms-access/);

  const found = await post('find/online', { request: 'find the email about the roof' });
  assert.equal(found.status, 200);
  const item = found.body.sources.mail.items[0];
  assert.equal(item.title, 'Roof repair estimate');
  assert.equal(item.mailbox, 'ann@outlook.example');
  assert.ok(parseLinkedId(item.id));

  assert.ok(!found.body.sources.mail.items.some(row => /prize/.test(row.title)), 'junk mail is left out');
  const inbox = await post('connected-search', { inbox: true });
  assert.deepEqual(inbox.body.sources.mail.items.map(row => row.title), ['Roof repair estimate'], 'the inbox check shows only what is new or starred');

  const opened = await post('mail/message', { id: item.id });
  assert.equal(opened.body.body, 'Here is the estimate for the roof.');
  assert.equal(opened.body.address, 'joe@roofs.example');
  assert.equal((await post('mail/message', { id: item.id }, other)).status, 404, 'another person cannot open it');

  const starred = await post('mail/modify', { id: item.id, add: ['STARRED'], remove: ['UNREAD'] });
  assert.equal(starred.body.starred, true);
  assert.equal(starred.body.unread, false);
  const archived = await post('mail/modify', { id: item.id, remove: ['INBOX'] });
  assert.equal(archived.body.inInbox, false);
  assert.notEqual(archived.body.id, item.id, 'moved emails get a new id for Undo');
  const restored = await post('mail/modify', { id: archived.body.id, add: ['INBOX'] });
  assert.equal(restored.body.inInbox, true);

  // Reply: a draft first, then Send only after a separate yes.
  const prepared = await post('prepare-email', { recipient: 'joe@roofs.example', mailbox: opened.body.account, replyTo: restored.body.id });
  assert.equal(prepared.status, 200);
  const draft = await post('commit', { id: prepared.body.id, subject: 'Re: Roof repair estimate', body: 'Thanks, Joe. That works.' });
  assert.equal(draft.body.sent, false);
  assert.equal(draft.body.from, 'ann@outlook.example');
  const prepared2 = await post('prepare-email', { recipient: 'joe@roofs.example', mailbox: opened.body.account, replyTo: restored.body.id });
  const sent = await post('commit', { id: prepared2.body.id, subject: 'Re: Roof repair estimate', body: 'Thanks, Joe. That works.', send: true });
  assert.equal(sent.body.sent, undefined, 'asking to send does not send');
  assert.match(sent.body.approval.title, /Send this email to joe@roofs\.example now\?/);
  assert.equal((await post('approvals/approve', { id: sent.body.approval.id }, other)).status, 404, 'another person cannot answer for them');
  assert.equal((await post('approvals/approve', { id: sent.body.approval.id })).body.sent, true);

  // Folders, spam, and the Trash.
  const folders = await post('mail/folders', { id: restored.body.id });
  assert.deepEqual(folders.body.folders.map(folder => folder.name), ['Recipes']);
  const [filed] = (await post('mail/organize', { items: [{ id: restored.body.id, op: 'move', folderName: 'recipes' }] })).body.items;
  const [undone] = (await post('mail/organize', { items: [{ id: filed.id, ...filed.undo }] })).body.items;
  assert.equal((await post('mail/message', { id: undone.id })).body.inInbox, true, 'Undo puts it back where it was');
  const asked = await post('mail/trash', { ids: [undone.id] });
  assert.match(asked.body.approval.lines[0], /Roof repair estimate.*Joe Roofer/);
  assert.equal((await post('mail/message', { id: undone.id })).status, 200, 'still there until the Yes');
  const trashed = await post('approvals/approve', { id: asked.body.approval.id });
  assert.equal(trashed.body.trashed, 1);
  const [saved] = (await post('mail/organize', { items: [{ id: trashed.body.items[0].id, op: 'restore' }] })).body.items;
  assert.equal((await post('mail/message', { id: saved.id })).body.inInbox, true);

  // The Outlook calendar.
  const week = { period: 'home', timeZone: 'America/New_York', anchor: '2026-12-27', length: 7 };
  const events = async () => (await post('brief', week)).body.events;
  const find = async title => (await events()).find(event => event.title === title);
  const [call, lunch, review, trip] = await Promise.all(['Roof call', 'Team lunch', 'Yearly review', 'Trip'].map(find));
  assert.deepEqual([trip.date, trip.endDate, call.dateTime], ['2026-12-29', '2026-12-31', '2026-12-28T17:00:00.000Z']);
  assert.deepEqual([call.editable, review.editable, review.invited, lunch.guests[0].response], [true, false, true, 'accepted']);
  const zone = { timeZone: 'America/New_York' };
  const moved = await post('calendar/save', { ...zone, ...call, dateTime: '2026-12-28T19:00:00Z', endDateTime: '2026-12-28T20:00:00Z' });
  assert.equal(moved.body.event.dateTime, '2026-12-28T19:00:00.000Z');
  assert.match(moved.body.event.notes, /meet\.example/, 'untouched notes keep the meeting link');
  assert.equal((await post('calendar/save', { ...zone, ...call, title: 'Late change' })).status, 409, 'an older copy cannot overwrite a newer one');
  const cancel = await post('calendar/delete', { ...zone, id: lunch.id });
  assert.match(cancel.body.approval.lines.join(' '), /joe@roofs\.example.*cancelled/);
  assert.ok(await find('Team lunch'));
  assert.equal((await post('approvals/approve', { id: cancel.body.approval.id })).body.deleted, true);
  assert.equal(await find('Team lunch'), undefined);
  const decline = await post('calendar/respond', { ...zone, id: review.id, answer: 'declined' });
  await post('approvals/approve', { id: decline.body.approval.id });
  assert.equal(await find('Yearly review'), undefined);
  const added = await post('calendar/save', { ...zone, title: 'Book club', dateTime: '2026-12-30T19:00:00Z', endDateTime: '2026-12-30T20:00:00Z', guests: ['lily@friends.example'] });
  assert.match(added.body.approval.title, /invite the guests/);
  assert.equal(await find('Book club'), undefined);
  assert.equal((await post('approvals/approve', { id: added.body.approval.id })).body.event.guests[0].email, 'lily@friends.example');

  assert.equal((await post('mail-accounts/remove', { id: opened.body.account })).status, 200);
  assert.deepEqual((await (await fetch(origin + '/api/status', { headers: { cookie } })).json()).otherMail, []);
});

test('a wrong app password or unreachable server is explained and nothing is saved', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-mail-'));
  const port = 5400 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const cookie = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const response = await fetch(origin + '/api/mail-accounts/connect', {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'other', email: 'ann@nowhere.invalid', password: 'app-pass', imapHost: 'imap.nowhere.invalid', smtpHost: 'smtp.nowhere.invalid' }),
  });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /couldn’t reach/);
  assert.deepEqual((await (await fetch(origin + '/api/status', { headers: { cookie } })).json()).otherMail, []);
});
