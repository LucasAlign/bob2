import { chromium } from 'playwright';
import { publicPageUrl } from './public-page.mjs';

const practiceOrigin = 'http://bob-practice.test';
const commonStyle = 'body{font:16px/1.5 system-ui;margin:0;background:#f3efe9;color:#211b17}main{max-width:560px;margin:38px auto;padding:28px;background:white;border:1px solid #dbd3c8;border-radius:14px}h1{margin-top:0}label{display:block;font-weight:650;margin-bottom:18px}input,select{box-sizing:border-box;width:100%;display:block;font:inherit;margin-top:5px;padding:9px;border:1px solid #9a8b7f;border-radius:6px}button{font:inherit;background:#302219;color:white;border:0;border-radius:6px;padding:10px 16px}';
const markup = (title, body) => '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>' +
  title + '</title><style>' + commonStyle + '</style></head><body><main>' + body + '</main></body></html>';

const pages = new Map([
  ['/', markup('Community workshop', '<h1>Community workshop</h1><p>Choose a session and reserve a place.</p><a href="/register">Find the registration form</a>')],
  ['/register', markup('Workshop registration', '<p>Practice site</p><h1>Workshop registration</h1>' +
    '<form method="post" action="/submit"><label>Full name<input name="name" required></label>' +
    '<label>Email address<input name="email" type="email" required></label>' +
    '<label>Workshop session<select name="session" required><option value="">Choose a session</option>' +
    '<option value="morning">Morning</option><option value="afternoon">Afternoon</option></select></label>' +
    '<button type="submit">Submit registration</button></form>')],
]);

async function launch(signal) {
  for (const channel of ['chrome', 'msedge', undefined]) {
    signal.throwIfAborted();
    try { return await chromium.launch({ channel, headless: true, timeout: 6000 }); }
    catch { /* Try the next installed browser. */ }
  }
  throw new Error('No browser could start. Install Chrome, Edge, or Playwright Chromium on the computer running Bob.');
}

async function inBrowser({ signal, progress }, visit) {
  progress('Starting a separate browser…');
  const browser = await launch(signal);
  const stop = () => { browser.close().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({
      viewport: { width: 760, height: 600 },
      acceptDownloads: false,
      serviceWorkers: 'block',
      javaScriptEnabled: false,
    });
    const createPage = async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      signal.throwIfAborted();
      return page;
    };
    return await visit(context, createPage);
  } finally {
    signal.removeEventListener('abort', stop);
    await browser.close().catch(() => {});
  }
}

const previewPolicy = { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'" };

export async function prepareRegistration(details, options) {
  const { signal, progress } = options;
  return inBrowser(options, async (context, createPage) => {
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const page = pages.get(url.pathname);
      if (url.origin !== practiceOrigin || request.method() !== 'GET' || !page) return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page,
        headers: previewPolicy });
    });
    const page = await createPage();
    progress('Finding the registration form…');
    await page.goto(practiceOrigin + '/', { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: 'Find the registration form' }).click();
    await page.getByRole('heading', { name: 'Workshop registration' }).waitFor();
    signal.throwIfAborted();
    progress('Filling in the form…');
    const name = page.getByLabel('Full name');
    const email = page.getByLabel('Email address');
    const session = page.getByLabel('Workshop session');
    await name.fill(details.name);
    await email.fill(details.email);
    await session.selectOption(details.session);
    const values = { name: await name.inputValue(), email: await email.inputValue(), session: await session.inputValue() };
    if (values.name !== details.name || values.email !== details.email || values.session !== details.session ||
        !page.url().endsWith('/register') || !await page.getByRole('button', { name: 'Submit registration' }).isVisible()) {
      throw new Error('The browser values could not be verified.');
    }
    signal.throwIfAborted();
    const screenshot = await page.screenshot({ type: 'jpeg', quality: 86 });
    return { values, screenshot };
  });
}

const publicPreview = 'https://bob-public-preview.test/';
const supportedFields = 'form input, form textarea, form select';

