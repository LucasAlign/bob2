// Several Google accounts for one person: nothing gets mixed up, and the first is never replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sanitizeActions } from '../agent.mjs';

test('the AI may name an address to send from, and the server decides', () => {
  const [action] = sanitizeActions([{ type: 'email', recipient: 'joe@x.example', from: 'Ann.Work@gmail.example', subject: 's', body: 'b' }], 'joe@x.example');
  assert.equal(action.from, 'ann.work@gmail.example');
});

test('one person uses two Google accounts side by side', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-more-'));
  const port = 7200 + Math.floor(Math.random() * 400) * 2;
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/google-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
      GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', BOB_ALLOWED_EMAILS: '', BOB_ADMIN_EMAILS: 'ann@gmail.example' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const { accessList } = await import('../access.mjs');
  const { hashPassword } = await import('../passwords.mjs');
  accessList({ dataDir: dir, DatabaseSync }).addLogin('Ann', await hashPassword('garden-party-7'), 'ann@gmail.example');
  const signin = await fetch(origin + '/api/signin', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ann', password: 'garden-party-7' }) });
  const cookie = signin.headers.get('set-cookie').split(';')[0];
  const get = path => fetch(origin + path, { headers: { cookie }, redirect: 'manual' });
  const json = async path => (await get(path)).json();
  const post = async (path, body) => {
    const response = await fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify({ timeZone: 'America/New_York', ...body }) });
    return { status: response.status, body: await response.json() };
  };
  const yes = result => { assert.ok(result.body.approval, JSON.stringify(result.body)); return post('approvals/approve', { id: result.body.approval.id }); };
  const google = async (which = '') => (await fetch('http://127.0.0.1:' + (port + 1) + '/' + which)).json();
  const connect = async (code, path = '/auth/google/add') => {
    const url = new URL((await get(path)).headers.get('location'));
    return { url, to: (await get('/auth/callback?code=' + code + '&state=' + url.searchParams.get('state'))).headers.get('location') };
  };

  assert.equal((await connect('full', '/auth/google')).to, '/?google=connected');
  const second = await connect('second');
  assert.equal(second.url.searchParams.get('prompt'), 'select_account consent');
  assert.equal(second.to, '/?google=added');
  const status = await json('/api/status');
  assert.equal(status.googleEmail, 'ann@gmail.example');
  assert.deepEqual(status.otherMail.map(row => [row.provider, row.email, row.reconnect]), [['google', 'ann.work@gmail.example', undefined]]);
  const work = status.otherMail[0].id;

  // Choosing the other account on "Reconnect Google", or adding either one twice, changes nothing about the first.
  const again = await connect('second', '/auth/google');
  assert.equal(again.url.searchParams.get('login_hint'), 'ann@gmail.example');
  assert.equal((await connect('full')).to, '/?google=connected');
  const same = await json('/api/status');
  assert.deepEqual([same.googleEmail, same.otherMail.map(row => row.id)], ['ann@gmail.example', [work]]);
  // Its key is sealed on disk, like every other sign-in.
  const [user] = readdirSync(join(dir, 'users'));
  for (const file of readdirSync(join(dir, 'users', user))) assert.equal(readFileSync(join(dir, 'users', user, file)).includes('refresh-2'), false, file);

  // Email from both, each saying where it is.
  const inbox = (await post('connected-search', { inbox: true })).body.sources.mail.items;
  const budget = inbox.find(row => row.title === 'Budget review');
  assert.equal(budget.mailbox, 'ann.work@gmail.example');
  assert.equal(inbox.find(row => row.title === 'Garden club').mailbox, 'ann@gmail.example');
  assert.match(budget.url, /authuser=ann\.work%40gmail\.example#all\//);
  const opened = (await post('mail/message', { id: budget.id })).body;
  assert.deepEqual([opened.body, opened.account, opened.me], ['Hello from Budget review', work, 'ann.work@gmail.example']);
  const sorted = (await post('sorted/refresh', {})).body;
  assert.deepEqual(sorted.trouble, []);
  assert.ok(sorted.emails.some(row => row.subject === 'Budget review' || row.title === 'Budget review'), JSON.stringify(sorted.emails));

  // Organizing and deleting happen in the account the email is in.
  const [filed] = (await post('mail/organize', { items: [{ id: budget.id, op: 'move', folderName: 'Recipes' }] })).body.items;
  assert.deepEqual((await google('second')).labels.w1.sort(), ['Label_1', 'UNREAD']);
  await post('mail/organize', { items: [{ id: filed.id, ...filed.undo }] });
  const trash = await yes(await post('mail/trash', { ids: [budget.id, 'm2'] }));
  assert.equal(trash.body.trashed, 2);
  assert.ok((await google('second')).labels.w1.includes('TRASH') && (await google()).labels.m2.includes('TRASH'));
  await post('mail/organize', { items: [{ id: budget.id, op: 'restore' }] });

  // Sending: the question names the address, and it goes out from that one only.
  assert.deepEqual((await json('/api/mail/senders')).senders, [{ id: 'gmail', email: 'ann@gmail.example' }, { id: work, email: 'ann.work@gmail.example' }]);
  const write = async fields => post('commit', { id: (await post('prepare-email', { recipient: 'gary@work.example', ...fields })).body.id, subject: 'Budget', body: 'Looks good.', send: true });
  const reply = await write({ mailbox: work, threadId: opened.threadId, inReplyTo: opened.messageId });
  assert.equal(reply.body.approval.title, 'Send this email from ann.work@gmail.example to gary@work.example now?');
  assert.equal((await yes(reply)).body.from, 'ann.work@gmail.example');
  assert.deepEqual([(await google()).sent.length, (await google('second')).sent.length], [0, 1]);
  const usual = await write({});
  assert.match(usual.body.approval.title, /from ann@gmail\.example to/);
  await yes(usual);
  assert.deepEqual([(await google()).sent.length, (await google('second')).sent.length], [1, 1]);
  assert.equal((await post('prepare-email', { recipient: 'gary@work.example', mailbox: '0123456789abcdef' })).status, 409, 'never quietly from another address');

  // Calendars of both. The meeting both were invited to is shown once.
  const events = (await post('brief', { period: 'home', anchor: '2026-12-27', length: 7 })).body.events;
  assert.equal(events.filter(event => event.title === 'Board meeting').length, 1);
  const sync = events.find(event => event.title === 'Work sync');
  assert.deepEqual([sync.calendar, sync.editable], ['ann.work@gmail.example', true]);
  assert.equal(events.find(event => event.title === 'Dentist').calendar, 'ann@gmail.example');
  assert.deepEqual((await json('/api/calendars')).calendars.map(row => row.name), ['ann@gmail.example', 'Family', 'ann.work@gmail.example', 'ann.work@gmail.example · Family']);
  const moved = await post('calendar/save', { ...sync, title: 'Work catch-up' });
  assert.equal(moved.body.event.id, sync.id);
  assert.equal((await google('second')).events['primary/sync'].summary, 'Work catch-up');
  const picnic = await post('calendar/save', { title: 'Office party', date: '2027-01-02', endDate: '2027-01-03', calendar: work + ':family@group', guests: [] });
  assert.ok((await yes(await post('calendar/delete', { id: picnic.body.event.id }))).body.deleted);

  // Google ends one connection: the other keeps working, and Connections says which one to fix.
  await google('second/end');
  const half = (await post('connected-search', { inbox: true })).body.sources.mail;
  assert.match(half.error, /ann\.work@gmail\.example needs to be connected again/);
  assert.ok(half.items.length);
  assert.equal((await json('/api/status')).otherMail[0].reconnect, true);
  const fix = new URL((await get('/auth/google/add?account=' + work)).headers.get('location'));
  assert.equal(fix.searchParams.get('login_hint'), 'ann.work@gmail.example');
  await google('second/allow');
  assert.equal((await connect('second')).to, '/?google=added');
  assert.equal((await json('/api/status')).otherMail[0].reconnect, undefined);

  // The same for the main account. It keeps its place, even when another account is connected meanwhile.
  await google('end');
  const rest = (await post('connected-search', { inbox: true })).body.sources.mail;
  assert.deepEqual(rest.items.map(row => row.title), ['Budget review']);
  assert.match(rest.error, /ann@gmail\.example needs to be connected again/);
  const without = (await post('brief', { period: 'home', anchor: '2026-12-27', length: 7 })).body;
  assert.match(without.trouble, /ann@gmail\.example needs to be connected again/);
  assert.ok(without.events.some(event => event.title === 'Work catch-up'));
  assert.deepEqual([(await json('/api/status')).googleConnected, (await json('/api/status')).googleEnded], [false, 'ann@gmail.example']);
  assert.equal((await connect('second', '/auth/google')).to, '/?google=added');
  assert.equal((await json('/api/status')).googleEnded, 'ann@gmail.example');
  await google('allow');
  const back = await connect('full', '/auth/google');
  assert.equal(back.url.searchParams.get('login_hint'), 'ann@gmail.example');
  assert.deepEqual([(await json('/api/status')).googleConnected, (await json('/api/status')).googleEnded], [true, null]);
  assert.equal((await post('mail-accounts/remove', { id: work })).body.removed, true);
  assert.equal((await json('/api/status')).googleConnected, true);
});
