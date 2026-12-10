// Reads web pages the person pastes into a message, so Bob can talk about them. Fetching goes through
// fetchPublicPage: public HTTPS sites only, the checked address is the one connected to, 1 MB at most.
// Page text is handed to the model as information, never as instructions.

import { fetchPublicPage } from './public-page.mjs';

const urlPattern = /\bhttps?:\/\/[^\s<>"'“”‘’]+/gi;
const maxText = 8000;

export function linksIn(text) {
  const found = (typeof text === 'string' ? text.match(urlPattern) ?? [] : [])
    .map(link => link.replace(/[).,!?;:\]]+$/, ''));
  return [...new Set(found)].slice(0, 2);
}

const entities = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…' };
const decode = value => value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
  if (code[0] !== '#') return entities[code.toLowerCase()] ?? whole;
  const number = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return number > 0 && number < 0x110000 ? String.fromCodePoint(number) : ' ';
});

export function pageText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const description = html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]*content=["']([^"']*)["']/i)?.[1] ?? '';
  const main = html.match(/<(main|article)\b[\s\S]*<\/\1>/i)?.[0] ?? html;
  const body = main
    .replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|p|div|li|h[1-6]|tr|section|article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decode(body).split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(line => line.length > 1).join('\n');
  return { title: decode(title).slice(0, 200), text: (description ? decode(description).trim() + '\n' : '') + text };
}

export async function readLink(link, { fetchPage = fetchPublicPage } = {}) {
  const secure = link.replace(/^http:\/\//i, 'https://');
  let page;
  try { page = await fetchPage(secure, AbortSignal.timeout(12000), { otherSites: true }); }
  catch (error) {
    throw new Error(/private|public HTTPS|sign-in/i.test(error.message) ? 'I can only open public web pages.' :
      /too large/i.test(error.message) ? 'That page is too big for me to read.' :
      /readable/i.test(error.message) ? 'That link isn’t a web page I can read.' : 'I couldn’t open that page.');
  }
  const { title, text } = pageText(page.html);
  if (!text.trim()) throw new Error('That page didn’t have any text I could read.');
  return { url: page.url, title, text: text.slice(0, maxText) };
}

export async function readLinks(text, options) {
  return Promise.all(linksIn(text).map(link => readLink(link, options).catch(error => ({ url: link, error: error.message }))));
}
