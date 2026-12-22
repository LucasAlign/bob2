import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linksIn, pageText, readLink, readLinks } from '../links.mjs';
import { intentFor } from '../public/everyday.js';

test('finds up to two links in a message, without trailing punctuation', () => {
  assert.deepEqual(linksIn('Can you read https://example.com/news?id=4. And http://foo.org/a), https://example.com/news?id=4 and https://third.net'),
    ['https://example.com/news?id=4', 'http://foo.org/a']);
  assert.deepEqual(linksIn('no links here'), []);
});

test('turns a web page into plain readable text', () => {
  const page = pageText(`<html><head><title>Town news &amp; events</title><meta name="description" content="Weekly roundup">
    <script>alert("x")</script><style>p{}</style></head><body><nav>Menu Home About</nav>
    <main><h1>Library reopens</h1><p>The library opens Monday at 9&nbsp;am.</p><p>Bring your card &#8211; it&rsquo;s free.</p></main>
    <footer>Copyright</footer></body></html>`);
  assert.equal(page.title, 'Town news & events');
  assert.match(page.text, /^Weekly roundup\nLibrary reopens\nThe library opens Monday at 9 am\.\nBring your card – it’s free\.$/);
  assert.doesNotMatch(page.text, /alert|Menu|Copyright/);
});

test('reads a link over HTTPS through the safe page fetcher and explains failures simply', async () => {
  const asked = [];
  const fetchPage = async (url, signal, options) => {
    asked.push([url, options]);
    if (url.includes('big')) throw new Error('This page is too large for Bob’s browser preview.');
    if (url.includes('10.0.0.1')) throw new Error('Enter a public HTTPS page address without a custom port or sign-in information.');
    return { url, html: '<title>Hi</title><p>' + 'word '.repeat(5000) + '</p>' };
  };
  const page = await readLink('http://example.com/a', { fetchPage });
  assert.deepEqual(asked[0], ['https://example.com/a', { otherSites: true }]);
  assert.equal(page.title, 'Hi');
  assert.equal(page.text.length, 8000);
  await assert.rejects(readLink('https://example.com/big', { fetchPage }), /too big/);
  await assert.rejects(readLink('https://10.0.0.1/', { fetchPage }), /only open public web pages/);
  const both = await readLinks('see https://example.com/big and https://example.com/ok', { fetchPage });
  assert.equal(both[0].error, 'That page is too big for me to read.');
  assert.equal(both[1].title, 'Hi');
});

test('a bare link still opens in the browser helper when the person asks to open it or fill a grant', () => {
  assert.equal(intentFor('Open https://example.org/apply').kind, 'public-page');
  assert.equal(intentFor('https://example.org/apply').kind, 'public-page');
  assert.equal(intentFor('What does this say? https://example.org/news').kind, 'unknown');
});

test('Bob looks at a photo and reads a shared link, and rejects bad photos', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-photos-'));
  const port = 10100 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/openai-companion-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: 'test-key', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const cookie = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const post = body => fetch(origin + '/api/agent', { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async response => ({ status: response.status, body: await response.json() }));

  const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const seen = await post({ image: tiny, timeZone: 'UTC' });
  assert.equal(seen.status, 200);
  assert.equal(seen.body.reply, 'I can see your photo (data:image/png).');

  const big = await post({ request: 'look', image: 'data:image/jpeg;base64,' + 'A'.repeat(4_100_000) });
  assert.equal(big.status, 413);
  const wrong = await post({ request: 'look', image: 'data:text/html;base64,PGI+' });
  assert.equal(wrong.status, 400);

  const page = await post({ request: 'What is this about? https://example.invalid/news', timeZone: 'UTC' });
  assert.equal(page.status, 200);
  assert.equal(page.body.reply, 'About that page: --- https://example.invalid/news --- Could not open: I can only open public web pages.');
});
