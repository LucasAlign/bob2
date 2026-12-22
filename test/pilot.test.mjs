import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { authorizationUrl, exchangeCode, availability, calendarWindow, draftMessage, findSlots, saveDraft, writeCalendarEvent } from '../google.mjs';
import { intentFor } from '../public/everyday.js';
import { dayKeys, moveEvent, parseShortcut } from '../public/home.js';
import { interpretWithModel } from '../model.mjs';

// These tests cover the OpenAI path, so a Claude key in the environment must not take over.
delete process.env.ANTHROPIC_API_KEY;

test('creates a 30-day calendar and accepts only web quick links', () => {
  const days = dayKeys('2026-12-29');
  assert.equal(days.length, 30);
  assert.deepEqual(days.slice(0, 4), ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
  assert.equal(days.at(-1), '2027-01-27');
  assert.deepEqual(parseShortcut(' Work notes ', 'notes.example.com'), { name: 'Work notes', url: 'https://notes.example.com/' });
  assert.throws(() => parseShortcut('Bad link', 'javascript:alert(1)'));
});

test('moves all-day events without changing their duration', () => {
  assert.deepEqual(moveEvent({ date: '2026-12-30', endDate: '2027-01-02' }, '2027-01-05'), {
    date: '2027-01-05', endDate: '2027-01-08',
  });
});

test('the prompt can open tools and prepare calendar changes', () => {
  const now = new Date(2026, 11, 2, 12);
  assert.deepEqual(intentFor('Open my calendar', now), { kind: 'view', view: 'calendar' });
  assert.deepEqual(intentFor('Open File Manager', now), { kind: 'folder' });
  assert.deepEqual(intentFor('Open Work notes shortcut', now), { kind: 'shortcut', name: 'Work notes' });
  assert.deepEqual(intentFor('Add an event called Project review tomorrow at 2 p.m.', now), {
    kind: 'event', title: 'Project review', day: '2026-12-03', minute: 840,
  });
  assert.deepEqual(intentFor('Move Project review to Friday at 3 p.m.', now), {
    kind: 'event-edit', title: 'Project review', day: '2026-12-04', minute: 900,
  });
});

test('recognizes browser practice and explicit requests to learn phrasing', () => {
  assert.deepEqual(intentFor('Find the registration form, name is Jamie Sample, email jamie@example.com, afternoon'), {
    kind: 'browser', name: 'Jamie Sample', recipient: 'jamie@example.com', session: 'afternoon',
  });
  assert.deepEqual(intentFor('When I say “sign me up”, I mean “Try browser registration”'), {
    kind: 'teach', phrase: 'sign me up', meaning: 'Try browser registration',
  });
});

test('moves an existing Google event with a version check and preserves its other fields', async context => {
  const date = '2026-12-06';
  const endDate = '2026-12-07';
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url.pathname, /\/primary\/events\/calendar-id$/);
    assert.equal(url.searchParams.get('sendUpdates'), 'none');
    assert.equal(options.method, 'PATCH');
    assert.equal(options.headers['If-Match'], '"event-version"');
    assert.deepEqual(JSON.parse(options.body), { start: { date }, end: { date: endDate } });
    return Response.json({ id: 'calendar-id', etag: '"new-version"', summary: 'Planning', start: { date }, end: { date: endDate } });
  });
  const result = await writeCalendarEvent('test', { id: 'calendar-id', version: '"event-version"', date, endDate }, 'UTC', true);
  assert.equal(result.version, '"new-version"');
});

test('Calendar-only OAuth uses the same callback and succeeds without Gmail permissions', async context => {
  const origin = 'http://localhost:3210';
  const url = new URL(authorizationUrl(origin, 'state', 'challenge', 'calendar'));
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const scope = url.searchParams.get('scope');
  assert.match(scope, /auth\/calendar\.events( |$)/);
  assert.doesNotMatch(scope, /gmail/);
  context.mock.method(globalThis, 'fetch', async () => Response.json({ access_token: 'test-token', expires_in: 3600, scope }));
  assert.equal((await exchangeCode(origin, 'code', 'verifier', 'calendar')).value, 'test-token');
  await assert.rejects(exchangeCode(origin, 'code', 'verifier', 'combined'), /requested Google permissions/);
});

