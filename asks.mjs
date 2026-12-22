// What people ask Bob and how it went, so the person in charge can see what to add next.
//
// Each person's requests stay in their own database. Admins read them through /admin/requests; nobody else can.
// Kept: the request as typed or spoken, with secrets hidden, and how it turned out. Never kept: Bob's answers,
// photos, what emails, files, or calendars say, or answers to Bob's questions (such as the text of an email).
// Everyone is told on their home screen, and each request is deleted after 30 days.

export const keepDays = 30;
const keepRows = 2000; // Per person, so a stuck page can't fill the database.
const outcomes = ['answered', 'cant', 'lost', 'nothing', 'setup', 'unsure', 'failed'];
const day = 86400000;

const secretWords = 'pass ?(?:word|code|phrase)s?|p\\.?i\\.?n\\.?|(?:security|verification|access|login|sign-?in|gate|alarm|door|bank|debit|credit) (?:code|number)|cvv|cvc|combination|code';
const numberWords = 'account|acct|routing|card|social(?: security)?|ssn|medicare|medicaid|policy|member|licen[cs]e|passport';
const plainWords = 'not|wrong|incorrect|expired|expiring|lost|missing|gone|broken|locked|old|being|asking|required|needed|for|on|in|too|the|a|an|my';

// Best effort: hides what looks like a password, code, card, account, or phone number, or email address.
export function hideSecrets(value) {
  return value
    // "My password is Fluffy22" hides everything up to the end of that sentence, but "my password is not working" stays.
    .replace(new RegExp('\\b(' + secretWords + ')\\b([^.!?\\n]{0,40}?(?:\\s(?:is|was|to|as)\\s+|\\s*[:=]\\s*))(?!(?:' + plainWords + ')\\b)(?:[^.!?\\n]|[.!?](?=\\S))+', 'gi'), '$1$2[hidden]')
    .replace(new RegExp('\\b(' + secretWords + ')(\\s+)(?=\\S*\\d)\\S+', 'gi'), '$1$2[hidden]')
    // Links keep the page but lose anything after it, which can hold sign-in keys.
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1')
    .replace(/[\w.!#$%&'*+/=?^{}|~-]+@[\w-]+(?:\.[\w-]+)+/g, '[email address]')
    .replace(new RegExp('\\b((?:' + numberWords + ')\\b[^.!?\\n\\d]{0,30})[A-Z]{0,3}(?!(?:19|20)\\d\\d\\b)\\d(?:[ -]?[\\dA-Z]*\\d){3,}', 'gi'), '$1[number]')
    // Seven or more digits, however they are spaced. Dates such as 2026-12-24 stay.
    .replace(/\(?\+?\d(?:[ ().-]{0,2}\d){6,}/g, run => /^\d{4}-\d{2}-\d{2}(?: \d{1,2})?$/.test(run) ? run : '[number]');
}

const tidy = (value, limit) => typeof value === 'string' ? hideSecrets(value.slice(0, 4000)).replace(/\s+/g, ' ').trim().slice(0, limit) : '';
const idPattern = /^[a-f0-9-]{36}$/;

export function askLog(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS asks (
    id TEXT PRIMARY KEY, created INTEGER NOT NULL, text TEXT NOT NULL, photo INTEGER NOT NULL, outcome TEXT, missing TEXT, run TEXT
  )`);
  const told = () => db.prepare("SELECT 1 FROM profile WHERE key = 'asks-told'").get() !== undefined;
  const cleanup = (now = Date.now()) => db.prepare('DELETE FROM asks WHERE created < ?').run(now - keepDays * day);
  return {
    cleanup,
    told,
    tell() { db.prepare("INSERT OR REPLACE INTO profile VALUES ('asks-told', ?)").run(String(Date.now())); },
    start({ id, text, photo }, now = Date.now()) {
      const words = tidy(text, 500);
      if (!idPattern.test(id ?? '') || !words) return false;
      db.prepare('INSERT OR IGNORE INTO asks (id, created, text, photo) VALUES (?, ?, ?, ?)').run(id, now, words, photo === true ? 1 : 0);
      db.prepare('DELETE FROM asks WHERE id NOT IN (SELECT id FROM asks ORDER BY created DESC LIMIT ?)').run(keepRows);
      return true;
    },
    finish({ id, outcome, missing, run }) {
      if (!idPattern.test(id ?? '') || !outcomes.includes(outcome)) return false;
      return db.prepare('UPDATE asks SET outcome = ?, missing = ?, run = ? WHERE id = ? AND outcome IS NULL')
        .run(outcome, tidy(missing, 80) || null, idPattern.test(run ?? '') ? run : null, id).changes > 0;
    },
    // Newest first. A thumbs down on Bob's answer counts as it not going well.
    list(now = Date.now()) {
      cleanup(now);
      return db.prepare(`SELECT asks.created, asks.text, asks.photo, asks.outcome, asks.missing, agent_runs.outcome AS rated
        FROM asks LEFT JOIN agent_runs ON agent_runs.id = asks.run ORDER BY asks.created DESC`).all()
        .map(row => ({ created: row.created, text: row.text, photo: row.photo === 1, missing: row.missing,
          outcome: row.outcome === 'answered' && row.rated === 'down' ? 'disliked' : row.outcome ?? (now - row.created < 5 * 60000 ? 'working' : 'stopped') }));
    },
    clear: () => db.prepare('DELETE FROM asks').run(),
  };
}
