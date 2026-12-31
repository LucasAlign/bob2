import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const phone = /^\+1\d{10}$/;
const sid = /^(SM|MM)[a-f0-9]{32}$/i;
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const xml = value => String(value).replace(/[<>&"']/g, char => ({ '<':'&lt;', '>':'&gt;', '&':'&amp;', '"':'&quot;', "'":'&apos;' }[char]));
export function twiml(message) {
  return '<?xml version="1.0" encoding="UTF-8"?><Response>' + (message ? '<Message>' + xml(message) + '</Message>' : '') + '</Response>';
}
export function smsConfig(env, origin) {
  if (env.BOB_SMS_PILOT !== '1') return null;
  const account = env.BOB_SMS_ACCOUNT_SID || '', secret = env.BOB_SMS_AUTH_TOKEN || '',
    to = env.BOB_SMS_NUMBER || '', from = env.BOB_SMS_TEST_PHONE || '', email = (env.BOB_SMS_OWNER_EMAIL || '').trim().toLowerCase();
  if (!/^AC[a-f0-9]{32}$/i.test(account) || secret.length < 20 || !phone.test(to) || !phone.test(from) || to === from || !email.includes('@')) return null;
  return { account, secret, to, from, email, url: origin + '/webhooks/sms', origin };
}
export function signedSms(body, signature, cfg) {
  const values = new URLSearchParams(body);
  if ([...values.keys()].some(key => values.getAll(key).length !== 1)) fail(400,'Ambiguous message.');
  const fields = Object.fromEntries(values);
  const canonical = cfg.url + [...values.keys()].sort().map(key => key + values.get(key)).join('');
  const expected = createHmac('sha1', cfg.secret).update(canonical).digest('base64');
  const actual = Buffer.from(signature || '');
  if (actual.length !== expected.length || !timingSafeEqual(actual, Buffer.from(expected))) fail(403,'Invalid signature.');
  if (fields.AccountSid !== cfg.account || fields.To !== cfg.to || fields.From !== cfg.from ||
      !sid.test(fields.MessageSid || '') || fields.NumMedia !== '0' || typeof fields.Body !== 'string' || fields.Body.length > 1600) return null;
  return { id: fields.MessageSid, body: fields.Body.trim(), optOut: fields.OptOutType || '' };
}
export function smsPilot(db, clock = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS sms_pilot (singleton INTEGER PRIMARY KEY CHECK(singleton=1), code TEXT, expires INTEGER, enabled INTEGER NOT NULL, binding TEXT);
  CREATE TABLE IF NOT EXISTS sms_pilot_seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL);`);
  const state = () => db.prepare('SELECT * FROM sms_pilot WHERE singleton=1').get();
  const binding = cfg => hash([cfg.account,cfg.from,cfg.to,cfg.email].join('|'));
  const live = cfg => state()?.binding === binding(cfg);
  const purge = () => db.prepare('DELETE FROM sms_pilot_seen WHERE at < ?').run(clock() - 7 * 86400000);
  return {
    cleanup:purge,
    status(cfg) { return { enabled:live(cfg) && !!state()?.enabled, pending:live(cfg) && !!state()?.code && state().expires > clock(), number:cfg.to }; },
    pair(cfg) {
      const code = randomBytes(8).toString('hex').toUpperCase();
      db.prepare('INSERT OR REPLACE INTO sms_pilot VALUES (1,?,?,0,?)').run(hash(code),clock()+600000,binding(cfg));
      return { code:'CONNECT '+code, number:cfg.to };
    },
    revoke() { db.exec('DELETE FROM sms_pilot;'); },
    receive(event,cfg) {
      if (!live(cfg)) return '';
      purge();
      const id=hash(event.id);
      if (db.prepare('SELECT 1 FROM sms_pilot_seen WHERE id=?').get(id)) return '';
      db.prepare('INSERT INTO sms_pilot_seen VALUES (?,?)').run(id,clock());
      const command=event.body.toUpperCase();
      if (event.optOut==='STOP' || /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT|REVOKE|OPTOUT)$/.test(command)) { this.revoke(); return ''; }
      if (db.prepare('SELECT COUNT(*) AS n FROM sms_pilot_seen WHERE at>=?').get(clock()-86400000).n > 50) return '';
      if (event.optOut) return ''; // Provider handles compliance responses; START alone never enables Bob.
      const row=state();
      if (!row.enabled) {
        if (row.code && row.expires > clock() && /^CONNECT [A-F0-9]{16}$/.test(command) && hash(command.slice(8))===row.code) {
          db.prepare('UPDATE sms_pilot SET code=NULL,expires=NULL,enabled=1 WHERE singleton=1').run();
          return 'Bob texting pilot connected. Text PING to test. Reply STOP to disconnect. Standard messaging rates may apply.';
        }
        return '';
      }
      if (command==='PING') return 'Bob is here!';
      if (command==='HELP') return 'Bob texting pilot. Text PING to test, STOP to disconnect. For assistant tasks: '+cfg.origin;
      return 'I received your text. This number is testing connectivity; for private data and assistant tasks, open '+cfg.origin;
    }
  };
}
