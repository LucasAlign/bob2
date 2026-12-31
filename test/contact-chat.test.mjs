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
    for (const selector of ['.brand', '#photo', '#ask']) {
      const box = await page.locator(selector).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + .5 && box.height >= 40, selector + ' fits ' + viewport.width);
    }
    const dock = await page.locator('#dock').boundingBox();
    assert.ok(dock.y + dock.height <= viewport.height + .5);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    for (const selector of ['#go-back', '#tools-menu', '#side-toggle', '.chat-activity', '.prompt-suggestions', '#side']) {
      assert.equal(await page.locator(selector).isVisible(), false, selector + ' is not in the conversation');
    }
    await page.getByRole('link', { name: 'Bob settings' }).click();
    assert.equal(await page.locator('body').getAttribute('data-screen'), 'connections');
    await page.locator('#tools-menu summary').click();
    assert.deepEqual(await page.locator('.tools-group h3').allTextContents(), ['Your day', 'Work', 'Your Bob']);
    const menu = await page.locator('.tools-groups').boundingBox();
    assert.ok(menu.x >= 0 && menu.x + menu.width <= viewport.width + .5, 'optional settings menu fits viewport');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#tools-menu').getAttribute('open'), null);
    await page.locator('#go-home').click();
    assert.equal(await page.locator('body').getAttribute('data-screen'), 'home');
    assert.ok(await page.locator('#request-turn').isVisible(), 'opening settings does not discard the chat');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('proactive notices appear as actionable chat messages, not a menu', { skip: !executablePath }, async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-notices-ui-'));
  const port = 13400 + Math.floor(Math.random() * 400), origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' } });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const browser = await chromium.launch({ executablePath });
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  // Isolate the renderer from network/credential setup; server behavior is tested
  // separately against a mock Google account in proactive.test.mjs.
  let preference = 'unset', notices = [];
  await page.route('**/api/proactive', route => route.fulfill({ json: { preference, notices, available: { email: true, calendar: true } } }));
  await page.route('**/api/proactive/settings', async route => {
    preference = route.request().postDataJSON().on ? 'on' : 'off';
    notices = [{ id: 'demo', title: '📅 Project review', body: '<img src=x onerror=alert(1)> Starts at 3:00', url: '/#calendar', created: Date.now() }];
    await route.fulfill({ json: { preference } });
  });
  await page.route('**/api/proactive/dismiss', async route => {
    assert.equal(route.request().postDataJSON().id, 'demo');
    notices = [];
    await route.fulfill({ json: { dismissed: true } });
  });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Yes, keep me posted' }).click();
  const notice = page.locator('#proactive-notices .checkin-card');
  await notice.waitFor();
  assert.match(await notice.innerText(), /Project review/);
  assert.match(await notice.innerText(), /<img src=x onerror=alert\(1\)>/);
  assert.equal(await notice.locator('img').count(), 0, 'external text is not HTML');
  await notice.getByRole('button', { name: 'See calendar' }).click();
  assert.equal(await page.locator('body').getAttribute('data-screen'), 'calendar');
  await page.locator('#go-home').click();
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await page.locator('#proactive-notices').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#request').isVisible(), true);
});

test('mobile composer stays inside the visual viewport with browser bars and keyboard', { skip: !executablePath }, async context => {
  const dir = mkdtempSync(join(tmpdir(), 'bob-mobile-composer-'));
  const port = 13900 + Math.floor(Math.random() * 300), origin = 'http://localhost:' + port;
  const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, BOB_HOST: '127.0.0.1', BOB_PORT: String(port), BOB_ORIGIN: origin, BOB_DATA: dir, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' } });
  context.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); });
    server.on('exit', code => reject(new Error('Server exited ' + code)));
  });
  const browser = await chromium.launch({ executablePath });
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  // Mobile Safari may keep its layout viewport (and 100vh) larger than the
  // visible area. Model that mismatch rather than merely resizing the page.
  await page.addInitScript(() => {
    let height = 710, offsetTop = 0;
    const view = window.visualViewport;
    Object.defineProperties(view, {
      height: { get: () => height },
      offsetTop: { get: () => offsetTop }
    });
    window.testVisibleViewport = (h, top = 0) => {
      height = h;
      offsetTop = top;
      view.dispatchEvent(new Event('resize'));
      view.dispatchEvent(new Event('scroll'));
    };
  });
  await page.goto(origin);
  const request = page.locator('#request');
  await request.waitFor();
  async function checkComposer(height, top = 0) {
    await page.waitForFunction(h => document.documentElement.style.getPropertyValue('--app-height') === h + 'px', height);
    const dimensions = await page.evaluate(() => {
      const r = id => { const { top, bottom, left, right, height } = document.querySelector(id).getBoundingClientRect(); return { top, bottom, left, right, height }; };
      return { app: r('body'), dock: r('#dock'), input: r('#request'), send: r('#ask'), chat: r('main'), viewportHeight: innerHeight, screenWidth: innerWidth };
    });
    assert.ok(dimensions.viewportHeight > height || height === 844, 'layout viewport is not resized with the visual viewport');
    assert.ok(Math.abs(dimensions.app.height - height) < 1, JSON.stringify(dimensions));
    for (const name of ['dock', 'input', 'send']) {
      const box = dimensions[name];
      assert.ok(box.top >= top - .5 && box.bottom <= top + height + .5 && box.left >= 0 && box.right <= dimensions.screenWidth + .5 && box.height >= 40, name + ' fits visible viewport: ' + JSON.stringify(dimensions));
    }
    assert.ok(dimensions.chat.bottom <= dimensions.dock.top + .5, 'conversation stops above the composer');
  }
  await checkComposer(710);
  await request.fill('Hello');
  await page.locator('#ask').click();
  await page.waitForFunction(() => !document.getElementById('ask').disabled && !document.getElementById('answer').hidden);
  await request.focus();
  await page.evaluate(() => window.testVisibleViewport(390, 28));
  await checkComposer(390, 28);
  await request.fill('A longer message. '.repeat(80));
  await checkComposer(390, 28);
  await request.fill('Second message');
  await page.locator('#ask').click();
  await page.waitForFunction(() => !document.getElementById('ask').disabled && !document.getElementById('answer').hidden);
  assert.equal(await page.locator('#request-turn').innerText(), 'Second message');
  await page.evaluate(() => window.testVisibleViewport(844));
  await checkComposer(844);
});
