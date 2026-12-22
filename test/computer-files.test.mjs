import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';

import { chooseFolder, fileText } from '../computer-files.mjs';
import { sanitizeActions } from '../agent.mjs';
import { parseFind } from '../public/find-query.js';

globalThis.localStorage ??= { getItem: () => null, setItem() {} };
const { fileChange, intentFor } = await import('../public/everyday.js');

const base64 = value => Buffer.from(value).toString('base64');

test('asking for the whole computer, or to move or delete a file, is understood', () => {
  for (const words of ['look thru my whole hard drive', 'let Bob use all my files', 'search my entire computer', 'I want bob to have full access to my hard drive']) {
    assert.equal(intentFor(words).kind, 'all-files', words);
  }
  assert.equal(intentFor('search my whole computer for the roof letter').kind, 'find');
  const plan = parseFind('find the roof letter on my hard drive');
  assert.deepEqual([plan.source, plan.terms], ['any', ['roof']]);
  assert.equal(parseFind('find the budget in google drive').source, 'drive');
  assert.deepEqual(fileChange('Move the roof estimate file to my Taxes folder'), { op: 'move', what: 'the roof estimate file', folder: 'Taxes' });
  assert.deepEqual(fileChange('please delete the old budget spreadsheet.'), { op: 'delete', what: 'the old budget spreadsheet' });
  for (const words of ['move the dentist appointment to Friday', 'move lunch to 3 pm', 'delete the email from Mark', 'delete my reminder']) assert.equal(fileChange(words), null, words);
});

test('Bob reads the words in common kinds of files', async () => {
  const docx = zipSync({ 'word/document.xml': strToU8('<w:p><w:t>Dear Ann,</w:t></w:p><w:p><w:t>Fish &amp; chips &#8364;5</w:t></w:p>') });
  assert.equal((await fileText('a.docx', base64(docx))).text, 'Dear Ann,\nFish & chips €5');
  const xlsx = zipSync({ 'xl/sharedStrings.xml': strToU8('<sst><si><t>Rent</t></si></sst>'),
    'xl/worksheets/sheet1.xml': strToU8('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>1200</v></c></row>') });
  assert.equal((await fileText('a.xlsx', base64(xlsx))).text, 'Rent | 1200');
  const pptx = zipSync({ 'ppt/slides/slide10.xml': strToU8('<a:p><a:t>Last</a:t></a:p>'), 'ppt/slides/slide2.xml': strToU8('<a:p><a:t>First</a:t></a:p>') });
  assert.equal((await fileText('a.pptx', base64(pptx))).text, 'First\n\nLast');
  const stream = 'BT /F1 12 Tf 10 50 Td (Roof total 2400) Tj ET';
  const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n' +
    '4 0 obj<</Length ' + stream.length + '>>stream\n' + stream + '\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n';
  assert.match((await fileText('a.pdf', base64(pdf))).text, /Roof total 2400/);
  await assert.rejects(fileText('a.docx', base64('not a zip')), /couldn’t read that file/);
  await assert.rejects(fileText('a.jpg', base64('x')), /can’t read this kind/);
});

test('a folder is chosen by name only when it is clear which one', () => {
  const folders = ['Documents', 'Documents › Taxes', 'Documents › Old › Taxes', 'D: drive › Photos 2020'].map((name, index) => ({ ref: String(index), name }));
  assert.equal(chooseFolder(folders, 'photos 2020').ref, '3');
  assert.equal(chooseFolder(folders, 'my Documents folder').ref, '0');
  assert.throws(() => chooseFolder(folders, 'taxes'), /more than one folder/);
  assert.throws(() => chooseFolder(folders, 'Nowhere'), /couldn’t find a folder/);
});