test('interprets ordinary requests without requiring command syntax', () => {
  assert.deepEqual(intentFor('Can you open the spreadsheet I worked on yesterday?'), { kind: 'find' });
  assert.deepEqual(intentFor('What do I need to get ready for tomorrow?'), { kind: 'brief', period: 'tomorrow' });
  assert.deepEqual(intentFor('Draft an email to Alex at example dot com about Friday saying I can make it.'), {
    kind: 'email', recipient: 'alex@example.com', subject: 'Friday', body: 'I can make it.',
  });
  assert.equal(intentFor('Find the latest proposal and follow up with alex@example.com').kind, 'proposal');
});

test('GPT-5.4 mini returns draft text and cannot choose a recipient or perform an action', async context => {
  const oldKey = process.env.OPENAI_API_KEY;
  context.after(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  });
  process.env.OPENAI_API_KEY = 'test-only';
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const request = JSON.parse(options.body);
    assert.equal(request.model, 'gpt-5.4-mini');
    assert.equal(request.store, false);
    assert.equal(request.text.format.strict, true);
    assert.equal(request.tools, undefined);
    assert.equal(request.input, 'Tell Maya Friday still works for me');
    if (++calls === 2) return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal' }] }] });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
      kind: 'email', subject: 'Friday still works', body: 'Hi Maya,\n\nFriday still works for me.', recipient: 'guessed@example.com',
    }) }] }] });
  });
  const input = 'Tell Maya Friday still works for me';
  assert.deepEqual(await interpretWithModel(input), {
    kind: 'email', subject: 'Friday still works', body: 'Hi Maya,\n\nFriday still works for me.',
  });
  assert.equal(await interpretWithModel(input), null);
  delete process.env.OPENAI_API_KEY;
  assert.equal(await interpretWithModel(input), null);
  assert.equal(calls, 2);
});

test('uses local calendar day boundaries across a daylight saving change', () => {
  const range = calendarWindow('tomorrow', 'America/New_York', Date.parse('2026-10-31T15:00:00Z'));
  assert.equal(new Date(range.start).toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(new Date(range.end).toISOString(), '2026-11-02T05:00:00.000Z');
});

test('finds working-hour slots without overlapping busy periods', () => {
  assert.deepEqual(findSlots({
    now: Date.parse('2026-11-30T13:00:00Z'), end: Date.parse('2026-11-30T18:00:00Z'),
    timeZone: 'America/New_York', busy: [{ start: '2026-11-30T14:15:00Z', end: '2026-11-30T15:00:00Z' }],
  }), ['2026-11-30T15:00:00.000Z', '2026-11-30T15:30:00.000Z']);
});

test('labels unavailable client calendar and resolves a canonical primary ID', async context => {
  const requests = [];
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /\/freeBusy$/);
    requests.push(JSON.parse(options.body).items);
    return Response.json({ calendars: requests.length === 1
      ? { 'client@example.com': { errors: [{ reason: 'notFound' }] }, 'owner@example.com': { busy: [] } }
      : { 'owner@example.com': { busy: [] } } });
  });
  const result = await availability({ recipient: 'client@example.com', token: 'test', timeZone: 'UTC' });
  assert.equal(result.kind, 'own');
  assert.equal(result.slots.length, 2);
  assert.equal(requests.length, 2);
});

test('encodes Gmail drafts as UTF-8 MIME', () => {
  const raw = Buffer.from(draftMessage({
    recipient: 'alex@example.com', subject: 'Meeting résumé', body: 'Hello\nThanks',
  }), 'base64url').toString();
  assert.match(raw, /^To: alex@example.com\r\nSubject: =\?UTF-8\?B\?/);
  assert.equal(Buffer.from(raw.split('\r\n\r\n')[1], 'base64').toString(), 'Hello\r\nThanks');
});

