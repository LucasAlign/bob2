// Local read-only BlueBubbles webhook adapter. No sender, phone number, message text,
// attachment, Apple credentials, or chat GUID is sent to Bob. No send API exists.
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function destination(value, { test = false } = {}) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(test && url.protocol === 'http:' && url.hostname === '127.0.0.1')))
    throw new Error('Use Bob’s HTTPS origin.');
  return url.origin;
}

export function classify(payload, allowlist, token, now = Date.now()) {
  const m = payload?.data;
  if (payload?.type !== 'new-message' || m?.isFromMe !== false || typeof m.guid !== 'string' || !m.guid ||
      !Array.isArray(m.chats) || m.chats.length !== 1 || typeof m.text !== 'string' ||
      !Object.hasOwn(allowlist, m.chats[0]?.guid) || m.text.length > 4000) return null;
  const label = allowlist[m.chats[0].guid];
  if (typeof label !== 'string' || !label.trim() || label.length > 40 || /[\u0000-\u001f\u007f<>]/.test(label)) return null;
  // Conservative local filtering. Any possible auth-code/credential request or sensitive
  // health/financial text is suppressed; no message text is sent even if the filter misses.
  const text = m.text.trim();
  if (!text || /\b(?:one[- ]time|otp|passcode|verification|authentication|password|security code|pin code|login code|bank account|credit card|medical|diagnosis|prescription|test results)\b/i.test(text) ||
      /\b\d{4,8}\b/.test(text) || /https?:\/\//i.test(text)) return null;
  const signal = /\b(?:urgent|emergency|asap|right away)\b/i.test(text) ? 'urgent' :
    /\b(?:due|deadline|appointment|reschedule|can(?:cel)? you make|meeting|by tomorrow|by today)\b/i.test(text) ? 'deadline' :
    /\?|\b(?:please (?:call|reply|respond|confirm|let me know)|can you|could you|would you)\b/i.test(text) ? 'reply' : null;
  if (!signal) return null;
  const at = Number(m.dateCreated);
  if (!Number.isSafeInteger(at) || at < now - 86400000 || at > now + 300000) return null;
  return { id: createHmac('sha256', token).update(m.guid).digest('hex'), label, signal, at };
}

export function bridge({ origin, token, secret, allowlist, port = 8765, test = false, onError = () => {} }) {
  origin = destination(origin, { test });
  if (!/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token) || !/^[a-f0-9]{64}$/.test(secret) ||
      !allowlist || typeof allowlist !== 'object' || Array.isArray(allowlist) || !Object.keys(allowlist).length)
    throw new Error('Missing valid token, webhook secret or explicit conversation allowlist.');
  let revoked = false;
  async function post(path, body) {
    if (revoked) return false;
    const response = await fetch(origin + '/device/messages/' + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.status === 401) { revoked = true; onError('Pairing was revoked. Stop helper and pair again.'); }
    if (!response.ok) { if (!revoked) onError('Bob rejected a signal (' + response.status + ').'); return false; }
    return true;
  }
  const heartbeat = async () => {
    try { await post('heartbeat', {}); } catch { onError('Bob could not be reached.'); }
  };
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    const done = status => res.writeHead(status, { 'cache-control': 'no-store' }).end();
    if (req.method !== 'POST' || req.url !== '/messages/' + secret) return done(404);
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return done(415);
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) { done(413); return; }
        chunks.push(chunk);
      }
      let payload;
      try { payload = JSON.parse(Buffer.concat(chunks)); } catch { return done(400); }
      const event = classify(payload, allowlist, token);
      if (!event) return done(204);
      if (revoked) return done(503);
      return done(await post('event', event) ? 204 : 503);
    } catch { onError('A webhook could not be processed.'); return done(503); }
  });
  server.listen(port, '127.0.0.1');
  const timer = setInterval(heartbeat, 60000);
  server.on('close', () => clearInterval(timer));
  server.on('listening', heartbeat);
  return server;
}

// Config stores only selected chat GUIDs, user-chosen labels, origin and local webhook
// secret; the device token lives in the Mac's Keychain, accessed by the logged-in user.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.platform !== 'darwin') throw new Error('Run this helper on your Mac.');
    const file = process.argv[2];
    if (!file || !statSync(file).isFile() || (statSync(file).mode & 0o077)) throw new Error('Use a private configuration file (chmod 600).');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    const token = execFileSync('/usr/bin/security', ['find-generic-password', '-a', 'Bob Messages Pilot', '-s', 'com.lucasalign.bob.messages', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const server = bridge({ ...config, token, test: false, onError: message => console.error(message) });
    server.on('listening', () => console.log('Read-only local Messages bridge is listening.'));
    server.on('error', () => { console.error('Local bridge could not listen.'); process.exitCode = 1; server.close(); });
  } catch { console.error('Could not start the Messages pilot. Verify private configuration and Keychain token.'); process.exitCode = 1; }
}
