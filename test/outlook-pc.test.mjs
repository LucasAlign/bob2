import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

globalThis.localStorage ??= { getItem: () => null, setItem() {} };
const { intentFor } = await import('../public/everyday.js');

test('asking for Outlook in the conversation starts connecting it', () => {
  for (const words of ['connect to outlook', 'can you connect to my outlook?', 'Connect Bob to Outlook', 'I want you to connect to my work Outlook email']) {
    assert.deepEqual(intentFor(words), { kind: 'outlook', computer: false }, words);
  }
  for (const words of ['connect to outlook on my computer', 'use Gary’s Outlook on this PC', 'link outlook 2019', "access gary's outlook on his laptop"]) {
    assert.deepEqual(intentFor(words), { kind: 'outlook', computer: true }, words);
  }
  assert.deepEqual(intentFor('connect my yahoo mail'), { kind: 'view', view: 'connections' });
  assert.notEqual(intentFor('check my outlook').kind, 'outlook');
  assert.notEqual(intentFor('add the outlook for sales to my notes').kind, 'outlook');
});

const { helperAnswer, outlookPcBox } = await import('../outlook-pc.mjs');

async function startBob(context) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-outlook-pc-'));
  // fetch refuses some ports, such as 6665; there are none in this range.
  const port = 12500 + Math.floor(Math.random() * 1500);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const newPerson = async () => (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const cookie = await newPerson();
  const post = (path, body = {}, who = cookie) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie: who, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async response => ({ status: response.status, body: await response.json() }));
  const status = async (who = cookie) => (await fetch(origin + '/api/status', { headers: { cookie: who } })).json();
  const result = async id => {
    for (let tries = 0; tries < 100; tries++) {
      const { result } = await (await fetch(origin + '/api/search?id=' + id, { headers: { cookie } })).json();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('No answer from the helper');
  };
  return { dir, origin, newPerson, post, status, result };
}

const ref = 'AB'.repeat(20) + '-0123456789ab';

