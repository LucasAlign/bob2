// Files on Outlook emails: small ones in one request, big ones in pieces, and never half of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/microsoft-mock.mjs';
import { mailbox, parseLinkedId } from '../mail-accounts.mjs';

const outlook = mailbox({ id: '0123456789abcdef', provider: 'microsoft', email: 'ann@outlook.example', secret: { access: 'ms-access', refresh: 'r', expires: Date.now() + 3600000 } }, () => {});
const message = { recipient: 'joe@roofs.example', subject: 'Roof', body: 'Here you go.' };
const mock = globalThis.microsoftMock;

test('an Outlook email carries small and big files', async () => {
  const big = Buffer.alloc(8 * 1024 * 1024, 7);
  await outlook.send({ ...message, files: [{ name: 'notes.txt', type: 'text/plain', content: Buffer.from('hello') }, { name: 'plans.pdf', type: 'application/pdf', content: big }] });
  assert.deepEqual(mock.sent[0].attachments, [{ name: 'notes.txt', content: 'hello' }, { name: 'plans.pdf', size: big.length }]);
});

test('a reply keeps its place in the conversation and its files', async () => {
  await outlook.send({ ...message, replyTo: Buffer.from('AAMk/one+=').toString('base64url'), files: [{ name: 'a.txt', type: 'text/plain', content: Buffer.from('a') }] });
  assert.equal(mock.sent[1].replyTo, 'AAMk/one+=');
  assert.equal(mock.sent[1].attachments.length, 1);
});

test('when Outlook refuses a file, nothing is sent and no half-made draft stays', async () => {
  const before = [mock.sent.length, mock.drafts.length];
  const files = [{ name: 'a.txt', type: 'text/plain', content: Buffer.from('a') }, { name: 'refused.bin', type: 'application/octet-stream', content: Buffer.alloc(4 * 1024 * 1024) }];
  await assert.rejects(outlook.send({ ...message, files }), { status: 502 });
  assert.deepEqual([mock.sent.length, mock.drafts.length], before);
  assert.ok(parseLinkedId(await outlook.draft({ ...message, files: files.slice(0, 1) })));
});
