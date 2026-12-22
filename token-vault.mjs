// Keeps Google sign-ins across restarts. Tokens are encrypted with AES-256-GCM before they
// reach SQLite. The key comes from BOB_SECRET, or a random key file created next to the database.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const tokenServices = ['google', 'calendar', 'mail', 'drive'];

export function vaultKey(dataDir) {
  const secret = process.env.BOB_SECRET?.trim();
  if (secret) return createHash('sha256').update(secret).digest();
  const file = dataDir + '/secret.key';
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
  return createHash('sha256').update(readFileSync(file, 'utf8').trim()).digest();
}

export function tokenVault(db, dataDir) {
  db.exec(`CREATE TABLE IF NOT EXISTS google_tokens (
    owner TEXT NOT NULL, service TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (owner, service))`);
  const { seal, open } = sealer(vaultKey(dataDir));
  return tokenStore(db, seal, open);
}

// AES-256-GCM sealing for any small secret kept in a person's database (sign-ins, email app passwords).
export function sealer(key) {
  const seal = value => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), body].map(part => part.toString('base64')).join('.');
  };
  const open = data => {
    const [iv, tag, body] = data.split('.').map(part => Buffer.from(part, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
  };
  return { seal, open };
}

function tokenStore(db, seal, open) {
  const signature = token => token ? token.value + ':' + token.expires + ':' + (token.refresh ? 1 : 0) + ':' + (token.email ?? '') : '';

  return {
    // Restores saved sign-ins into a session object.
    load(session) {
      session.vault = {};
      for (const row of db.prepare('SELECT service, data FROM google_tokens WHERE owner = ?').all(session.id)) {
        try {
          session[row.service] = open(row.data);
          session.vault[row.service] = signature(session[row.service]);
        } catch {
          db.prepare('DELETE FROM google_tokens WHERE owner = ? AND service = ?').run(session.id, row.service);
        }
      }
    },
    // Writes changed sign-ins and removes disconnected ones.
    sync(session) {
      session.vault ??= {};
      for (const service of tokenServices) {
        const token = session[service];
        const sig = signature(token);
        if (sig === (session.vault[service] ?? '')) continue;
        if (token && (token.refresh || token.expires > Date.now())) {
          db.prepare('INSERT INTO google_tokens VALUES (?, ?, ?) ON CONFLICT(owner, service) DO UPDATE SET data = excluded.data')
            .run(session.id, service, seal(token));
        } else db.prepare('DELETE FROM google_tokens WHERE owner = ? AND service = ?').run(session.id, service);
        session.vault[service] = sig;
      }
    },
  };
}
