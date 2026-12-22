// Who may sign in to Bob. Bob is invite-only: a Google account gets in only if its email is on this list.
// People without a Google account can have a name and password instead, made by an admin.
//
// The list lives in its own small database (data/access.sqlite). It holds only emails or names,
// roles, dates and password hashes,
// never anyone's mail, files or memory: each person's own data stays in their own database.
//
// Admins can invite people, make someone else an admin, and remove access. People named in
// BOB_ADMIN_EMAILS (or, when that is not set, the plain emails in BOB_ALLOWED_EMAILS) are always admins;
// they can only be changed in the server's settings, so nobody can lock the owner out from the app.
// "@example.org" entries in BOB_ALLOWED_EMAILS still let a whole domain in, as before.

import { join } from 'node:path';

const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
export const normalEmail = value => typeof value === 'string' ? value.trim().toLowerCase().slice(0, 254) : '';
export const validEmail = value => emailPattern.test(value);

// A name someone signs in with, like "gary" or "mary jo". It never contains "@", so it can't be confused with an
// email, and capitals and extra spaces don't matter.
const namePattern = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N} .'-]{0,38}[\p{L}\p{M}\p{N}.])?$/u;
export const tidyName = value => typeof value === 'string' ? value.normalize('NFKC').replace(/’/g, "'").trim().replace(/\s+/g, ' ').slice(0, 100) : '';
export const normalName = value => tidyName(value).toLowerCase();

const parse = value => (value ?? '').split(',').map(normalEmail).filter(Boolean);