test('Outlook on the computer: agreed to there, then searched, read, answered, and changed from Bob', async context => {
  const { origin, newPerson, post, status, result } = await startBob(context);
  assert.deepEqual((await post('mail-accounts/outlook-pc')).body, { needsHelper: true });

  const { body: { code } } = await post('pair');
  const device = (path, body, token) => fetch(origin + '/device/' + path, { method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }).then(response => response.json());
  const { token } = await device('pair', { code, name: 'GARY-PC', version: 4 });
  const old = await post('mail-accounts/outlook-pc');
  assert.equal(old.status, 409);
  assert.match(old.body.error, /needs an update/);

  // Reopening the helper brings the new version without pairing again.
  const answers = {
    'mail-connect': () => ({ addresses: ['Gary@sbra.example'] }),
    'mail-search': () => ({ mail: { items: [
      { ref, mailbox: 'gary@sbra.example', subject: 'Roof estimate', from: 'Dana <dana@sbra.example>', date: new Date().toISOString(), snippet: 'The roof', unread: true, starred: false },
      { ref: '../../etc', subject: 'Bad id' }] } }),
    'mail-read': () => ({ mail: { mailbox: 'gary@sbra.example', subject: 'Roof estimate', from: 'Dana <dana@sbra.example>', to: 'Gary', date: new Date().toISOString(), body: 'é'.repeat(19000), unread: true, starred: false } }),
    'mail-open': () => ({ opened: true }),
    'mail-forget': () => ({}),
  };
  const jobs = [];
  let version = 6;
  let running = true;
  context.after(() => { running = false; });
  const helper = (async () => {
    while (running) {
      const { job } = await device('poll', { version }, token).catch(() => ({}));
      if (job) { jobs.push(job); await device('result', { id: job.id, ...answers[job.action]() }, token); }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  })();
  await new Promise(resolve => setTimeout(resolve, 200));

  assert.equal((await post('mail-accounts/outlook-pc')).status, 409, 'the read-only helper updates before it asks the wider question');
  version = 8;
  await new Promise(resolve => setTimeout(resolve, 200));
  answers['mail-connect'] = () => ({ error: true, reason: 'mail-declined' });
  assert.match((await result((await post('mail-accounts/outlook-pc')).body.id)).error, /Nobody pressed Yes/);
  assert.deepEqual((await status()).otherMail, [], 'saying No connects nothing');
  answers['mail-connect'] = () => ({ addresses: ['Gary@sbra.example'] });
  const asked = await post('mail-accounts/outlook-pc');
  assert.equal(asked.body.computer, 'GARY-PC');
  assert.deepEqual(await result(asked.body.id), { connected: 'gary@sbra.example' });
  assert.deepEqual((await status()).otherMail.map(({ provider, email, readOnly }) => ({ provider, email, readOnly })), [{ provider: 'outlook-pc', email: 'gary@sbra.example', readOnly: undefined }]);
  const other = await newPerson();
  assert.deepEqual((await status(other)).otherMail, [], 'nobody else sees it');

  const found = (await post('find/online', { plan: { terms: ['roof'], person: 'Dana' } })).body.sources.mail;
  assert.deepEqual(found.items.map(item => [item.title, item.mailbox]), [['Roof estimate', 'gary@sbra.example']]);
  assert.deepEqual([jobs.at(-1).mail.mode, jobs.at(-1).mail.terms, jobs.at(-1).mail.person], ['search', ['roof'], 'Dana']);
  await post('connected-search', { inbox: true });
  assert.equal(jobs.at(-1).mail.mode, 'new');

  const id = found.items[0].id;
  const opened = await post('mail/message', { id });
  assert.equal(opened.body.readOnly, false);
  assert.equal(opened.body.address, 'dana@sbra.example');
  assert.equal(opened.body.body.length, 19000, 'long emails fit');
  assert.equal((await post('mail/message', { id }, other)).status, 404);
  assert.equal((await post('mail/open', { id })).body.opened, true);

  answers['mail-modify'] = () => ({ mail: { ref, unread: true, starred: true, inInbox: true } });
  assert.deepEqual((await post('mail/modify', { id, add: ['STARRED'] })).body, { id, unread: true, starred: true, inInbox: true });
  answers['mail-send'] = () => ({ mail: { sent: true, waiting: true } });
  const prepared = await post('prepare-email', { recipient: 'dana@sbra.example', mailbox: opened.body.account, replyTo: id });
  const question = await post('commit', { id: prepared.body.id, subject: 'Re: Roof estimate', body: 'Yes please.', send: true });
  assert.notEqual(jobs.at(-1).action, 'mail-send', 'nothing is sent before the person approves it');
  const sent = await post('approvals/approve', { id: question.body.approval.id });
  assert.equal(sent.body.sent, true);
  assert.match(sent.body.note, /Outbox/);
  assert.deepEqual([jobs.at(-1).action, jobs.at(-1).mail.recipient, jobs.at(-1).mail.body, jobs.at(-1).mail.replyTo], ['mail-send', 'dana@sbra.example', 'Yes please.', ref]);

  answers['mail-search'] = () => ({ error: true, reason: 'outlook-closed' });
  assert.match((await post('find/online', { plan: { terms: ['roof'] } })).body.sources.mail.error, /Open Outlook there/);

  await post('mail-accounts/remove', { id: opened.body.account });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(jobs.at(-1).action, 'mail-forget', 'the permission on the computer is withdrawn too');
  assert.equal((await post('mail/message', { id })).status, 404);

  // With the computer off, Bob says so instead of claiming there is no such email.
  await result((await post('mail-accounts/outlook-pc')).body.id);
  running = false;
  await helper;
  await post('unpair');
  assert.match((await post('find/online', { plan: { terms: ['roof'] } })).body.sources.mail.error, /computer is off/);
});

test('the helper script is plain ASCII', () => {
  // Windows PowerShell reads a downloaded script without a byte-order mark as ANSI.
  assert.match(readFileSync(new URL('../companion/BobCompanion.ps1', import.meta.url), 'utf8'), /^[\x00-\x7F]*$/);
});

const pwsh = process.env.BOB_TEST_PWSH || 'pwsh';
const noPwsh = spawnSync(pwsh, ['-NoProfile', '-Command', '1']).status !== 0 && 'PowerShell is not installed';
const fakeOutlook = (context, dir, origin, code, answer, fail = '') => {
  const env = { ...process.env, LOCALAPPDATA: dir, COMPUTERNAME: 'GARY-PC', FAKE_FILTERS: join(dir, 'filters'), FAKE_OPENED: join(dir, 'opened'), FAKE_QUESTION: join(dir, 'question'), FAKE_CHANGES: join(dir, 'changes') };
  const child = spawn(pwsh, ['-NoProfile', '-File', 'test/fixtures/fake-outlook.ps1', '-Server', origin, '-Code', code, '-Folder', dir, '-Answer', answer, ...(fail ? ['-Fail', fail] : [])], { env });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  context.after(() => { child.kill(); if (process.env.BOB_TEST_VERBOSE) console.log(output); });
  return env;
};
const untilOnline = async status => {
  for (let tries = 0; tries < 150 && !(await status()).device?.online; tries++) await new Promise(resolve => setTimeout(resolve, 100));
};

test('the real helper script searches a pretend Outlook', { skip: noPwsh }, async context => {
  const { dir, origin, post, status, result } = await startBob(context);
  const env = fakeOutlook(context, dir, origin, (await post('pair')).body.code, 'Yes');
  await untilOnline(status);
  assert.deepEqual(await result((await post('mail-accounts/outlook-pc')).body.id), { connected: 'gary@sbra.example' });
  assert.match(readFileSync(env.FAKE_QUESTION, 'utf8'), /gary@sbra\.example[\s\S]*asks for your OK, in Bob, before it sends/);

  const roof = (await post('find/online', { plan: { terms: ["roof'"], since: '2020-01-01T00:00:00Z' } })).body.sources.mail;
  assert.equal(roof.error, undefined);
  assert.deepEqual(roof.items.map(item => item.title), ['Roof estimate', 'Old notes'], 'subfolders yes; junk, meeting invites, and other people’s mailboxes no');
  assert.equal(roof.items[0].detail, 'Dana <dana@sbra.example>');
  assert.match(readFileSync(env.FAKE_FILTERS, 'utf8'), /^@SQL=\("urn:schemas:httpmail:subject" LIKE '%roof%' OR .*ci_phrasematch 'roof'\) AND "urn:schemas:httpmail:datereceived" >= '/);
  const fresh = (await post('connected-search', { inbox: true })).body.sources.mail;
  assert.deepEqual(fresh.items.map(item => item.title), ['Roof estimate']);

  const message = (await post('mail/message', { id: roof.items[0].id })).body;
  assert.equal(message.body, 'The roof will cost $4,000.\nCafé at noon?');
  assert.equal((await post('mail/open', { id: roof.items[0].id })).status, 200);
  assert.equal(readFileSync(env.FAKE_OPENED, 'utf8').trim(), 'Roof estimate');
  const boss = roof.items[0].id.replace('A'.repeat(40), 'E'.repeat(40));
  assert.match((await post('mail/message', { id: boss })).body.error, /isn’t there any more/, 'an id from another mailbox is refused on the computer');
});

test('deleting, sending, and events with guests reach Outlook only after a Yes in Bob', { skip: noPwsh }, async context => {
  const { dir, origin, post, status, result } = await startBob(context);
  const env = fakeOutlook(context, dir, origin, (await post('pair')).body.code, 'Yes');
  await untilOnline(status);
  await result((await post('mail-accounts/outlook-pc')).body.id);
  const changes = () => existsSync(env.FAKE_CHANGES) ? readFileSync(env.FAKE_CHANGES, 'utf8').trim().split(/\r?\n/) : [];
  const search = async () => (await post('find/online', { plan: { terms: ['roof'] } })).body.sources.mail.items;
  const timeZone = 'America/New_York';
  // Asks, checks that nothing happened yet, and then says Yes.
  const approve = async (path, body, title) => {
    const before = changes().length;
    const asked = await post(path, { timeZone, ...body });
    assert.match(asked.body.approval?.title ?? JSON.stringify(asked.body), title);
    assert.equal(changes().length, before);
    const done = await post('approvals/approve', { id: asked.body.approval.id });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal((await post('approvals/approve', { id: asked.body.approval.id })).status, 409, 'a Yes works once');
    return done.body;
  };

  const [roof, notes] = await search();
  const trashed = await approve('mail/trash', { ids: [roof.id, notes.id] }, /Delete these 2 emails/);
  assert.equal(trashed.trashed, 2);
  assert.equal((await search()).length, 0);
  const restored = (await post('mail/organize', { items: trashed.items.map(row => ({ id: row.id, op: 'restore' })) })).body.items;
  assert.equal(restored.length, 2);
  const [filed] = (await post('mail/organize', { items: [{ id: restored[0].id, op: 'move', folderName: 'Archive' }] })).body.items;
  const [back] = (await post('mail/organize', { items: [{ id: filed.id, ...filed.undo }] })).body.items;
  assert.equal((await post('mail/message', { id: back.id })).body.inInbox, true);

  const prepared = await post('prepare-email', { recipient: 'dana@sbra.example', replyTo: back.id });
  const mail = await approve('commit', { id: prepared.body.id, subject: 'Re: Roof estimate', body: 'Yes please.', send: true }, /Send/);
  assert.equal(mail.sent, true);
  assert.equal(changes().filter(line => line.startsWith('send|Re: Roof estimate|dana@sbra.example|')).length, 1);

  const calendar = async () => (await post('brief', { period: 'home', timeZone })).body.events;
  const find = async title => (await calendar()).find(event => event.title === title);
  const dentist = await find('Dentist');
  const start = Date.parse(dentist.dateTime) + 7200000;
  const times = { dateTime: new Date(start).toISOString(), endDateTime: new Date(start + 3600000).toISOString() };
  const moved = await post('calendar/save', { ...dentist, ...times, move: true, timeZone });
  assert.equal(moved.body.event?.dateTime, times.dateTime, JSON.stringify(moved.body));
  await approve('calendar/save', { title: 'Party', notes: '', location: '', color: 'sky', ...times, guests: ['pat@x.example'] }, /invite the guests/);
  assert.match(changes().at(-1), /^send\|Party/);
  await approve('calendar/respond', { id: (await find('Board meeting')).id, answer: 'accepted' }, /Answer “Yes”/);
  await approve('calendar/delete', { id: (await find('Walk')).id }, /Delete “Walk/);
  await approve('calendar/delete', { id: (await find('Walk')).series }, /Delete every “Walk”/);
  await approve('calendar/delete', { id: (await find('Dentist')).id }, /Delete “Dentist”/);
  assert.equal(await find('Dentist'), undefined);
});

test('the real helper script reads nothing when the person says No', { skip: noPwsh }, async context => {
  const { dir, origin, post, status, result } = await startBob(context);
  const env = fakeOutlook(context, dir, origin, (await post('pair')).body.code, 'No');
  await untilOnline(status);
  assert.match((await result((await post('mail-accounts/outlook-pc')).body.id)).error, /Nobody pressed Yes/);
  assert.equal(existsSync(env.FAKE_FILTERS), false);
});

test('the real helper script says what really went wrong instead of asking for a permission nobody can see', { skip: noPwsh, concurrency: true }, async context => {
  await Promise.all([['80080005', /Run as administrator/], ['80040154', /Quick Repair/], ['80004004', /press Allow/], ['80070057', /No question is waiting there\. Windows said: Pretend failure \(80070057, line \d+\)/], ['80010001', null]].map(async ([fail, message]) => {
    const { dir, origin, post, status, result } = await startBob(context);
    fakeOutlook(context, dir, origin, (await post('pair')).body.code, 'Yes', fail);
    await untilOnline(status);
    const answer = await result((await post('mail-accounts/outlook-pc')).body.id);
    if (message) assert.match(answer.error, message);
    else assert.deepEqual(answer, { connected: 'gary@sbra.example' }, 'a busy Outlook is asked again');
  }));
});

test('setup hands over to a background helper that reconnects, updates itself, and stops when disconnected', { skip: noPwsh }, async context => {
  const { dir, origin, post, status } = await startBob(context);
  const steps = join(dir, 'steps');
  let printed = '';
  const run = (mode, code = 'none') => {
    printed = '';
    const child = spawn(pwsh, ['-NoProfile', '-File', 'test/fixtures/fake-outlook.ps1', '-Server', origin, '-Code', code, '-Folder', dir, '-Mode', mode],
      { env: { ...process.env, LOCALAPPDATA: dir, COMPUTERNAME: 'GARY-PC', FAKE_STEPS: steps }, stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout.on('data', chunk => { printed += chunk; });
    context.after(() => child.kill());
    return new Promise(resolve => child.on('exit', resolve));
  };
  const seen = () => existsSync(steps) ? readFileSync(steps, 'utf8').trim().split(/\r?\n/) : [];

  assert.equal(await run('Install', (await post('pair')).body.code), 0);
  assert.deepEqual(seen(), ['install', 'Start-BackgroundCopy']);
  // An older copy on disk: the background helper replaces it and starts again.
  const script = join(dir, 'Bob', 'BobCompanion.ps1');
  writeFileSync(script, 'old');
  assert.equal(await run('Background'), 0);
  assert.match(readFileSync(script, 'utf8'), /\$helperVersion = \d+/);
  assert.deepEqual(seen().slice(2), ['Start-BackgroundCopy']);

  const helper = run('Background');
  for (let tries = 0; tries < 150 && !printed.includes('All set!'); tries++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(seen().at(-1), 'Start-TrayIcon');
  assert.equal((await status()).device.online, true);
  await post('unpair');
  assert.equal(await helper, 0);
  assert.equal(seen().at(-1), 'Remove-Startup', 'it no longer starts by itself');
  assert.equal(await run('Background'), 0);
  assert.equal(seen().at(-1), 'Show-Notice', 'it says why instead of waiting for a code nobody can see');
});

// Talks to the real helper script without the rest of Bob, so each Outlook action can be tried on its own.
async function startHelper(context) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-helper-'));
  const jobs = [];
  const token = 'a'.repeat(32) + '.' + 'b'.repeat(64);
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body || '{}');
    let answer = {};
    if (req.url === '/device/pair') answer = { token };
    if (req.url === '/device/poll') answer = { job: jobs[0] ? { id: jobs[0].id, action: jobs[0].action, mail: jobs[0].mail } : null };
    if (req.url === '/device/result') jobs.shift().done(input);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(answer));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const env = fakeOutlook(context, dir, 'http://127.0.0.1:' + server.address().port, 'code', 'Yes');
  let count = 0;
  const ask = async (action, mail, id = 'job-' + ++count) => {
    const answer = helperAnswer(action, await new Promise(done => jobs.push({ id, action, mail, done })));
    if (answer.error) throw new Error(answer.error);
    return answer;
  };
  const changes = () => existsSync(env.FAKE_CHANGES) ? readFileSync(env.FAKE_CHANGES, 'utf8').trim().split(/\r?\n/) : [];
  return { dir, env, ask, changes, box: outlookPcBox({ id: '0123456789abcdef', email: 'gary@sbra.example', secret: { write: true } }, ask) };
}
const bare = id => id.slice('x_0123456789abcdef_'.length);

test('the real helper script changes email only after the wider Yes', { skip: noPwsh }, async context => {
  const { dir, ask, box, changes } = await startHelper(context);
  await assert.rejects(box.trash('A'.repeat(40) + '-0123456789ab'), /needs your OK/);
  await ask('mail-connect', { person: 'Gary' });
  const saved = readdirSync(join(dir, 'Bob')).find(name => name.startsWith('outlook-'));
  const consent = readFileSync(join(dir, 'Bob', saved), 'utf8');
  const [first] = await box.search({ terms: ['estimate'] });

  // A Yes from before, which only covered reading.
  writeFileSync(join(dir, 'Bob', saved), consent.replace('access=full', ''));
  assert.equal((await box.search({ terms: ['estimate'] })).length, 1, 'reading still works');
  await assert.rejects(box.trash(bare(first.id)), /only allowed to read/);
  await assert.rejects(box.calendar.events({ start: Date.now(), end: Date.now() + 1e9 }), /only allowed to read/);
  assert.deepEqual(changes(), []);
  writeFileSync(join(dir, 'Bob', saved), consent);

  const starred = await box.modify(bare(first.id), ['STARRED'], ['UNREAD']);
  assert.deepEqual([starred.starred, starred.unread, starred.inInbox], [true, false, true]);
  const archived = await box.modify(bare(first.id), [], ['INBOX']);
  assert.equal(archived.inInbox, false);
  const trashed = await box.trash(bare(archived.id));
  assert.notEqual(trashed.id, archived.id);
  assert.equal((await box.search({ terms: ['estimate'] })).length, 0);
  const folders = await box.folders();
  assert.deepEqual(folders.map(folder => folder.name), ['Inbox', 'Archive', 'Sent', 'Inbox / Projects']);
  const back = await box.restore(bare(trashed.id));
  assert.equal(back.inInbox, false, 'it goes back where it was, which was Archive');
  const inbox = await box.move(bare(back.id), folders[0].id);
  assert.deepEqual([inbox.inInbox, inbox.back], [true, folders[1].id]);
  const [peeked, ...more] = await box.peek([bare(inbox.id), '0'.repeat(40) + bare(inbox.id).slice(40)]);
  assert.deepEqual([peeked.id, peeked.title, more.length], [inbox.id, 'Roof estimate', 0], 'an email that is gone is left out');
  const spam = await box.move(bare(inbox.id), 'spam');
  assert.deepEqual([spam.inInbox, spam.back], [false, folders[0].id]);
  Object.assign(inbox, await box.move(bare(spam.id), 'inbox'));

  const before = changes().length;
  await box.send({ recipient: 'dana@sbra.example', cc: ['lee@x.example'], subject: 'Re: Roof estimate', body: 'Yes.\nThanks!', replyTo: bare(inbox.id) });
  assert.match(changes()[before], /^send\|Re: Roof estimate\|dana@sbra\.example\|lee@x\.example\|Yes\.\/Thanks!\|/);
  await assert.rejects(box.send({ recipient: 'dana@sbra.example; boss@x.example', subject: 'Hi', body: 'Hi' }), /Nothing was sent/);
  const draft = await box.draft({ recipient: 'lee@x.example', subject: 'Lunch', body: 'Noon?' });
  assert.match(changes().at(-1), /^save\|Lunch\|lee@x\.example\|/);
  await box.send({ recipient: 'lee@x.example', subject: 'Lunch', body: 'One?' }, draft);
  assert.match(changes().at(-1), /^send\|Lunch\|lee@x\.example\|\|One\?\|/, 'what was approved is what goes out');

  // The same job handed over again, as after the helper restarted halfway through, is never done twice.
  const total = changes().length;
  const message = { recipient: 'lee@x.example', cc: [], bcc: [], subject: 'Once', body: 'Once' };
  await ask('mail-send', message, 'same-job');
  await ask('mail-folders', {});
  await assert.rejects(ask('mail-send', message, 'same-job'), /isn’t sure/);
  assert.equal(changes().length, total + 1);
});

test('the real helper script reads and changes the calendar', { skip: noPwsh }, async context => {
  const { ask, box, changes } = await startHelper(context);
  await ask('mail-connect', { person: 'Gary' });
  const range = { start: Date.now(), end: Date.now() + 7 * 86400000 };
  const events = await box.calendar.events(range);
  const byTitle = title => events.find(event => event.title === title);
  assert.deepEqual(events.map(event => event.title).sort(), ['Board meeting', 'Dentist', 'Holiday', 'Walk']);
  const dentist = byTitle('Dentist');
  assert.deepEqual([dentist.location, dentist.notes, dentist.editable, dentist.calendar, dentist.guests], ['Main St', 'Bring card', true, 'gary@sbra.example', []]);
  assert.equal(Date.parse(dentist.endDateTime) - Date.parse(dentist.dateTime), 3600000);
  assert.match(byTitle('Holiday').date, /^\d{4}-\d\d-\d\d$/);
  const board = byTitle('Board meeting');
  assert.deepEqual([board.invited, board.organizer, board.editable, board.removable, board.guests.map(guest => guest.email)], [true, 'Pat', false, true, ['pat@x.example']]);
  await assert.rejects(box.calendar.save({ ...board, id: bare(board.id), title: 'Mine now' }), /Somebody else organizes/);
  await box.calendar.respond(bare(board.id), 'accepted');
  assert.match(changes().at(-1), /^send\|answer 3 Board meeting/);

  const later = new Date(Date.parse(dentist.dateTime) + 7200000).toISOString();
  const moved = await box.calendar.save({ ...dentist, id: bare(dentist.id), dateTime: later, endDateTime: new Date(Date.parse(later) + 3600000).toISOString() }, { move: true });
  assert.equal(moved.dateTime, later);
  assert.equal((await box.calendar.get(bare(dentist.id))).version, moved.version);
  await assert.rejects(box.calendar.remove(bare(dentist.id), dentist.version), /changed in Outlook/);

  const day = await box.calendar.save({ title: 'Trip', notes: '', location: '', date: '2027-03-01', endDate: '2027-03-03' });
  assert.deepEqual([day.title, day.date, day.endDate], ['Trip', '2027-03-01', '2027-03-03']);
  assert.ok(!changes().some(line => line.startsWith('send|Trip')), 'nobody is emailed about an event without guests');
  const plan = { title: 'Party', notes: '', location: '', dateTime: later, endDateTime: moved.endDateTime, guests: [{ email: 'pat@x.example' }] };
  const quiet = changes().length;
  await assert.rejects(box.calendar.save(plan), /guests in Outlook who would be emailed/);
  assert.equal(changes().length, quiet, 'nobody is emailed without the person’s Yes');
  const party = await box.calendar.save({ ...plan, notify: true });
  assert.match(changes().at(-1), /^send\|Party/);
  assert.equal(party.guests[0].email, 'pat@x.example');
  await box.calendar.remove(bare(dentist.id), moved.version);
  assert.match(changes().at(-1), /^delete\|Dentist/);

  // One day of a repeating event, or all of them.
  const walk = byTitle('Walk');
  assert.deepEqual([walk.repeats, walk.free, bare(walk.id).startsWith(bare(walk.series) + '-')], [true, true, true]);
  const every = await box.calendar.get(bare(walk.series));
  assert.deepEqual([every.id, every.series, every.repeats, every.editable, every.removable], [walk.series, undefined, true, false, true]);
  await box.calendar.remove(bare(walk.id), walk.version);
  assert.match(changes().at(-1), /^delete\|Walk \(one day\)/);
  await box.calendar.remove(bare(every.id), every.version);
  assert.match(changes().at(-1), /^delete\|Walk\|/);
});
