import { createPrivateKey, createPublicKey, sign, verify, randomUUID } from 'node:crypto';

export const fault = (status, code, message) => Object.assign(new Error(message), { status, code });
const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const dec = value => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9._:@-]{1,160}$/.test(value);
export const ownerKey = ({ tenant, sub }) => JSON.stringify([tenant, sub]);

// A server-to-server assertion, not a Collab browser session or an API key.
// No caller-controlled issuer, audience, key URL, or algorithm is accepted.
export function assertionVerifier(publicKey, { clock = Date.now, issuer = 'collab', audience = 'bob', tenants = ['sbra'] } = {}) {
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Bob requires an Ed25519 Collab public key.');
  return (authorization, kind = 'member') => {
    const reject = () => { throw fault(401, 'UNAUTHENTICATED', 'A valid Collab server assertion is required.'); };
    if (typeof authorization !== 'string' || authorization.length > 10000 || !authorization.startsWith('Bearer ')) return reject();
    const token = authorization.slice(7);
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return reject();
    let header, payload;
    try {
      header = dec(parts[0]); payload = dec(parts[1]);
      if (header?.alg !== 'EdDSA' || header.typ !== 'JWT' || !verify(null, Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'))) return reject();
    } catch { return reject(); }
    const now = Math.floor(clock() / 1000);
    if (payload?.iss !== issuer || payload?.aud !== audience || payload.kind !== kind || !validId(payload.sub) || !validId(payload.tenant) ||
        !tenants.includes(payload.tenant) || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) ||
        payload.exp <= now || payload.iat > now + 15 || payload.exp <= payload.iat || payload.exp - payload.iat > 300 ||
        (payload.nbf !== undefined && (!Number.isSafeInteger(payload.nbf) || payload.nbf > now))) return reject();
    if (kind === 'service' && payload.scope !== 'entitlements:write') return reject();
    return { sub: payload.sub, tenant: payload.tenant, kind };
  };
}

// Used by the Collab-server adapter and integration tests. Never deploy the
// signing key to a browser or to Bob. Only Collab holds the private key.
export function mintAssertion(privateKey, { sub, tenant = 'sbra', kind = 'member', scope, clock = Date.now } = {}) {
  if (!validId(sub) || !validId(tenant) || !['member','service'].includes(kind)) throw new Error('Invalid assertion subject.');
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 private key.');
  const iat = Math.floor(clock() / 1000);
  const payload = { iss: 'collab', aud: 'bob', sub, tenant, kind, iat, exp: iat + 120, jti: randomUUID(), ...(scope ? { scope } : {}) };
  const unsigned = enc({ alg: 'EdDSA', typ: 'JWT' }) + '.' + enc(payload);
  return unsigned + '.' + sign(null, Buffer.from(unsigned), key).toString('base64url');
}

export function personID(value) {
  if (!validId(value)) throw fault(400, 'INVALID_ID', 'Invalid canonical person ID.');
  return value;
}

