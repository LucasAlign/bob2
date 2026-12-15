// Web Push (RFC 8030, 8291, 8292) using only Node's crypto, so reminders reach a phone or computer
// while Bob is closed. Each message is end-to-end encrypted for the receiving browser; the push service
// (Apple, Google, Mozilla, Microsoft) only relays it.
//
// "Accepted" below means the push service took the message. It does not prove the person saw it.

import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const b64 = value => Buffer.from(value).toString('base64url');
const unb64 = value => Buffer.from(String(value ?? ''), 'base64url');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

// The server's VAPID key pair. Set BOB_VAPID_PRIVATE_KEY (base64url, 32 bytes) in production secrets so
// the key survives a redeploy that loses the data folder; otherwise one is created in the data folder.
export function vapidKeys(dataDir) {
  let privateKey = process.env.BOB_VAPID_PRIVATE_KEY?.trim();
  if (!privateKey) {
    const file = dataDir + '/vapid.key';
    if (!existsSync(file)) {
      const fresh = createECDH('prime256v1');
      fresh.generateKeys();
      writeFileSync(file, b64(fresh.getPrivateKey()), { mode: 0o600, flag: 'wx' });
    }
    privateKey = readFileSync(file, 'utf8').trim();
  }
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(unb64(privateKey));
  const publicKey = ecdh.getPublicKey();
  const key = createPrivateKey({ format: 'jwk', key: {
    kty: 'EC', crv: 'P-256', d: b64(ecdh.getPrivateKey()), x: b64(publicKey.subarray(1, 33)), y: b64(publicKey.subarray(33, 65)),
  } });
  return { publicKey: b64(publicKey), key };
}

// aes128gcm content encoding for one push message (RFC 8291).
export function encryptPayload(payload, p256dh, auth) {
  const receiver = unb64(p256dh);
  const authSecret = unb64(auth);
  if (receiver.length !== 65 || authSecret.length !== 16) throw new Error('Invalid subscription keys.');
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const sender = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(receiver);
  const salt = randomBytes(16);
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(65, 20);
  return Buffer.concat([header, sender, body]);
}

export function vapidHeader(endpoint, keys, subject, now = Date.now()) {
  const audience = new URL(endpoint).origin;
  const unsigned = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' +
    b64(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const signature = sign('sha256', Buffer.from(unsigned), { key: keys.key, dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + unsigned + '.' + b64(signature) + ', k=' + keys.publicKey;
}

// Only real push services, so a subscription can't make Bob post to an arbitrary address.
const pushHosts = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /^(?:[\w-]+\.)*push\.apple\.com$/, /^(?:[\w-]+\.)*notify\.windows\.com$/];

export function pushEndpoint(value) {
  let url;
  try { url = new URL(String(value ?? '')); } catch { return null; }
  if (String(value).length > 1024) return null;
  const testOrigin = process.env.BOB_PUSH_TEST_ORIGIN;
  if (testOrigin && url.origin === new URL(testOrigin).origin) return url.href;
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  return pushHosts.some(pattern => pattern.test(url.hostname)) ? url.href : null;
}

// Sends one message. Resolves to { status, ok, gone, retry, error }; never throws.
export async function sendPush(device, message, keys, { subject, topic, ttl = 24 * 3600, timeout = 15000 } = {}) {
  try {
    const body = encryptPayload(JSON.stringify(message), device.p256dh, device.auth);
    const headers = {
      Authorization: vapidHeader(device.endpoint, keys, subject), TTL: String(ttl), Urgency: 'high',
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
    };
    if (topic) headers.Topic = topic;
    const response = await fetch(device.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeout) });
    const status = response.status;
    const detail = status >= 300 ? (await response.text().catch(() => '')).slice(0, 200) : '';
    return { status, ok: status >= 200 && status < 300, gone: status === 404 || status === 410,
      retry: status === 429 || status >= 500, error: detail || undefined };
  } catch (error) {
    return { status: 0, ok: false, gone: false, retry: true, error: error.name === 'TimeoutError' ? 'timed out' : 'could not connect' };
  }
}