test('creates a draft through Gmail and returns its ID', async context => {
  const message = { recipient: 'alex@example.com', subject: 'Follow-up', body: 'Hello' };
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/drafts');
    assert.equal(options.headers.Authorization, 'Bearer test');
    assert.deepEqual(JSON.parse(options.body), { message: { raw: draftMessage(message) } });
    return Response.json({ id: 'saved-draft' });
  });
  assert.equal(await saveDraft('test', message), 'saved-draft');
});

async function until(check) {
  for (let attempt = 0; attempt < 70; attempt++) {
    const value = await check();
    if (value) return value;
    await sleep(200);
  }
  throw new Error('Timed out waiting for Bob.');
}

async function stop(process) {
  if (!process || process.exitCode !== null || process.signalCode !== null) return;
  const exited = once(process, 'exit');
  process.kill();
  await exited;
}

test('Windows companion finds the latest proposal and Bob persists a reviewed demo draft', {
  skip: process.platform !== 'win32', timeout: 50000,
}, async context => {
  const dir = await mkdtemp(join(tmpdir(), 'bob-pilot-'));
  const folder = join(dir, 'proposals');
  await mkdir(join(folder, 'nested'), { recursive: true });
  const old = join(folder, 'Old Proposal.txt');
  await writeFile(old, 'old');
  await utimes(old, new Date('2020-01-01'), new Date('2020-01-01'));
  await writeFile(join(folder, 'nested', 'Newest Proposal.txt'), 'Newest');
  await writeFile(join(folder, 'other.txt'), 'Other');

  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const env = { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' };
  let server = spawn(process.execPath, ['server.mjs'], { env });
  let companion;
  let diagnostics = '';
  server.stderr.on('data', chunk => { diagnostics += chunk; });
  context.after(async () => {
    await stop(companion);
    await stop(server);
    await rm(dir, { recursive: true, force: true });
    if (diagnostics && !companion) context.diagnostic(diagnostics);
  });

  let cookie;
  async function api(path, data) {
    const response = await fetch(origin + '/api/' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { cookie } : {}), origin, 'content-type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    cookie ??= response.headers.get('set-cookie')?.split(';')[0];
    return result;
  }

  await until(async () => { try { return await api('status'); } catch { return false; } });
  const page = await fetch(origin + '/', { headers: { cookie } });
  assert.match(await page.text(), /What can I help with/);
  assert.equal((await api('status')).modelConfigured, false);
  assert.deepEqual(await api('interpret', { request: 'Draft a message to Alex' }), { intent: null });
  const registration = { name: 'Jamie Example', email: 'jamie@example.com', session: 'afternoon' };
  const { id: browserRun } = await api('browser/start', registration);
  const run = await until(async () => {
    const value = await api('browser/status?id=' + browserRun);
    return value.state !== 'running' && value;
  });
  assert.equal(run.state, 'ready', run.message);
  assert.deepEqual(run.values, registration);
  const previewPath = '/api/browser/preview?id=' + browserRun;
  const previewImage = await fetch(origin + previewPath, { headers: { cookie } });
  assert.equal(previewImage.headers.get('content-type'), 'image/jpeg');
  assert.ok((await previewImage.arrayBuffer()).byteLength > 1000);
  const visitor = await fetch(origin + '/api/status');
  const visitorCookie = visitor.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(origin + previewPath, { headers: { cookie: visitorCookie } })).status, 404);
  const { code } = await api('pair', {});
  const openLog = join(dir, 'opened.txt');
  const launcher = join(dir, 'test-companion.ps1');
  await writeFile(launcher, `
param([string]$Server, [string]$Folder, [string]$OpenLog)
function Invoke-Item { param([string]$LiteralPath) Set-Content -LiteralPath $OpenLog -Value $LiteralPath }
& .\u005ccompanion\u005cBobCompanion.ps1 -Server $Server -Folder $Folder
`);
  companion = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', launcher,
    '-Server', origin, '-Folder', folder, '-OpenLog', openLog]);
  companion.stdout.on('data', chunk => { diagnostics += chunk; });
  companion.stderr.on('data', chunk => { diagnostics += chunk; });
  companion.stdin.end(code + '\r\n');
  try { await until(async () => (await api('status')).device?.online); }
  catch (error) { throw new Error('Windows companion did not pair. ' + diagnostics.replaceAll(code, '[pairing code]'), { cause: error }); }

  const { id } = await api('start', { recipient: 'alex@example.com', keyword: 'proposal', timeZone: 'America/New_York', demo: true });
  const found = await until(async () => (await api('search?id=' + id)).result);
  assert.equal(found.file?.name, 'Newest Proposal.txt');
  const preview = await api('preview', { id });
  assert.equal(preview.calendar, 'demo');
  assert.equal(preview.times.length, 2);
  const edited = { id, subject: 'Reviewed subject', body: 'Reviewed body' };
  const task = await api('commit', edited);
  assert.equal((await api('commit', edited)).draftId, task.draftId);

  const search = await api('files', { keyword: 'proposal' });
  const matches = await until(async () => (await api('search?id=' + search.id)).result);
  assert.deepEqual(matches.files.map(file => [file.name, file.folder]), [
    ['Newest Proposal.txt', 'nested'], ['Old Proposal.txt', ''],
  ]);
  const rejectedOpen = await fetch(origin + '/api/open-file', {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ id: search.id, fileId: 'unknown' }),
  });
  assert.equal(rejectedOpen.status, 409);
  const opening = await api('open-file', { id: search.id, fileId: matches.files[0].id });
  assert.deepEqual(await until(async () => (await api('search?id=' + opening.id)).result), { opened: true });
  assert.equal((await readFile(openLog, 'utf8')).trim(), join(folder, 'nested', 'Newest Proposal.txt'));
  const folderOpening = await api('open-folder', { path: join(dir, 'ignored') });
  assert.deepEqual(await until(async () => (await api('search?id=' + folderOpening.id)).result), { opened: true });
  assert.equal((await readFile(openLog, 'utf8')).trim(), folder);
  const brief = await api('brief', { period: 'tomorrow', timeZone: 'America/New_York', demo: true });
  assert.deepEqual(brief.events, []);
  assert.equal(brief.tasks[0].title, task.title);
  const home = await api('brief', { period: 'home', timeZone: 'America/New_York', demo: true });
  assert.deepEqual(home.events, []);
  const day = '2026-12-02';
  const tomorrow = dayKeys(day)[1];
  const demoRequest = { demo: true, timeZone: 'America/New_York' };
  const liveWithoutConsent = await fetch(origin + '/api/calendar/save', {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ ...demoRequest, demo: false, title: 'Live check', date: day, endDate: tomorrow }),
  });
  assert.equal(liveWithoutConsent.status, 401);
  const { event: added } = await api('calendar/save', { ...demoRequest, title: 'Plan the project', date: day, endDate: tomorrow });
  const moved = moveEvent(added, tomorrow);
  const { event: changed } = await api('calendar/save', { ...demoRequest, ...moved, title: 'Plan the project with Maya' });
  assert.equal(changed.date, tomorrow);
  const email = await api('prepare-email', { recipient: 'alex@example.com', demo: true });
  await api('commit', { id: email.id, subject: 'General email', body: 'Thanks for your time.' });

  await stop(companion);
  await stop(server);
  server = spawn(process.execPath, ['server.mjs'], { env });
  const { tasks } = await until(async () => { try { return await api('status'); } catch { return false; } });
  const { events } = await api('brief', { ...demoRequest, period: 'home', anchor: day, length: 7 });
  assert.equal(events.find(event => event.id === changed.id).title, 'Plan the project with Maya');
  assert.equal(events.length, 1);
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.find(item => item.id === task.id).preview, { subject: edited.subject, body: edited.body });
  const independent = await fetch(origin + '/api/status').then(response => response.json());
  assert.deepEqual(independent.tasks, []);
});