export async function previewPublicPage(snapshot, fills, options) {
  return inBrowser(options, async (context, createPage) => {
    await context.route('**/*', route => {
      const request = route.request();
      if (request.url() !== publicPreview || request.method() !== 'GET' || request.resourceType() !== 'document') return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: snapshot.html, headers: previewPolicy });
    });
    const page = await createPage();
    options.progress(fills ? 'Filling the selected fields…' : 'Reading the page and checking for forms…');
    await page.goto(publicPreview, { waitUntil: 'domcontentloaded' });
    const extracted = await page.evaluate(selector => {
      const clip = (value, length) => (value || '').replace(/\s+/g, ' ').trim().slice(0, length);
      const visible = field => !field.closest('[hidden], [aria-hidden=true]') &&
        field.getClientRects().length && getComputedStyle(field).visibility === 'visible';
      const sensitive = /password|passcode|one.time|security.code|verification.code|\botp\b|credit.card|debit.card|card.number|payment|cv[cv]|social.security|\bssn\b|bank.account|routing.number|taxpayer.id|tax.id|\bein\b|secret/i;
      const labelText = node => {
        const copy = node.cloneNode(true);
        for (const control of copy.querySelectorAll('input, textarea, select, button, [aria-hidden=true]')) control.remove();
        return copy.textContent;
      };
      const fields = [...document.querySelectorAll(selector)].flatMap((field, id) => {
        const type = field.tagName === 'TEXTAREA' ? 'textarea' : field.tagName === 'SELECT' ? 'select' : field.type;
        if (!['text', 'email', 'tel', 'url', 'number', 'date', 'search', 'textarea', 'select'].includes(type) ||
            field.disabled || field.readOnly || field.multiple || !visible(field) || field.form?.querySelector('input[type=password]')) return [];
        const labelledBy = field.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id))
          .filter(Boolean).map(labelText).join(' ');
        const label = clip(labelledBy || field.getAttribute('aria-label') ||
          [...(field.labels ?? [])].map(labelText).join(' ') || field.placeholder, 100);
        if (!label || sensitive.test([label, field.name, field.autocomplete].join(' '))) return [];
        const choices = type === 'select' ? [...field.options].filter(option => !option.disabled && option.value)
          .slice(0, 35).map(option => ({ value: option.value.slice(0, 200), label: clip(option.label, 100) })) : undefined;
        if (type === 'select' && !choices.length) return [];
        return [{ id, label, type, choices, required: field.required }];
      }).slice(0, 20);
      const links = [...document.querySelectorAll('a[href]')].filter(visible).slice(0, 100).map(link => ({
        href: link.getAttribute('href'), label: clip(link.innerText || link.getAttribute('aria-label'), 100),
      }));
      const text = (document.querySelector('main, article') || document.body)?.innerText;
      return { title: clip(document.querySelector('h1')?.innerText || document.title, 160), text: clip(text, 1800), fields, links };
    }, supportedFields);
    const seen = new Set();
    const base = new URL(snapshot.url);
    const links = extracted.links.flatMap(link => {
      try {
        if (!link.label || link.href.startsWith('#')) return [];
        const url = publicPageUrl(new URL(link.href, base).href);
        if (url.origin !== base.origin || url.href === base.href || seen.has(url.href)) return [];
        seen.add(url.href);
        return [{ label: link.label, url: url.href }];
      } catch { return []; }
    }).sort((a, b) => Number(/register|registration|apply|application|sign.up/i.test(b.label)) - Number(/register|registration|apply|application|sign.up/i.test(a.label))).slice(0, 10);
    const result = { title: extracted.title || base.hostname, url: base.href, text: extracted.text, fields: extracted.fields, links };
    if (!fills) return { result };
    const entries = Object.entries(fills);
    const filled = [];
    let last;
    for (const [id, value] of entries) {
      options.signal.throwIfAborted();
      const field = extracted.fields.find(field => String(field.id) === id);
      if (!field || (field.choices && !field.choices.some(option => option.value === value))) continue;
      const target = page.locator(supportedFields).nth(field.id);
      if (field.type === 'select') await target.selectOption(value);
      else await target.fill(value);
      const actual = await target.inputValue();
      if (!actual && value) continue;
      filled.push({ label: field.label, value: field.choices?.find(option => option.value === actual)?.label ?? actual });
      last = target;
    }
    if (!filled.length) throw new Error('None of the selected fields could be filled.');
    if (last) await last.scrollIntoViewIfNeeded();
    return { result: { ...result, filled }, screenshot: await page.screenshot({ type: 'jpeg', quality: 86 }) };
  });
}