export function accessList({ dataDir, DatabaseSync, env = process.env }) {
  const db = new DatabaseSync(join(dataDir, 'access.sqlite'));
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS people (
      email TEXT PRIMARY KEY, admin INTEGER NOT NULL DEFAULT 0, invited_by TEXT, invited INTEGER NOT NULL,
      account TEXT, last_signin INTEGER
    );`);
  // Lists made before name-and-password logins existed. For those logins, `email` holds the sign-in name.
  const columns = new Set(db.prepare('PRAGMA table_info(people)').all().map(column => column.name));
  for (const column of ['name', 'password']) if (!columns.has(column)) db.exec('ALTER TABLE people ADD COLUMN ' + column + ' TEXT');

  const allowed = parse(env.BOB_ALLOWED_EMAILS);
  const domains = allowed.filter(entry => entry.startsWith('@') && entry.length > 2);
  const explicitAdmins = parse(env.BOB_ADMIN_EMAILS).filter(validEmail);
  const ownerAdmins = new Set(explicitAdmins.length ? explicitAdmins : allowed.filter(validEmail));
  // Everyone in the server settings is on the list from the start.
  const seed = db.prepare('INSERT INTO people (email, admin, invited_by, invited) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING');
  for (const email of new Set([...ownerAdmins, ...allowed.filter(validEmail)])) seed.run(email, ownerAdmins.has(email) ? 1 : 0, 'server settings', Date.now());

  const row = email => db.prepare('SELECT * FROM people WHERE email = ?').get(normalEmail(email));
  const domainOf = email => domains.find(domain => email.endsWith(domain)) ?? null;
  const isAdmin = email => ownerAdmins.has(normalEmail(email)) || row(email)?.admin === 1;

  return {
    // Bob only lets people in once somebody is set up to be in charge.
    configured: () => ownerAdmins.size > 0 || domains.length > 0 || db.prepare('SELECT 1 FROM people WHERE admin = 1 LIMIT 1').get() !== undefined,
    allows: email => Boolean(email) && (row(email) !== undefined || domainOf(normalEmail(email)) !== null),
    isAdmin,
    signedIn(email, account) {
      const found = row(email);
      if (found) db.prepare('UPDATE people SET account = ?, last_signin = ? WHERE email = ?').run(account, Date.now(), found.email);
      else if (domainOf(normalEmail(email))) {
        db.prepare('INSERT INTO people (email, admin, invited_by, invited, account, last_signin) VALUES (?, 0, ?, ?, ?, ?)')
          .run(normalEmail(email), 'domain ' + domainOf(normalEmail(email)), Date.now(), account, Date.now());
      }
    },
    people: () => db.prepare('SELECT email, admin, invited_by, invited, last_signin, name, password IS NOT NULL AS has_password FROM people ORDER BY admin DESC, email').all()
      .map(person => ({
        email: person.email, admin: ownerAdmins.has(person.email) || person.admin === 1, owner: ownerAdmins.has(person.email),
        name: person.name, password: person.has_password === 1,
        invitedBy: person.invited_by, invited: person.invited, lastSignIn: person.last_signin,
      })),
    domains: () => [...domains],
    invite(email, by, admin = false) {
      email = normalEmail(email);
      if (!validEmail(email)) throw Object.assign(new Error('That doesn’t look like an email address. Check it and try again.'), { status: 400 });
      if (row(email)) throw Object.assign(new Error(email + ' can already use Bob.'), { status: 409 });
      db.prepare('INSERT INTO people (email, admin, invited_by, invited) VALUES (?, ?, ?, ?)').run(email, admin ? 1 : 0, normalEmail(by), Date.now());
      return row(email);
    },
    // Makes a login for someone without a Google account.
    addLogin(name, hash, by) {
      const id = normalName(name);
      if (!namePattern.test(id)) throw Object.assign(new Error('Type a name using letters and numbers, like Gary. Don’t use an email address here.'), { status: 400 });
      if (row(id)) throw Object.assign(new Error('Someone called ' + tidyName(name) + ' can already use Bob. Pick another name, or give them a new password below.'), { status: 409 });
      db.prepare('INSERT INTO people (email, admin, invited_by, invited, name, password) VALUES (?, 0, ?, ?, ?, ?)').run(id, normalEmail(by), Date.now(), tidyName(name), hash);
    },
    passwordLogin(name) {
      const found = row(normalName(name));
      return found?.password ? { id: found.email, name: found.name, hash: found.password } : null;
    },
    // Returns the person's account key (if they ever signed in) so their old logins can be ended.
    setPassword(id, hash) {
      const found = row(id);
      if (!found?.password) throw Object.assign(new Error('That person doesn’t sign in with a password.'), { status: 404 });
      db.prepare('UPDATE people SET password = ? WHERE email = ?').run(hash, found.email);
      return found.account;
    },
    setAdmin(email, admin, by) {
      const found = row(email);
      if (!found) throw Object.assign(new Error('That person isn’t on the list.'), { status: 404 });
      if (ownerAdmins.has(found.email)) throw Object.assign(new Error('This person is in charge of Bob in the server settings, so they always stay in charge.'), { status: 400 });
      if (found.password) throw Object.assign(new Error('Only people who sign in with Google can be admins.'), { status: 400 });
      if (!admin && found.email === normalEmail(by)) throw Object.assign(new Error('You can’t take away your own admin rights. Ask another admin.'), { status: 400 });
      db.prepare('UPDATE people SET admin = ? WHERE email = ?').run(admin ? 1 : 0, found.email);
    },
    // Returns the removed person's account key (if they ever signed in) so their logins can be ended.
    remove(email, by) {
      const found = row(email);
      if (!found) throw Object.assign(new Error('That person isn’t on the list.'), { status: 404 });
      if (ownerAdmins.has(found.email)) throw Object.assign(new Error('This person is in charge of Bob in the server settings. They can only be removed there.'), { status: 400 });
      if (found.email === normalEmail(by)) throw Object.assign(new Error('You can’t remove yourself. Ask another admin.'), { status: 400 });
      if (domainOf(found.email)) throw Object.assign(new Error('Everyone at ' + domainOf(found.email) + ' is let in by the server settings. Change BOB_ALLOWED_EMAILS to remove them.'), { status: 400 });
      db.prepare('DELETE FROM people WHERE email = ?').run(found.email);
      return found.account;
    },
  };
}
