import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gmailQuery, parseFind, rankResults, widen } from '../public/find-query.js';
import { findRequest, intentFor } from '../public/everyday.js';
import { draftMessage, modifyMessage, readMessage, sendDraft } from '../google.mjs';

const now = new Date(2026, 11, 9, 10);
const day = iso => iso?.slice(0, 10);

test('understands everyday descriptions of lost things', () => {
  const article = parseFind('I wrote an article last week but now I can’t find it', now);
  assert.deepEqual([article.terms, article.kinds, article.source], [[], ['document'], 'any']);
  assert.ok(Date.parse(article.since) <= now - 7 * 86400000 && Date.parse(article.until) < now.getTime());

  const mark = parseFind('find this email from Mark a month ago', now);
  assert.equal(mark.source, 'email');
  assert.equal(mark.person, 'Mark');
  assert.ok(day(mark.since) < '2026-11-01' && day(mark.until) > '2026-11-15');
  assert.match(gmailQuery(mark), /^from:Mark after:\d{4}\/\d+\/\d+ before:/);

  const roof = parseFind('find the email from Mary Smith about the roof', now);
  assert.deepEqual(roof.terms, ['roof']);
  assert.equal(gmailQuery(roof), 'roof from:(Mary Smith)');

  assert.deepEqual(parseFind('can’t find my resume', now).terms, ['resume']);
  const christmas = parseFind('photos from Christmas', now);
  assert.equal(christmas.person, '');
  assert.equal(day(christmas.since), '2025-12-15');
  const sent = parseFind('the proposal I sent Alex two weeks ago', now);
  assert.deepEqual([sent.person, sent.sentByMe, sent.terms], ['Alex', true, ['proposal']]);
  assert.match(gmailQuery(sent), /proposal to:Alex/);
  assert.equal(widen(parseFind('where is my resume', now)), null);
  assert.ok(Date.parse(widen(article, now).since) < Date.parse(article.since));
});

test('routes find requests before email drafting and calendar questions', () => {
  for (const ask of ['Find this email from Mark a month ago', 'Where is my resume?', 'I can’t find the letter to the bank',
    'Can you find the photos from Christmas', 'I lost the budget spreadsheet']) assert.ok(findRequest(ask), ask);
  assert.equal(intentFor('Find this email from Mark a month ago').kind, 'find');
  assert.equal(intentFor('What’s on my calendar tomorrow?').kind, 'brief');
  assert.equal(intentFor('Draft an email to alex@example.com about Friday saying I can make it').kind, 'email');
  assert.equal(intentFor('Find the latest proposal and follow up with alex@example.com').kind, 'proposal');
});

test('ranks across sources and leaves out things outside the window or from someone else', () => {
  const plan = parseFind('the email from Mark about the roof', now);
  const items = [
    { source: 'email', title: 'Roof estimate', detail: 'Mark Ellis <mark@example.com>', date: now - 3 * 86400000 },
    { source: 'email', title: 'Roof sale!', detail: 'Store <deals@example.com>', date: now - 86400000 },
    { source: 'email', title: 'Gutters', detail: 'Mark Ellis <mark@example.com>', snippet: 'the roof gutters', date: now - 86400000 },
    { source: 'file', title: 'Roof.pdf', date: now - 86400000 },
  ];
  assert.deepEqual(rankResults(items, plan).map(item => item.title), ['Roof estimate', 'Gutters']);
  const docs = rankResults([
    { source: 'file', title: 'Birds.docx', date: now - 6 * 86400000 },
    { source: 'file', title: 'Budget.xlsx', date: now - 6 * 86400000 },
    { source: 'file', title: 'Old.docx', date: now - 90 * 86400000 },
  ], parseFind('the article I wrote last week', now));
  assert.deepEqual(docs.map(item => item.title), ['Birds.docx']);
});

test('reads, organizes, threads, and sends Gmail messages only through the expected calls', async context => {
  const calls = [];
  context.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(input);
    calls.push([options.method ?? 'GET', url.pathname, options.body ? JSON.parse(options.body) : null]);
    if (url.pathname.endsWith('/modify')) return Response.json({ labelIds: ['STARRED', 'INBOX'] });
    if (url.pathname.endsWith('/drafts/send')) return Response.json({ id: 'sent1' });
    return Response.json({ id: 'm1', threadId: 't1', internalDate: '1000', labelIds: ['UNREAD', 'INBOX'], payload: {
      mimeType: 'multipart/alternative', headers: [{ name: 'Subject', value: 'Roof' }, { name: 'From', value: 'Mark <mark@example.com>' },
        { name: 'Message-ID', value: '<abc@mail>' }],
      parts: [{ mimeType: 'text/html', body: { data: Buffer.from('<p>Hi&nbsp;there</p>').toString('base64url') } }] } });
  });
  const message = await readMessage('token', 'm1');
  assert.deepEqual([message.subject, message.body, message.unread, message.messageId], ['Roof', 'Hi there', true, '<abc@mail>']);
  assert.deepEqual(await modifyMessage('token', 'm1', ['STARRED', 'TRASH'], []), { unread: false, starred: true, inInbox: true });
  assert.deepEqual(calls[1][2], { addLabelIds: ['STARRED'], removeLabelIds: [] });
  await assert.rejects(modifyMessage('token', 'm1', ['TRASH'], ['SPAM']), /Nothing to change/);
  assert.equal(await sendDraft('token', 'd1'), 'sent1');
  const raw = Buffer.from(draftMessage({ recipient: 'mark@example.com', subject: 'Re: Roof', body: 'Thanks', inReplyTo: '<abc@mail>' }), 'base64url').toString();
  assert.match(raw, /In-Reply-To: <abc@mail>\r\nReferences: <abc@mail>/);
});

test('demo mode finds files and email, opens a message, and stars it with undo', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-find-'));
  const port = 11300 + Math.floor(Math.random() * 300);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const cookie = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const post = async (path, body) => (await fetch(origin + '/api/' + path, { method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();

  const files = await post('find/files', { plan: parseFind('the article I wrote last week'), demo: true });
  assert.equal(files.files[0].name, 'Winter birds at the feeder.docx');
  assert.deepEqual(await post('find/files', { plan: parseFind('my resume'), demo: false }), { connected: false });

  const { sources } = await post('find/online', { plan: parseFind('find this email from Mark a month ago'), demo: true });
  assert.deepEqual(sources.mail.items.map(item => item.title), ['Roof estimate for the back porch']);
  const message = await post('mail/message', { id: sources.mail.items[0].id, demo: true });
  assert.equal(message.address, 'mark@example.com');
  assert.equal((await post('mail/modify', { id: message.id, add: ['STARRED', 'TRASH'], demo: true })).starred, true);
  assert.equal((await post('mail/modify', { id: message.id, remove: ['STARRED'], demo: true })).starred, false);

  const { id } = await post('prepare-email', { recipient: message.address, demo: true, threadId: 'bad id!', inReplyTo: '<ok@mail>' });
  const { approval } = await post('commit', { id, subject: 'Re: Roof estimate', body: 'Sounds good.', send: true });
  const sent = await post('approvals/approve', { id: approval.id });
  assert.deepEqual([sent.sent, sent.title], [true, 'Sent email to mark@example.com']);
});