test('the AI can only propose moving or deleting files', () => {
  const id = '0'.repeat(36);
  assert.deepEqual(sanitizeActions([{ type: 'file', op: 'move', ids: [id], folder: 'Taxes' }, { type: 'file', op: 'delete', ids: [id] },
    { type: 'file', op: 'spam', ids: [id] }, { type: 'file', op: 'move', ids: [id] }], ''),
  [{ type: 'file', op: 'move', ids: [id], folder: 'Taxes' }, { type: 'file', op: 'delete', ids: [id] }]);
});

test('the AI answers from a file it found, and its move waits for the person', async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-files-ai-'));
  const port = 9900 + Math.floor(Math.random() * 90);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['--import', './test/fixtures/openai-files-mock.mjs', 'server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: 'test-key', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  });
  let running = true;
  context.after(() => { running = false; server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const cookie = (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const send = (path, body, headers) => fetch(origin + path, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const post = async (path, body = {}) => (await send('/api/' + path, body, { cookie })).json();
  const { token } = await (await send('/device/pair', { code: (await post('pair')).code, name: 'GARY-PC', version: 9 })).json();
  const device = (path, body) => send('/device/' + path, body, { authorization: 'Bearer ' + token });
  const id = '12345678-1234-1234-1234-123456789012';
  const jobs = [];
  let files = 'all';
  (async () => {
    while (running) {
      const { job } = await (await device('poll', { version: 9, files })).json().catch(() => ({}));
      if (job) {
        jobs.push(job.action);
        await device('result', { id: job.id, ...(job.action === 'search' ? { files: [{ id, name: 'Roof letter.txt', folder: 'Documents', modified: '2026-12-01T00:00:00.1234567Z', size: 4 }] } :
          { data: Buffer.from('The roof costs $4,000. ' + 'x'.repeat(400000)).toString('base64') }) });
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  })().catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 200));

  const result = await post('agent', { request: 'What does the roof letter say? Then move it to Taxes', history: [], facts: [] });
  assert.match(result.reply, /The roof costs \$4,000/);
  assert.deepEqual(result.actions, [{ type: 'file', op: 'move', ids: [id, 'f'.repeat(36)], folder: 'Taxes', items: [{ id, title: 'Roof letter.txt', detail: 'Documents' }] }]);
  assert.deepEqual(jobs, ['search', 'file-read'], 'nothing is moved by the AI');
  assert.equal((await device('result', { id, data: 'x'.repeat(300000) })).status, 413, 'long answers are only taken for a file Bob asked for');

  files = 'usual';
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.match((await post('agent', { request: 'What does the roof letter say?', history: [], facts: [] })).reply, /needs your OK on the computer/);
  assert.deepEqual(jobs, ['search', 'file-read', 'search']);
});

const pwsh = process.env.BOB_TEST_PWSH || 'pwsh';
const noPwsh = spawnSync(pwsh, ['-NoProfile', '-Command', '1']).status !== 0 && 'PowerShell is not installed';

async function startWithHelper(context, answer) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-files-'));
  const drive = join(dir, 'drive');
  const home = join(drive, 'Users', 'gary');
  const put = (path, words = 'x') => { mkdirSync(join(drive, path, '..'), { recursive: true }); writeFileSync(join(drive, path), words); };
  put('Users/gary/Documents/Roof letter.txt', 'The roof will cost $4,000.');
  put('Users/gary/Projects/Roof plan.txt', 'Shingles first.');
  put('Users/gary/Projects/Roof passwords.txt', 'hunter2');
  put('Users/gary/Documents/Taxes/Roof plan.txt', 'An older plan.');
  put('Work/Deep/er/Roof bid.txt', 'Bid');
  put('Users/gary/AppData/Roof cookies.txt');
  put('Users/gary/.ssh/Roof key.txt');
  put('Users/ann/Roof diary.txt', 'Private');
  put('Windows/Roof system.txt');
  put('Program Files/App/Roof help.txt');
  put('outside.txt');
  symlinkSync(join(drive, 'Users', 'ann'), join(drive, 'Work', 'link'));
  for (const name of ['bin', 'local']) mkdirSync(join(dir, name));
  const port = 8600 + Math.floor(Math.random() * 1200);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: join(dir, 'data'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const newPerson = async () => (await fetch(origin + '/api/status')).headers.get('set-cookie').split(';')[0];
  const cookie = await newPerson();
  const post = (path, body = {}, who = cookie) => fetch(origin + '/api/' + path, { method: 'POST', headers: { cookie: who, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async response => ({ status: response.status, ...await response.json() }));
  const status = async () => (await fetch(origin + '/api/status', { headers: { cookie } })).json();
  const result = async id => {
    for (let tries = 0; tries < 200; tries++) {
      const { result } = await (await fetch(origin + '/api/search?id=' + id, { headers: { cookie } })).json();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('No answer from the helper');
  };
  const env = { ...process.env, LOCALAPPDATA: join(dir, 'local'), USERPROFILE: home, PUBLIC: '', COMPUTERNAME: 'GARY-PC', FAKE_DRIVE: drive, FAKE_BIN: join(dir, 'bin'),
    FAKE_NOBIN: join(dir, 'nobin'), FAKE_OPENED: join(dir, 'opened'), FAKE_QUESTION: join(dir, 'question') };
  const helper = spawn(pwsh, ['-NoProfile', '-File', 'test/fixtures/fake-outlook.ps1', '-Server', origin, '-Code', (await post('pair')).code, '-Folder', join(home, 'Documents'), '-Answer', answer], { env });
  let output = '';
  for (const stream of [helper.stdout, helper.stderr]) stream.on('data', chunk => { output += chunk; });
  context.after(() => { helper.kill(); server.kill(); if (process.env.BOB_TEST_VERBOSE) console.log(output); rmSync(dir, { recursive: true, force: true }); });
  for (let tries = 0; tries < 150 && !(await status()).device?.online; tries++) await new Promise(resolve => setTimeout(resolve, 100));
  const search = async (...terms) => {
    const started = await post('find/files', { plan: { terms } });
    return { started, ...await result(started.id) };
  };
  return { dir, drive, env, post, status, result, search, newPerson };
}

test('the real helper searches the whole drive, reads, moves, and deletes only after a Yes on the computer', { skip: noPwsh }, async context => {
  const { drive, env, post, status, result, search, newPerson } = await startWithHelper(context, 'Yes');
  const at = path => join(drive, path);
  const usual = await search('roof');
  assert.deepEqual(usual.files.map(file => file.name).sort(), ['Roof letter.txt', 'Roof plan.txt'], 'only the usual folder at first');
  assert.equal(usual.started.canAskWhole, true);
  const early = usual.files.find(file => file.name === 'Roof letter.txt').id;
  for (const [path, body] of [['file/read', { id: early }], ['file/move', { ids: [early], folderName: 'Taxes' }], ['file/delete', { ids: [early] }]]) {
    assert.match((await post(path, body)).error, /needs your OK on the computer/, path);
  }

  assert.deepEqual(await result((await post('files/connect')).id), { allowed: true });
  assert.match(readFileSync(env.FAKE_QUESTION, 'utf8'), /search every drive[\s\S]*before it deletes anything/);
  assert.equal((await status()).device.allFiles, true);

  const { files, partial, started } = await search('roof');
  assert.equal(partial, false);
  assert.equal(started.whole, true);
  const sep = ' › ';
  assert.deepEqual(files.map(file => file.folder + sep + file.name).sort(), ['Documents › Roof letter.txt', 'Documents › Taxes › Roof plan.txt', 'drive › Work › Deep › er › Roof bid.txt',
    'gary › Projects › Roof passwords.txt', 'gary › Projects › Roof plan.txt'], 'no system, program, hidden, linked, or other people’s folders, and nothing twice');
  assert.equal(files.find(file => file.name === 'Roof passwords.txt').preview, '', 'nothing from inside a password file');
  const plan = files.find(file => file.folder === 'gary › Projects' && file.name === 'Roof plan.txt');

  assert.equal((await post('file/read', { id: plan.id })).text, 'Shingles first.');
  assert.match((await post('file/read', { id: files.find(file => file.name === 'Roof passwords.txt').id })).error, /holds passwords/);
  assert.match((await post('file/read', { id: plan.id }, await newPerson())).error, /can’t find that file/, 'nobody else can use the id');

  const { folders } = await post('file/folders');
  assert.ok(folders.some(row => row.name === 'Documents › Taxes'));
  assert.ok(!folders.some(row => /Windows|Program|AppData|ann|ssh|link|Users$/.test(row.name)), folders.map(row => row.name).join('; '));

  const moved = await post('file/move', { ids: [plan.id], folderName: 'my taxes folder' });
  assert.deepEqual(moved.items.map(file => [file.name, file.folder]), [['Roof plan (2).txt', 'Documents › Taxes']]);
  assert.equal(readFileSync(at('Users/gary/Documents/Taxes/Roof plan.txt'), 'utf8'), 'An older plan.', 'never replaces a file');
  assert.equal(existsSync(at('Users/gary/Projects/Roof plan.txt')), false);
  assert.match((await post('file/move', { ids: [plan.id], folderName: 'taxes' })).error, /already in that folder/);
  const back = await post('file/undo', { ids: [plan.id] });
  assert.deepEqual(back.items.map(file => [file.name, file.folder]), [['Roof plan.txt', 'gary › Projects']]);
  assert.equal(readFileSync(at('Users/gary/Projects/Roof plan.txt'), 'utf8'), 'Shingles first.');
  assert.match((await post('file/undo', { ids: [plan.id] })).error, /can’t put that file back/);

  const asked = await post('file/delete', { ids: [plan.id] });
  assert.match(asked.approval.lines.join(' '), /“Roof plan\.txt” in gary › Projects.*Recycle Bin on GARY-PC/);
  assert.equal(existsSync(at('Users/gary/Projects/Roof plan.txt')), true, 'asking deletes nothing');
  await post('approvals/decline', { id: asked.approval.id });
  assert.equal((await post('approvals/approve', { id: asked.approval.id })).status, 409);
  const changed = await post('file/delete', { ids: [plan.id] });
  writeFileSync(at('Users/gary/Projects/Roof plan.txt'), 'New words since Bob asked.');
  assert.match((await post('approvals/approve', { id: changed.approval.id })).error, /changed since I asked/);
  assert.equal(existsSync(at('Users/gary/Projects/Roof plan.txt')), true);

  const fresh = (await search('plan')).files.find(file => file.folder === 'gary › Projects');
  writeFileSync(env.FAKE_NOBIN, '');
  assert.match((await post('approvals/approve', { id: (await post('file/delete', { ids: [fresh.id] })).approval.id })).error, /erase that file for good/);
  rmSync(env.FAKE_NOBIN);
  const gone = await post('approvals/approve', { id: (await post('file/delete', { ids: [fresh.id] })).approval.id });
  assert.deepEqual(gone.items.map(file => file.name), ['Roof plan.txt']);
  assert.equal(existsSync(at('Users/gary/Projects/Roof plan.txt')), false);
  assert.equal(existsSync(join(env.FAKE_BIN, 'Roof plan.txt')), true);

  const bid = files.find(file => file.name === 'Roof bid.txt');
  assert.equal((await post('files/forget')).forgotten, true);
  assert.equal((await status()).device.allFiles, false);
  assert.match((await post('file/read', { id: early })).error, /needs your OK/);
  assert.equal((await search('bid')).files.length, 0, 'back to the usual folders');
  assert.ok(existsSync(at('Work/Deep/er/' + bid.name)));
});

test('a No on the computer changes nothing', { skip: noPwsh }, async context => {
  const { post, status, result, search } = await startWithHelper(context, 'No');
  assert.match((await result((await post('files/connect')).id)).error, /Nobody pressed Yes/);
  assert.equal((await status()).device.allFiles, false);
  assert.equal((await search('roof')).files.length, 2);
});
