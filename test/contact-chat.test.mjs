import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const executablePath = [process.env.BOB_BROWSER_PATH, '/opt/pw-browsers/chromium', chromium.executablePath()].find(path => path && existsSync(path));

test('contact chat keeps outgoing text, incoming text and controls legible', () => {
  const css = readFileSync('public/style.css', 'utf8');
  const color = name => css.match(new RegExp('--' + name + ': (#[0-9a-f]{6});'))[1];
  const luminance = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
    .reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
  assert.ok(contrast(color('outgoing'), '#ffffff') >= 4.5);
  assert.ok(contrast(color('incoming'), '#202226') >= 7);
  assert.ok(contrast(color('incoming'), '#555b65') >= 4.5);
});

test('contact chat is usable at phone and desktop widths and opens real Activity', { skip: !executablePath }, async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-contact-chat-'));
  const port = 11600 + Math.floor(Math.random() * 400);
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
  for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin);
    await page.locator('#side-files li').first().waitFor({ state: 'attached' });
    await page.locator('#request').fill('Hello');
    await page.locator('#ask').click();
    await page.waitForFunction(() => !document.getElementById('ask').disabled && !document.getElementById('answer').hidden);
    assert.equal(await page.locator('#request-turn').innerText(), 'Hello');
    assert.ok(await page.locator('.contact-avatar').isVisible());
    assert.ok(await page.locator('#answer').isVisible());
    assert.equal(await page.locator('#pending-reply').isVisible(), false);
    assert.equal(await page.locator('#request-turn').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(166, 42, 59)');
    assert.equal(await page.locator('#answer').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(240, 241, 243)');
    for (const selector of ['#go-back', '.chat-activity', '#side-toggle', '#tools-menu summary', '#photo', '#ask']) {
      const box = await page.locator(selector).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + .5 && box.height >= 44, selector + ' fits ' + viewport.width);
    }
    const dock = await page.locator('#dock').boundingBox();
    assert.ok(dock.y + dock.height <= viewport.height + .5);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator('#side-toggle').getAttribute('aria-expanded'), 'false', 'Recent is closed by default');
    await page.locator('#side-toggle').click();
    assert.equal(await page.locator('#side-toggle').getAttribute('aria-expanded'), 'true');
    assert.ok(await page.locator('#side').isVisible());
    if (viewport.width >= 1024) {
      await page.reload();
      await page.locator('#side-files li').first().waitFor({ state: 'attached' });
      assert.equal(await page.locator('#side-toggle').getAttribute('aria-expanded'), 'true', 'desktop preference persists');
      await page.locator('#side-toggle').click();
      // Reload put the previous message into the transcript.
    } else {
      await page.locator('#side-close').click();
    }
    await page.locator('#tools-menu summary').click();
    assert.deepEqual(await page.locator('.tools-group h3').allTextContents(), ['Your day', 'Work', 'Your Bob']);
    const menu = await page.locator('.tools-groups').boundingBox();
    assert.ok(menu.x >= 0 && menu.x + menu.width <= viewport.width + .5, 'tools menu fits viewport');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#tools-menu').getAttribute('open'), null);
    assert.ok(await page.locator('#tools-menu summary').evaluate(el => el === document.activeElement));
    await page.locator('.chat-activity').click();
    assert.equal(await page.locator('body').getAttribute('data-screen'), 'activity');
    await page.locator('#go-back').click();
    await page.waitForFunction(() => document.body.dataset.screen === 'home');
    assert.ok(await page.locator('#request-turn').isVisible() || await page.locator('#transcript .request-turn').first().isVisible(),
      'opening activity does not discard the chat');
    assert.deepEqual(errors, []);
    await page.close();
  }
});
