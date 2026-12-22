import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

async function startBob(context) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-outlook-pc-'));
  // fetch refuses some ports, such as 6665; there are none in this range.
  const port = 7000 + Math.floor(Math.random() * 1500);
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

test('Outlook on the computer: agreed to there, searchable and readable in Bob, never writable', async context => {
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
  let running = true;
  context.after(() => { running = false; });
  const helper = (async () => {
    while (running) {
      const { job } = await device('poll', { version: 6 }, token).catch(() => ({}));
      if (job) { jobs.push(job); await device('result', { id: job.id, ...answers[job.action]() }, token); }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  })();
  await new Promise(resolve => setTimeout(resolve, 200));

  answers['mail-connect'] = () => ({ error: true, reason: 'mail-declined' });
  assert.match((await result((await post('mail-accounts/outlook-pc')).body.id)).error, /Nobody pressed Yes/);
  assert.deepEqual((await status()).otherMail, [], 'saying No connects nothing');
  answers['mail-connect'] = () => ({ addresses: ['Gary@sbra.example'] });
  const asked = await post('mail-accounts/outlook-pc');
  assert.equal(asked.body.computer, 'GARY-PC');
  assert.deepEqual(await result(asked.body.id), { connected: 'gary@sbra.example' });
  assert.deepEqual((await status()).otherMail.map(({ provider, email }) => ({ provider, email })), [{ provider: 'outlook-pc', email: 'gary@sbra.example' }]);
  const other = await newPerson();
  assert.deepEqual((await status(other)).otherMail, [], 'nobody else sees it');

  const found = (await post('find/online', { plan: { terms: ['roof'], person: 'Dana' } })).body.sources.mail;
  assert.deepEqual(found.items.map(item => [item.title, item.mailbox]), [['Roof estimate', 'gary@sbra.example']]);
  assert.deepEqual([jobs.at(-1).mail.mode, jobs.at(-1).mail.terms, jobs.at(-1).mail.person], ['search', ['roof'], 'Dana']);
  await post('connected-search', { inbox: true });
  assert.equal(jobs.at(-1).mail.mode, 'new');

  const id = found.items[0].id;
  const opened = await post('mail/message', { id });
  assert.equal(opened.body.readOnly, true);
  assert.equal(opened.body.address, 'dana@sbra.example');
  assert.equal(opened.body.body.length, 19000, 'long emails fit');
  assert.equal((await post('mail/message', { id }, other)).status, 404);
  assert.equal((await post('mail/open', { id })).body.opened, true);

  const before = jobs.length;
  const change = await post('mail/modify', { id, add: ['STARRED'] });
  assert.equal(change.status, 409);
  assert.match(change.body.error, /only read Outlook/);
  const write = await post('prepare-email', { recipient: 'dana@sbra.example', mailbox: opened.body.account });
  assert.equal(write.status, 409);
  assert.match(write.body.error, /only read Outlook/);
  assert.equal(jobs.length, before, 'the computer is never asked to change or send anything');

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

test('the helper only uses Outlook calls that read', () => {
  const script = readFileSync(new URL('../companion/BobCompanion.ps1', import.meta.url), 'utf8');
  const outlook = script.slice(script.indexOf('# ---------- Outlook'), script.indexOf('# Remember the connection'));
  assert.ok(outlook.includes('function Show-OutlookMail'));
  assert.doesNotMatch(outlook, /\.(?:Send|Save|SaveAs|Delete|Move|Copy|Reply|ReplyAll|Forward|CreateItem|SetProperty)\s*\(/);
  assert.doesNotMatch(outlook, /\.(?:UnRead|FlagStatus)\s*=[^=]/);
  // Windows PowerShell reads a downloaded script without a byte-order mark as ANSI.
  assert.match(script, /^[\x00-\x7F]*$/, 'plain ASCII');
});

const pwsh = process.env.BOB_TEST_PWSH || 'pwsh';
const noPwsh = spawnSync(pwsh, ['-NoProfile', '-Command', '1']).status !== 0 && 'PowerShell is not installed';
const fakeOutlook = (context, dir, origin, code, answer, fail = '') => {
  const env = { ...process.env, LOCALAPPDATA: dir, COMPUTERNAME: 'GARY-PC', FAKE_FILTERS: join(dir, 'filters'), FAKE_OPENED: join(dir, 'opened'), FAKE_QUESTION: join(dir, 'question') };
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
  assert.match(readFileSync(env.FAKE_QUESTION, 'utf8'), /gary@sbra\.example[\s\S]*cannot send, change, or delete/);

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
