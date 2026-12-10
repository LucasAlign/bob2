import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(network, prefix, 'ipv4');

export function publicPageUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a public HTTPS page address.'); }
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !hostname.includes('.') ||
      isIP(hostname) || hostname.startsWith('[') || hostname.endsWith('.') ||
      /\.(local|internal|localhost|home|lan|test|invalid|onion)$/.test(hostname)) {
    throw new Error('Enter a public HTTPS page address without a custom port or sign-in information.');
  }
  url.hash = '';
  return url;
}

async function checkedAddress(hostname) {
  const records = await lookup(hostname, { family: 4, all: true });
  if (!records.length || records.some(({ address }) => blocked.check(address, 'ipv4'))) {
    throw new Error('That address points to a private or unavailable network.');
  }
  return records[0].address;
}

// `otherSites` lets a redirect move to another public site (used for links shared in chat); each new
// host is checked again before Bob connects to it.
export async function fetchPublicPage(input, signal, { otherSites = false } = {}) {
  const start = publicPageUrl(input);
  let url = start;
  // Keep the IP checked by Bob also in use at the socket connection.
  let address = await checkedAddress(start.hostname);
  for (let attempt = 0; attempt < 4; attempt++) {
    signal.throwIfAborted();
    const response = await download(url, address, signal);
    if (response.html !== undefined) return { url: url.href, html: response.html };
    const next = publicPageUrl(new URL(response.redirect, url).href);
    if (next.origin !== start.origin && !otherSites) throw new Error('This page redirects to another site. Open that site directly in Bob.');
    if (next.hostname !== url.hostname) address = await checkedAddress(next.hostname);
    url = next;
  }
  throw new Error('The website redirected too many times.');
}

function download(url, address, signal) {
  return new Promise((resolve, reject) => {
    const connection = request(url, {
      method: 'GET', agent: false, autoSelectFamily: false, family: 4,
      lookup: (_host, _options, callback) => callback(null, address, 4),
      signal,
      headers: { Accept: 'text/html', 'Accept-Encoding': 'identity', 'User-Agent': 'Bob/2.0 (public page preview)' },
    }, response => {
      response.on('error', reject);
      const status = response.statusCode;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        resolve({ redirect: response.headers.location });
        response.destroy();
        return;
      }
      if (status < 200 || status >= 300 || !/^text\/html\b/i.test(response.headers['content-type'] ?? '') ||
          !['', 'identity'].includes(response.headers['content-encoding'] ?? '')) {
        reject(new Error('The website did not return a readable public HTML page.'));
        response.destroy();
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 1024 * 1024) {
          reject(new Error('This page is too large for Bob’s browser preview.'));
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8') }));
    });
    connection.on('error', reject);
    connection.end();
  });
}
