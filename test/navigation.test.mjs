// The arrows that lead back: from Bob's other screens, and from the middle of a chat to the main screen.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const executablePath = [process.env.BOB_BROWSER_PATH, '/opt/pw-browsers/chromium', chromium.executablePath()].find(path => path && existsSync(path));

async function openBob(context, viewport) {
  const dir = mkdtempSync(join(tmpdir(), 'bob-nav-'));
  const port = 5400 + Math.floor(Math.random() * 400);
  const origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir,
      OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
  });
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
  const openTool = async name => {
    await page.locator('#tools-menu summary').click();
    await page.locator('#tools-menu [data-open-view="' + name + '"]').click();
  };
  const screen = () => page.locator('body').getAttribute('data-screen');
  return { page, origin, errors, openTool, screen };
}

test('every other screen has a Back arrow and a Home button that stay in view', { skip: !executablePath }, async context => {
  const { page, origin, errors, openTool, screen } = await openBob(context, { width: 320, height: 640 });
  const back = page.locator('#go-back');
  const home = page.locator('#go-home');
  // The first visit starts with Bob's hello in the chat; the arrow leads from there to the main screen.
  await back.click();
  assert.equal(await back.isVisible(), false, 'nothing to go back to on the main screen');

  for (const name of await page.locator('#tools-menu [data-open-view]').evaluateAll(links => links.map(link => link.dataset.openView))) {
    await openTool(name);
    assert.equal(await screen(), name);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    for (const button of [back, home, page.locator('#tools-menu summary')]) {
      const box = await button.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 320 && box.y >= 0 && box.height >= 44, name + ' keeps its way back on screen');
    }
    await home.click();
    assert.equal(await screen(), 'home');
    assert.ok(await page.locator('#greeting').isVisible());
  }

  await openTool('notes');
  await openTool('grants');
  await back.click();
  await page.waitForFunction(() => document.body.dataset.screen === 'notes');
  await back.click();
  await page.waitForFunction(() => document.body.dataset.screen === 'home');

  // Opened straight from a link, there is no earlier screen, so Back goes to the main screen.
  await page.goto('about:blank');
  await page.goto(origin + '/#notes');
  await page.waitForFunction(() => document.body.dataset.screen === 'notes');
  await back.click();
  assert.equal(await screen(), 'home');
  assert.deepEqual(errors, []);
});

test('the arrow in a chat leads to the main screen and keeps the chat', { skip: !executablePath }, async context => {
  const { page, errors, openTool, screen } = await openBob(context, { width: 390, height: 844 });
  const greeting = page.locator('.voice');
  const seen = async () => (await greeting.boundingBox()).height > 50;
  const turn = page.locator('#request-turn');
  const ask = async words => { await page.locator('#request').fill(words); await page.locator('#ask').click(); await turn.waitFor(); };

  await ask('What’s on my calendar tomorrow?');
  await page.waitForFunction(() => !document.getElementById('ask').disabled && document.getElementById('home').classList.contains('conversing'));
  assert.equal(await seen(), false);

  await page.locator('#go-back').click();
  assert.ok(await seen());
  assert.equal(await turn.isVisible(), false);
  assert.equal(await page.locator('#go-back').isVisible(), false);

  await page.locator('#go-chat').click();
  assert.ok(await turn.isVisible(), 'the chat was only put aside');

  // Asking something from the main screen goes back into the chat.
  await page.locator('#go-back').click();
  await ask('Find the latest proposal');
  assert.equal(await seen(), false);
  await page.waitForFunction(() => !document.getElementById('ask').disabled);

  await openTool('today');
  await page.locator('#go-back').click();
  await page.waitForFunction(() => document.body.dataset.screen === 'home');
  assert.ok(await turn.isVisible(), 'Back returns to the chat');
  await openTool('today');
  await page.locator('#go-home').click();
  assert.equal(await screen(), 'home');
  assert.ok(await seen(), 'Home opens the main screen');
  assert.deepEqual(errors, []);
});
