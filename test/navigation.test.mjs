// Chat is the front door. Each work screen opens on request and returns to the same conversation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { intentFor } from '../public/everyday.js';

const executablePath = [process.env.BOB_BROWSER_PATH, '/opt/pw-browsers/chromium', chromium.executablePath()].find(path => path && existsSync(path));
const commands = {
  today: 'Plan my day', sorted: 'Sort my email', notifications: 'Open notifications', projects: 'Open projects',
  'work-search': 'Open search work', notes: 'Open notes', workflows: 'Open workflows', queue: 'Open work queue',
  memory: 'Open memory', devices: 'Open linked devices', activity: 'Open activity', calendar: 'Open calendar',
  grants: 'Open grants', shortcuts: 'Open quick links', saved: 'Open saved work', connections: 'Open connections',
};
test('chat can open all normal tool views without a visible menu', () => {
  for (const [name, phrase] of Object.entries(commands)) {
    const result = intentFor(phrase);
    assert.ok(result.view === name || result.action === name, phrase + ': ' + JSON.stringify(result));
  }
  assert.equal(intentFor('Find the latest proposal').kind, 'find');
  assert.equal(intentFor('What’s on my calendar tomorrow?').kind, 'brief');
});
async function openBob(context, viewport) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-nav-'));
  const port = 5400 + Math.floor(Math.random() * 400), origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' } });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const browser = await chromium.launch({ executablePath });
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.locator('#side-files li').first().waitFor({ state: 'attached' });
  const ask = async words => {
    await page.locator('#request').fill(words);
    await page.locator('#ask').click();
    await page.waitForFunction(() => !document.getElementById('ask').disabled);
  };
  const screen = () => page.locator('body').getAttribute('data-screen');
  return { page, origin, errors, ask, screen };
}
test('each work screen opens through chat and has a way back at narrow width', { skip: !executablePath }, async context => {
  const { page, origin, errors, ask, screen } = await openBob(context, { width: 320, height: 640 });
  const back = page.locator('#go-back'), home = page.locator('#go-home');
  assert.equal(await back.isVisible(), false);
  assert.equal(await page.locator('#tools-menu').isVisible(), false);
  for (const [name, phrase] of Object.entries(commands)) {
    await ask(phrase);
    assert.equal(await screen(), name, phrase);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    for (const button of [back, home]) {
      const box = await button.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 320.5 && box.y >= 0 && box.height >= 44, name + ' keeps its way back');
    }
    await home.click();
    assert.equal(await screen(), 'home');
    assert.ok(await page.locator('#request').isVisible());
  }
  await page.goto('about:blank');
  await page.goto(origin + '/#notes');
  await page.waitForFunction(() => document.body.dataset.screen === 'notes');
  await back.click();
  assert.equal(await screen(), 'home');
  assert.deepEqual(errors, []);
});
test('profile opens settings; opening and returning from a tool never discards the conversation', { skip: !executablePath }, async context => {
  const { page, errors, ask, screen } = await openBob(context, { width: 390, height: 844 });
  await ask('Hello');
  assert.equal(await page.locator('#request-turn').innerText(), 'Hello');
  assert.equal(await page.locator('#tools-menu').isVisible(), false);
  assert.equal(await page.locator('.prompt-suggestions').isVisible(), false);
  await page.getByRole('link', { name: 'Bob settings' }).click();
  assert.equal(await screen(), 'connections');
  await page.locator('#tools-menu summary').click();
  assert.deepEqual(await page.locator('.tools-group h3').allTextContents(), ['Your day', 'Work', 'Your Bob']);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#tools-menu').getAttribute('open'), null);
  await page.locator('#go-home').click();
  assert.equal(await screen(), 'home');
  assert.ok(await page.locator('#request-turn').isVisible());
  await ask('Open activity');
  assert.equal(await screen(), 'activity');
  await page.locator('#go-back').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  assert.ok(await page.locator('#transcript').innerText().then(text => text.includes('Open activity')));
  assert.deepEqual(errors, []);
});
