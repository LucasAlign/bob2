const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error('Bob needs Node.js 22.13 or later. This is Node.js ' + process.versions.node + '.');
  process.exit(1);
}
// Loaded after the version check so older Node versions get a clear message.
const { DatabaseSync } = await import('node:sqlite');
import { createServer } from 'node:http';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { authorizationUrl, exchangeCode, signedInPerson, refreshAccess, readMessage, modifyMessage, sendDraft, emailAddress, availability, calendarBrief, googleConfigured, saveDraft, searchDrive, searchMail, writeCalendarEvent, eventsStarting, unreadMail } from './google.mjs';
import { interpretWithModel, modelConfigured } from './model.mjs';
import { aiProvider } from './ai.mjs';
import { prepareRegistration, previewPublicPage } from './browser-use.mjs';
import { fetchPublicPage, publicPageUrl } from './public-page.mjs';
import { workspaces } from './workspace.mjs';
import { grantJobs } from './grant-jobs.mjs';
import { runAgent } from './agent.mjs';
import { readLinks } from './links.mjs';
import { demoFiles, demoMail } from './demo-data.mjs';
import { gmailQuery, rankResults } from './public/find-query.js';
import { sealer, tokenServices, tokenVault, vaultKey } from './token-vault.mjs';
import { helperAnswer, helperProblem, outlookHelperVersion, outlookPc, outlookPcBox, plainProblem, readOnlyMessage } from './outlook-pc.mjs';
import { guessProvider, imapProviders, imapSettings, mailAccounts, mailbox, microsoftAuthorizationUrl, microsoftConfigured, microsoftExchange, parseLinkedId, planFromQuery, verifyImap } from './mail-accounts.mjs';
import { accountStore } from './accounts.mjs';
import { accessList, normalEmail, normalName } from './access.mjs';
import { easyPassword, guessLimit, hashPassword, longestPassword, passwordMatches, shortestPassword } from './passwords.mjs';
import { companionStore, topics } from './companion.mjs';
import { checkinStore, zonedTime } from './checkins.mjs';
import { deliveryStore } from './delivery.mjs';
import { alertStore, eventLead } from './alerts.mjs';
import { triageStore } from './triage.mjs';
import { vapidKeys } from './push.mjs';
import { categoryFor, outcomeScores } from './router.mjs';
import { backupTarget, missingProductionSecrets, restoreIfEmpty, snapshotter } from './backup.mjs';

const origin = new URL(process.env.BOB_ORIGIN ?? 'http://localhost:3210').origin;
const host = process.env.BOB_HOST ?? '127.0.0.1';
const port = Number(process.env.BOB_PORT ?? 3210);
const localOnly = ['127.0.0.1', '::1', 'localhost'].includes(host);
if (!localOnly && !origin.startsWith('https:')) throw new Error('Non-loopback hosting requires an HTTPS origin.');

const dataDir = process.env.BOB_DATA ?? 'data';
mkdirSync(dataDir, { recursive: true });

// Published on Replit, the data folder starts empty after every publish. The two keys must come from
// secrets, and the databases come back from Object Storage (see backup.mjs).
const missingSecrets = missingProductionSecrets();
if (missingSecrets.length) {
  console.error('Bob will not start without these secrets: ' + missingSecrets.join(' and ') +
    '. Add them in Replit Secrets (see "Keep your data when you publish" in the README).');
  process.exit(1);
}
let backups = null;
try {
  backups = await backupTarget();
  const restore = await restoreIfEmpty({ dataDir, target: backups });
  if (backups) console.log(restore.restored ? 'Backups: restored ' + restore.files + ' database(s) saved ' + restore.saved + '.' : 'Backups: ' + restore.reason + '.');
} catch (error) {
  // Starting empty here could later replace a good snapshot with an empty one, so stop instead.
  console.error('Bob could not reach its backups, so it did not start: ' + error.message);
  process.exit(1);
}
const schema = `
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS paired_devices (
    token_hash TEXT PRIMARY KEY, session TEXT NOT NULL, name TEXT NOT NULL, version INTEGER, paired INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL,
    mode TEXT NOT NULL, status TEXT NOT NULL, draftId TEXT, created TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS demo_drafts (id TEXT PRIMARY KEY, subject TEXT NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS demo_events (owner TEXT NOT NULL, id TEXT NOT NULL, event TEXT NOT NULL, PRIMARY KEY (owner, id));
  CREATE TABLE IF NOT EXISTS agent_runs (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, category TEXT NOT NULL, tier TEXT NOT NULL, model TEXT NOT NULL,
    steps INTEGER NOT NULL, ms INTEGER NOT NULL, score REAL, outcome TEXT, created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS agent_runs_owner ON agent_runs (owner, category, created);
  CREATE TABLE IF NOT EXISTS logins (id TEXT PRIMARY KEY, created INTEGER NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;
const secrets = sealer(vaultKey(dataDir));
// One database per person. See accounts.mjs.
const accounts = accountStore({
  dataDir,
  secret: vaultKey(dataDir),
  DatabaseSync,
  setup: database => {
    database.exec(schema);
    return { vault: tokenVault(database, dataDir), workspace: workspaces(database), jobs: grantJobs(database), companion: companionStore(database), checkins: checkinStore(database), delivery: deliveryStore(database), alerts: alertStore(database), triage: triageStore(database), mail: mailAccounts(database, secrets) };
  },
});
accounts.openAll();
const db = accounts.scoped('db');
const vault = accounts.scoped('vault');
const workspace = (...args) => accounts.current().workspace(...args);
const jobs = accounts.scoped('jobs');
const companion = accounts.scoped('companion');
const checkins = accounts.scoped('checkins');
const delivery = accounts.scoped('delivery');
const alerts = accounts.scoped('alerts');
const triage = accounts.scoped('triage');
const linkedMail = accounts.scoped('mail');

// Non-Gmail mailboxes (Outlook, Yahoo, iCloud, AOL, other) for the current person. See mail-accounts.mjs.
const saveLinked = account => linkedMail.save(account.provider, account.email, account.secret, account.id);
const boxFor = account => {
  if (account.provider !== outlookPc) return mailbox(account, saveLinked);
  const session = browser();
  return outlookPcBox(account, (action, mail) => askHelper(session, action, mail));
};
// Mailboxes Bob can write from. Outlook on the person's computer is read only.
const writableMail = () => linkedMail.list().filter(account => account.provider !== outlookPc);
// What to tell the person about mailboxes Bob could not read (or not completely).
const mailTrouble = (results, verb) => {
  const failed = results.filter(result => result.failed).map(result => result.failed);
  return [failed.length && verb(failed.join(' and ')), ...results.map(result => result.note)].filter(Boolean).join(' ');
};
const searchBox = ({ account, box }, plan) => box.search(plan).then(items => ({ items, note: items.note }),
  error => ({ items: [], ...(error.plain ? { note: error.message } : { failed: account.email }) }));
const linkedBoxes = () => linkedMail.list().map(account => ({ account, box: boxFor(account) }));
function linkedBox(id) {
  const parsed = parseLinkedId(id);
  const account = parsed && linkedMail.get(parsed.account);
  if (!account) throw problem(404, 'That email account is no longer connected.');
  return { ...parsed, account, box: boxFor(account) };
}
const mailError = (error, fallback) => error.plain ? error : problem(error.status === 401 ? 401 : error.status === 409 ? 409 : 502,
  error.status === 401 ? 'Your email account needs to be connected again in Connections.' : error.status === 409 ? error.message : fallback);
setInterval(() => {
  for (const account of accounts.all()) {
    accounts.run(account, () => {
      try { account.jobs.tick(); } catch (error) { console.error('Grant queue:', error.message); }
    });
  }
}, 2000).unref();

// Reminders are delivered by the server (Web Push), so they arrive with every Bob tab closed.
const pushKeys = vapidKeys(dataDir);
const pushSubject = process.env.BOB_PUSH_CONTACT?.trim() || (origin.startsWith('https:') ? origin : 'mailto:bob@localhost');
const pushOptions = { keys: pushKeys, subject: pushSubject,
  ...(process.env.BOB_PUSH_RETRY_MS ? { retryMs: [Number(process.env.BOB_PUSH_RETRY_MS)] } : {}) };
let delivering = false;
async function deliverReminders() {
  if (delivering) return;
  delivering = true;
  try {
    for (const account of accounts.all()) {
      await accounts.run(account, async () => {
        try { await account.delivery.tick({ checkins: account.checkins, followUps: account.alerts.on('checkin'), ...pushOptions }); }
        catch (error) { console.error('Reminder delivery:', error.message); }
      });
    }
  } finally { delivering = false; }
}
setInterval(deliverReminders, Number(process.env.BOB_REMINDER_TICK_MS) || 15000).unref();
setTimeout(deliverReminders, 1000).unref();

// Mailboxes Bob can sort without a computer being on. Outlook on the person's own PC isn't included.
function mailSources(session, demo = false) {
  const sources = [];
  if (activeToken(session.mail)) {
    const token = session.mail.value;
    sources.push({ source: 'gmail', label: 'Gmail', unread: (known, limit) => unreadMail(token, known, limit).catch(error => {
      if (error.status === 401) clearToken(session, token);
      throw error;
    }) });
  }
  for (const { account, box } of linkedBoxes()) {
    if (account.provider === outlookPc) continue;
    sources.push({ source: account.id, label: account.email, async unread(known, limit) {
      const items = (await box.search({ inbox: true })).filter(item => item.unread && item.date > Date.now() - 2 * 86400000 && !known(item.id));
      return Promise.all(items.slice(0, limit).map(async item => ({ ...await box.read(parseLinkedId(item.id).ref), id: item.id })));
    } });
  }
  if (demo && !sources.length) sources.push({ source: 'demo', label: 'Sample email', unread: async (known, limit) =>
    [...demoMailbox(session).values()].filter(message => message.inInbox && message.unread && !known(message.id)).slice(0, limit) });
  return sources;
}

// One sorting pass at a time per person, whether Bob or the person started it.
function sortMail(session, demo) {
  session.sorting ??= triage.run(mailSources(session, demo), { facts: companion.memories().map(row => row.text) })
    .finally(() => { session.sorting = null; });
  return session.sorting;
}

// Every couple of minutes, for people with notifications on: sort new email, then send what matters.
const googleSignins = session => ['google', 'mail', 'calendar'].filter(service => session[service]?.refresh);
async function checkAlerts(account) {
  if (!account.delivery.devices().length) return;
  const session = sessionFor(account);
  const send = (message, { ttl }) => delivery.send(message, { ...pushOptions, ttl });
  const before = googleSignins(session);
  await refreshTokens(session);
  try {
    // Without this, alerts would just quietly stop when Google asks for a new sign-in.
    if (before.some(service => !session[service])) {
      await send({ title: '🔌 Bob lost touch with Google', body: 'Tap to connect Google again, so Bob can keep watching your email and calendar.', tag: 'bob-google', url: '/#connections' }, { ttl: 86400 });
    }
    if (alerts.on('email') || alerts.on('roundup')) {
      await sortMail(session);
      await alerts.email(triage, send);
    }
    const calendar = activeToken(session.calendar) ? session.calendar : activeToken(session.google) ? session.google : null;
    if (calendar && alerts.on('calendar')) await alerts.calendar(await eventsStarting(calendar.value, Date.now(), Date.now() + eventLead + 2 * 60000), send);
  } finally { vault.sync(session); }
}
let checkingAlerts = false;
setInterval(async () => {
  if (checkingAlerts) return;
  checkingAlerts = true;
  try {
    for (const account of accounts.all()) {
      await accounts.run(account, () => checkAlerts(account)).catch(error => console.error('Alerts:', error.message));
    }
  } finally { checkingAlerts = false; }
}, Number(process.env.BOB_ALERT_TICK_MS) || 120000).unref();

// Sign in with Google is required whenever Google is set up. Without Google (local demo), each browser
// gets its own private guest account instead. Bob is invite-only: see access.mjs for who may sign in.
const signInRequired = googleConfigured;
const access = accessList({ dataDir, DatabaseSync });

// Snapshot every few minutes, and once more when Bob is stopped (publishing stops the old copy).
if (backups) {
  const snapshots = snapshotter({ dataDir, target: backups, DatabaseSync });
  snapshots.every(Number(process.env.BOB_BACKUP_EVERY_MS) || 5 * 60 * 1000);
  setTimeout(() => snapshots.run().catch(error => console.error('Backup:', error.message)), 2000).unref();
  let stopping = false;
  const stop = async signal => {
    if (stopping) return;
    stopping = true;
    try {
      const result = await Promise.race([snapshots.run(), new Promise((_, fail) => setTimeout(() => fail(new Error('timed out')), 8000))]);
      console.log('Backups: saved ' + result.files + ' database(s) before stopping (' + signal + ').');
    } catch (error) { console.error('Backup before stopping failed:', error.message); }
    process.exit(0);
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}
const loginDays = 30;
const pendingSignins = new Map();
const guesses = guessLimit();
let checkingPasswords = 0;

const files = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['public/style.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['public/favicon.svg', 'image/svg+xml']],
  ['/signin.css', ['public/signin.css', 'text/css; charset=utf-8']],
  ['/signin.js', ['public/signin.js', 'text/javascript; charset=utf-8']],
  ['/admin', ['public/admin.html', 'text/html; charset=utf-8']],
  ['/admin.css', ['public/admin.css', 'text/css; charset=utf-8']],
  ['/admin.js', ['public/admin.js', 'text/javascript; charset=utf-8']],
  ['/favicon.ico', ['public/favicon.svg', 'image/svg+xml']],
  ['/black-walnut.jpg', ['public/black-walnut.jpg', 'image/jpeg']],
  ['/black-leather.jpg', ['public/black-leather.jpg', 'image/jpeg']],
  ['/polished-chrome.jpg', ['public/polished-chrome.jpg', 'image/jpeg']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/everyday.js', ['public/everyday.js', 'text/javascript; charset=utf-8']],
  ['/chat-layout.js', ['public/chat-layout.js', 'text/javascript; charset=utf-8']],
  ['/recent.js', ['public/recent.js', 'text/javascript; charset=utf-8']],
  ['/grants.js', ['public/grants.js', 'text/javascript; charset=utf-8']],
  ['/grant-application-store.js', ['public/grant-application-store.js', 'text/javascript; charset=utf-8']],
  ['/grant-tracker.js', ['public/grant-tracker.js', 'text/javascript; charset=utf-8']],
  ['/grant-sources.js', ['public/grant-sources.js', 'text/javascript; charset=utf-8']],
  ['/grant-document.js', ['public/grant-document.js', 'text/javascript; charset=utf-8']],
  ['/vendor/fflate.js', ['node_modules/fflate/esm/browser.js', 'text/javascript; charset=utf-8']],
  ['/vendor/pdf.mjs', ['node_modules/pdfjs-dist/build/pdf.min.mjs', 'text/javascript; charset=utf-8']],
  ['/vendor/pdf.worker.mjs', ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'text/javascript; charset=utf-8']],
  ['/live-grants.js', ['public/live-grants.js', 'text/javascript; charset=utf-8']],
  ['/extension/grant-matching.js', ['extension/grant-matching.js', 'text/javascript; charset=utf-8']],
  ['/home.js', ['public/home.js', 'text/javascript; charset=utf-8']],
  ['/productivity.js', ['public/productivity.js', 'text/javascript; charset=utf-8']],
  ['/productivity-store.js', ['public/productivity-store.js', 'text/javascript; charset=utf-8']],
  ['/workspace-data.js', ['public/workspace-data.js', 'text/javascript; charset=utf-8']],
  ['/workspace-ui.js', ['public/workspace-ui.js', 'text/javascript; charset=utf-8']],
  ['/work-library.js', ['public/work-library.js', 'text/javascript; charset=utf-8']],
  ['/grant-job-data.js', ['public/grant-job-data.js', 'text/javascript; charset=utf-8']],
  ['/grant-jobs-ui.js', ['public/grant-jobs-ui.js', 'text/javascript; charset=utf-8']],
  ['/memory.js', ['public/memory.js', 'text/javascript; charset=utf-8']],
  ['/find-query.js', ['public/find-query.js', 'text/javascript; charset=utf-8']],
  ['/find.js', ['public/find.js', 'text/javascript; charset=utf-8']],
  ['/conversation.js', ['public/conversation.js', 'text/javascript; charset=utf-8']],
  ['/helper.js', ['public/helper.js', 'text/javascript; charset=utf-8']],
  ['/topics.js', ['public/topics.js', 'text/javascript; charset=utf-8']],
  ['/checkins.js', ['public/checkins.js', 'text/javascript; charset=utf-8']],
  ['/photo.js', ['public/photo.js', 'text/javascript; charset=utf-8']],
  ['/push.js', ['public/push.js', 'text/javascript; charset=utf-8']],
  ['/alerts-ui.js', ['public/alerts-ui.js', 'text/javascript; charset=utf-8']],
  ['/sw.js', ['public/sw.js', 'text/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['public/manifest.webmanifest', 'application/manifest+json']],
  ['/icon-192.png', ['public/icon-192.png', 'image/png']],
  ['/icon-512.png', ['public/icon-512.png', 'image/png']],
  ['/apple-touch-icon.png', ['public/icon-192.png', 'image/png']],
  ['/other-email.js', ['public/other-email.js', 'text/javascript; charset=utf-8']],
  ['/BobCompanion.ps1', ['companion/BobCompanion.ps1', 'application/octet-stream']],
]);
const browsers = new Map();
const devices = new Map();
const codes = new Map();
const minutes = 60000;
const recentModelRequests = [];
let activeBrowserRuns = 0;
const random = (bytes = 32) => randomBytes(bytes).toString('hex');
// A helper busy with a job can't check in, so it still counts as connected until that job runs out of time.
const online = session => session.device && (Date.now() - session.device.seen < 15000 ||
  [...session.jobs.values()].some(job => job.taken && !job.result && job.deadline > Date.now()));

// Asks the helper for something in Outlook on the computer and waits for the answer.
// The job is dropped as soon as it is answered, so email text isn't kept here.
async function askHelper(session, action, mail) {
  if (!online(session)) throw plainProblem('Your computer is off or the Bob helper is closed, so I couldn’t look in Outlook there.');
  if (!(session.device.version >= outlookHelperVersion)) throw plainProblem(helperTooOld);
  const id = randomUUID();
  const wait = 75000;
  let timer;
  try {
    const result = await new Promise(resolve => {
      session.jobs.set(id, { id, action, mail, deadline: Date.now() + wait, finish: resolve });
      timer = setTimeout(() => resolve({ error: helperProblem() }), wait);
    });
    if (result.error) throw plainProblem(result.error);
    return result;
  } finally {
    clearTimeout(timer);
    session.jobs.delete(id);
  }
}
const helperTooOld = 'The Bob helper on your computer needs an update. Press “Set up my computer” in Connections there and open the new file.';
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const problem = (status, message) => Object.assign(new Error(message), { status });
const colors = new Set(['grape', 'mint', 'sky', 'amber', 'rose']);

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function calendarZone(value) {
  const zone = text(value, 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); }
  catch { throw problem(400, 'The browser timezone could not be read.'); }
  return zone;
}

function calendarEvent(input) {
  const title = text(input.title, 180);
  if (!title) throw problem(400, 'Enter an event title.');
  const id = text(input.id, 1024);
  const version = text(input.version, 256);
  if (/[\r\n]/.test(version)) throw problem(400, 'Invalid event version.');
  const event = { id, version, title, notes: text(input.notes, 4000), location: text(input.location, 300),
    color: colors.has(input.color) ? input.color : undefined };
  if (input.date) {
    if (!validDate(input.date) || !validDate(input.endDate) || input.endDate <= input.date) {
      throw problem(400, 'The end date must follow the start date.');
    }
    return { ...event, date: input.date, endDate: input.endDate };
  }
  const start = Date.parse(input.dateTime);
  const end = Date.parse(input.endDateTime);
  if (typeof input.dateTime !== 'string' || typeof input.endDateTime !== 'string' ||
      !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw problem(400, 'The end time must follow the start time.');
  }
  return { ...event, dateTime: new Date(start).toISOString(), endDateTime: new Date(end).toISOString() };
}

function demoEvents(owner) {
  return db.prepare("SELECT event FROM demo_events WHERE owner = ? AND id NOT GLOB 'sample-*'")
    .all(owner).map(row => JSON.parse(row.event));
}

function saveDemoEvent(owner, event) {
  const id = event.id || randomUUID();
  const previous = db.prepare('SELECT event FROM demo_events WHERE owner = ? AND id = ?').get(owner, id);
  if (event.id && (!previous || id.startsWith('sample-'))) throw problem(404, 'Event not found.');
  if (previous && JSON.parse(previous.event).version !== event.version) throw problem(409, 'The event changed. Refresh and try again.');
  const saved = { ...event, id, version: randomUUID(), color: event.color || 'grape', editable: true };
  db.prepare('INSERT INTO demo_events VALUES (?, ?, ?) ON CONFLICT(owner, id) DO UPDATE SET event = excluded.event')
    .run(owner, id, JSON.stringify(saved));
  return saved;
}

function findPlan(input) {
  const plan = input?.plan ?? {};
  const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  return {
    terms: (Array.isArray(plan.terms) ? plan.terms : []).slice(0, 6).map(term => text(term, 60)).filter(Boolean),
    kinds: (Array.isArray(plan.kinds) ? plan.kinds : []).filter(kind => ['document', 'spreadsheet', 'photo', 'presentation'].includes(kind)),
    person: text(plan.person, 80), sentByMe: plan.sentByMe === true,
    source: ['any', 'email', 'drive'].includes(plan.source) ? plan.source : 'any',
    since: iso(plan.since), until: iso(plan.until),
  };
}

// Starts a PC search. Returns a job to wait on, demo results, or that no PC is paired.
function findFiles(session, input, queue) {
  const plan = findPlan(input);
  if (online(session)) {
    const version = session.device.version;
    if (version >= 4) {
      return { id: queue({ action: 'search', terms: plan.terms, kinds: plan.kinds, since: plan.since, until: plan.until, device: session.device }) };
    }
    const keyword = plan.terms[0] || plan.kinds[0] || '';
    if (!keyword) return { connected: true, outdated: true };
    return { id: queue({ keyword, action: 'find', recent: null, device: session.device }), outdated: true };
  }
  if (input.demo !== true) return { connected: false };
  const files = rankResults(demoFiles().map(file => ({ ...file, source: 'file', title: file.name, detail: file.folder, date: Date.parse(file.modified) })), plan)
    .slice(0, 8).map(({ id, name, folder, modified, preview }) => ({ id, name, folder, modified, preview }));
  return { demo: true, files };
}

function demoMailbox(session) {
  session.demoMail ??= new Map(demoMail().map(message => [message.id, message]));
  return session.demoMail;
}

// Demo mode: Bob's agent looks through the sample emails the same way it would search Gmail.
function demoMailSearch(session, query, inbox = false) {
  const words = query.toLowerCase().replace(/\b(?:from|to|subject|in|is|label):/g, ' ').split(/[^a-z0-9$@.]+/).filter(word => word.length > 1);
  return [...demoMailbox(session).values()]
    .filter(message => inbox ? message.inInbox && (message.unread || message.starred) :
      !words.length || words.some(word => (message.subject + ' ' + message.from + ' ' + message.to + ' ' + message.body).toLowerCase().includes(word)))
    .sort((a, b) => b.date - a.date).slice(0, 8)
    .map(({ id, subject, from, date, snippet, unread, starred }) => ({ id, title: subject, detail: from, date, snippet, unread, starred }));
}

async function findOnline(session, input) {
  const plan = findPlan(input);
  const query = gmailQuery(plan);
  const demo = input.demo === true;
  const sources = {};
  const tasks = [];
  const linked = plan.source !== 'drive' ? linkedBoxes() : [];
  const linkedResults = linked.map(row => searchBox(row, plan));
  if (plan.source !== 'drive') {
    tasks.push((async () => {
      if (activeToken(session.mail)) {
        try { sources.mail = { connected: true, items: await searchMail(session.mail.value, query || 'in:inbox') }; }
        catch (error) {
          if (error.status === 401) clearToken(session, session.mail.value);
          sources.mail = { connected: error.status !== 401, error: 'Bob could not read Gmail just now.' };
        }
      } else if (demo) {
        const items = [...demoMailbox(session).values()].map(message => ({ ...message, title: message.subject, detail: message.from + ' ' + message.to,
          source: 'email' }));
        sources.mail = { connected: true, demo: true, items: rankResults(items, { ...plan, source: 'email' }).slice(0, 8)
          .map(({ id, threadId, subject, from, date, snippet, unread, starred, url }) => ({ id, threadId, title: subject, detail: from, date, snippet, unread, starred, url })) };
      } else sources.mail = { connected: false };
    })());
  }
  if (plan.source !== 'email') {
    tasks.push((async () => {
      if (!activeToken(session.drive)) { sources.drive = { connected: false }; return; }
      try { sources.drive = { connected: true, items: await searchDrive(session.drive.value, plan.terms.join(' '), plan) }; }
      catch (error) {
        if (error.status === 401) clearToken(session, session.drive.value);
        sources.drive = { connected: error.status !== 401, error: 'Bob could not read Google Drive just now.' };
      }
    })());
  }
  await Promise.all(tasks);
  if (linked.length) {
    const results = await Promise.all(linkedResults);
    const gmail = sources.mail?.connected && !sources.mail.demo ? sources.mail.items ?? [] : [];
    const items = [...gmail, ...results.flatMap(result => result.items)].sort((a, b) => (b.date || 0) - (a.date || 0)).slice(0, 10);
    const error = [!sources.mail?.demo && sources.mail?.error, mailTrouble(results, names => 'Bob could not read ' + names + ' just now.')].filter(Boolean).join(' ');
    sources.mail = { connected: true, items, ...(error ? { error } : {}) };
  }
  return { sources, query };
}

async function mailMessage(session, input) {
  if (parseLinkedId(input.id)) {
    const { ref, box } = linkedBox(input.id);
    try {
      const message = await box.read(ref);
      return { ...message, address: emailAddress(message.from) };
    } catch (error) { throw mailError(error, 'Bob could not open that email. Try again.'); }
  }
  const id = text(input.id, 64);
  if (!/^[\w-]+$/.test(id)) throw problem(400, 'Choose an email.');
  if (!activeToken(session.mail)) {
    const message = input.demo === true ? demoMailbox(session).get(id) : null;
    if (!message) throw problem(401, 'Connect Gmail search in Connections to open emails in Bob.');
    return { ...message, demo: true, address: emailAddress(message.from), messageId: '', references: '' };
  }
  try {
    const message = await readMessage(session.mail.value, id);
    return { ...message, address: emailAddress(message.from) };
  } catch (error) {
    if (error.status === 401) clearToken(session, session.mail.value);
    throw problem(502, 'Bob could not open that email. Try again.');
  }
}

async function mailModify(session, input) {
  const list = value => (Array.isArray(value) ? value : []).filter(label => ['STARRED', 'UNREAD', 'INBOX'].includes(label));
  const add = list(input.add);
  const remove = list(input.remove);
  if (parseLinkedId(input.id)) {
    const { ref, box } = linkedBox(input.id);
    try { return await box.modify(ref, add, remove); }
    catch (error) { throw mailError(error, 'Your email account did not make that change. Try again.'); }
  }
  const id = text(input.id, 64);
  if (!/^[\w-]+$/.test(id)) throw problem(400, 'Choose an email.');
  if (!activeToken(session.mail)) {
    const message = input.demo === true ? demoMailbox(session).get(id) : null;
    if (!message) throw problem(401, 'Connect Gmail search in Connections to organize email.');
    const flag = (label, key) => { if (add.includes(label)) message[key] = true; if (remove.includes(label)) message[key] = false; };
    flag('STARRED', 'starred'); flag('UNREAD', 'unread'); flag('INBOX', 'inInbox');
    return { unread: message.unread, starred: message.starred, inInbox: message.inInbox, demo: true };
  }
  try { return await modifyMessage(session.mail.value, id, add, remove); }
  catch (error) {
    if (error.status === 401) clearToken(session, session.mail.value);
    if (error.status === 403) throw problem(403, 'Reconnect Gmail in Connections so Bob can star and organize email.');
    throw problem(502, 'Gmail did not make that change. Try again.');
  }
}

function agentTools(session, { demo, timeZone }) {
  const calendarToken = () => demo ? null : googleToken(session, 'calendar');
  const guard = async (token, label, work) => {
    if (!activeToken(token)) return { error: label + ' is not connected.' };
    try { return await work(token.value); }
    catch (error) {
      if (error.status === 401) clearToken(session, token.value);
      return { error: 'Could not read ' + label + '.' };
    }
  };
  return async (name, args) => {
    switch (name) {
      case 'get_calendar': {
        const period = ['today', 'tomorrow', 'week', 'next'].includes(args.period) ? args.period : 'next';
        let token;
        try { token = calendarToken(); } catch { return { error: 'Calendar is not connected.' }; }
        try {
          const events = await calendarBrief({ period, timeZone, token, demo, localEvents: demo ? demoEvents(session.id) : [] });
          return { events: events.map(event => ({ title: event.title ?? event.summary, start: event.dateTime ?? event.date ?? event.start,
            end: event.endDateTime ?? event.endDate ?? event.end, location: event.location || undefined })) };
        } catch (error) {
          if (error.status === 401) clearToken(session, token);
          return { error: 'Could not read the calendar.' };
        }
      }
      case 'search_email':
      case 'check_inbox': {
        const inbox = name === 'check_inbox';
        const query = inbox ? '' : text(args.query, 160);
        const others = linkedBoxes();
        if (demo && !activeToken(session.mail) && !others.length) return { items: demoMailSearch(session, query, inbox) };
        const gmail = activeToken(session.mail) ? guard(session.mail, 'Gmail', async token => ({ items: await searchMail(token, query, inbox) })) : null;
        const linked = others.map(row => searchBox(row, inbox ? { inbox } : planFromQuery(query)));
        if (!gmail && !linked.length) return { error: 'Email is not connected.' };
        const [main, ...rest] = await Promise.all([gmail ?? { items: [] }, ...linked]);
        const error = [main.error, mailTrouble(rest, names => 'Could not read ' + names + '.')].filter(Boolean).join(' ');
        return { items: [...(main.items ?? []), ...rest.flatMap(result => result.items)].slice(0, 12), ...(error ? { error } : {}) };
      }
      case 'search_drive': return guard(session.drive, 'Google Drive', async token => ({ items: await searchDrive(token, text(args.query, 160)) }));
      case 'find_meeting_times': {
        const recipient = text(args.recipient, 254).toLowerCase();
        if (!emailPattern.test(recipient)) return { error: 'A valid email address is needed.' };
        let token;
        try { token = calendarToken(); } catch { return { error: 'Calendar is not connected.' }; }
        try { return await availability({ token, recipient, timeZone, demo }); }
        catch { return { error: 'Could not check availability.' }; }
      }
      default: return { error: 'Unknown tool.' };
    }
  };
}

// A photo from the browser, already shrunk there. Only common image types, about 3 MB at most.
// Photos are only passed to the model for this one answer; Bob does not store them.
function photo(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !/^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(value)) {
    throw problem(400, 'That photo couldn’t be read. Try another one.');
  }
  if (value.length > 4_000_000) throw problem(413, 'That photo is too big. Try a smaller one.');
  return value;
}

async function agentRoute(session, input) {
  if (!modelConfigured()) return { unavailable: true };
  const mode = input.mode === 'brief' ? 'brief' : 'ask';
  const image = mode === 'ask' ? photo(input.image) : '';
  const request = text(input.request, 4000) || (image ? 'What can you tell me about this photo?' : '');
  if (mode === 'ask' && !request) throw problem(400, 'Tell Bob what you would like to do.');
  if (mode === 'brief' && session.brief && Date.now() - session.brief.at < 30 * minutes && session.brief.demo === (input.demo === true)) {
    return session.brief.result;
  }
  const now = Date.now();
  while (recentModelRequests.length && recentModelRequests[0] <= now - minutes) recentModelRequests.shift();
  if (session.modelPending) throw problem(429, 'Bob is still working on your last request.');
  if (recentModelRequests.length >= 30) throw problem(429, 'Bob is busy. Try again in a minute.');
  recentModelRequests.push(now);
  session.modelPending = true;
  try {
    const history = (Array.isArray(input.history) ? input.history : []).slice(-12)
      .filter(turn => ['user', 'assistant'].includes(turn?.role))
      .map(turn => ({ role: turn.role, text: text(turn.text, 1000) })).filter(turn => turn.text);
    const facts = (Array.isArray(input.facts) ? input.facts : []).slice(-60).map(fact => text(fact, 300)).filter(Boolean);
    let timeZone;
    try { timeZone = calendarZone(input.timeZone); } catch { timeZone = 'UTC'; }
    const demo = input.demo === true;
    const runs = db.prepare('SELECT tier, score FROM agent_runs WHERE owner = ? AND category = ? ORDER BY created DESC LIMIT 60')
      .all(session.id, categoryFor(request || 'heads up'));
    // Links the person pasted are read first, so Bob can talk about the page.
    const pages = mode === 'ask' ? await readLinks(request) : [];
    const result = await runAgent({
      request, history, facts, work: input.work, now, timeZone, demo, mode, runs, image, pages,
      connections: { calendar: activeToken(session.calendar) || activeToken(session.google), mail: activeToken(session.mail) || linkedMail.list().length > 0, drive: activeToken(session.drive) },
      run: agentTools(session, { demo, timeZone }),
    });
    if (!result) return { unavailable: true };
    const runId = randomUUID();
    const insert = db.prepare('INSERT INTO agent_runs (id, owner, category, tier, model, steps, ms, score, outcome, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const created = new Date().toISOString();
    if (result.escalated) {
      insert.run(randomUUID(), session.id, result.route.category, 'fast', result.escalated.from, 0, 0, 0, 'escalated', created);
    }
    insert.run(runId, session.id, result.route.category, result.route.tier, result.route.model, result.steps.length, result.ms,
      result.failed ? 0 : null, result.failed ? 'failed' : null, created);
    // What Bob picked up about the person is saved right away; the reply shows it with an Undo.
    const learned = (result.learned ?? []).map(row => companion.remember(row.text, { topic: row.topic, source: 'learned' })).filter(Boolean);
    // Reminders the person asked for and follow-ups Bob offers. They only remind; nothing goes out.
    const zone = typeof input.timeZone === 'string' ? input.timeZone : undefined;
    const planned = (result.checkIns ?? []).map(row => checkins.add(row.kind, row.text, zonedTime(row.when, zone))).filter(Boolean);
    const answer = { runId, ...result, learned, checkIns: planned };
    if (mode === 'brief' && !result.failed) session.brief = { at: Date.now(), demo, result: answer };
    return answer;
  } finally { session.modelPending = false; }
}

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function json(req, limit = 24000) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw problem(415, 'Expected JSON.');
  if (Number(req.headers['content-length']) > limit) throw problem(413, 'Request is too large.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw problem(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks)) ?? {}; }
  catch { throw problem(400, 'Invalid JSON.'); }
}

// The live state for one person (shared by all their signed-in browsers): Google sign-ins, the paired
// computer, and running jobs. Its id is the account key, which is also the owner of every row in their database.
function sessionFor(account) {
  if (browsers.has(account.key)) return browsers.get(account.key);
  return accounts.run(account, () => {
    const session = { id: account.key, account, jobs: new Map() };
    vault.load(session);
    const saved = db.prepare('SELECT token_hash, name, version FROM paired_devices WHERE session = ?').get(account.key);
    if (saved) {
      session.device = { session, hash: saved.token_hash, name: saved.name, version: saved.version, seen: 0 };
      devices.set(saved.token_hash, session.device);
    }
    browsers.set(account.key, session);
    return session;
  });
}

const tokenHash = token => createHash('sha256').update(token).digest('hex');
const emailOf = account => account.db.prepare("SELECT value FROM profile WHERE key = 'email'").get()?.value ?? null;

// Who this is on the access list: their Google email, or the name they sign in with.
const identityOf = account => emailOf(account) ?? account.db.prepare("SELECT value FROM profile WHERE key = 'login'").get()?.value ?? null;

// Ends every login, pairing code, and paired computer for an account (used when an admin removes someone).
// Their saved information stays in their own database, so it is all still there if they are invited back.
function endAccess(key) {
  const account = key && accounts.find(key);
  if (!account) return;
  account.db.prepare('DELETE FROM logins').run();
  account.delivery.removeAll(); // Their phones stop getting notifications too.
  const session = browsers.get(key);
  if (!session) return account.db.prepare('DELETE FROM paired_devices').run();
  codes.delete(session.code);
  removeDevice(session);
  browsers.delete(key);
}

const cookieFlags = '; Path=/; HttpOnly; SameSite=Lax' + (origin.startsWith('https:') ? '; Secure' : '');

// Reads the login cookie: "<account key>.<login id>". The login must exist in that person's own database.
function loginFrom(req) {
  const match = req.headers.cookie?.match(/(?:^|;\s*)bob=([a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/);
  const account = match && accounts.find(match[1]);
  if (!account) return null;
  const login = account.db.prepare('SELECT expires FROM logins WHERE id = ?').get(tokenHash(match[2]));
  if (!login || login.expires < Date.now()) return null;
  // Someone an admin removed is signed out everywhere, right away.
  if (signInRequired && !access.allows(identityOf(account))) return null;
  return { account, id: match[2] };
}

// Starts a 30-day login in this browser.
function startLogin(res, account) {
  const id = random();
  const expires = Date.now() + loginDays * 86400000;
  account.db.prepare('DELETE FROM logins WHERE expires < ?').run(Date.now());
  account.db.prepare('INSERT INTO logins VALUES (?, ?, ?)').run(tokenHash(id), Date.now(), expires);
  res.setHeader('Set-Cookie', 'bob=' + account.key + '.' + id + cookieFlags + '; Max-Age=' + loginDays * 86400);
  return id;
}

function browser() {
  const account = accounts.current();
  if (!account) throw Object.assign(problem(401, signInRequired ? 'Please sign in again.' : 'Reload Bob to start a session.'), { signIn: true });
  return sessionFor(account);
}

const activeToken = token => token?.expires > Date.now() + 15000;

function googleToken(session, service = 'combined') {
  const calendar = service === 'calendar';
  if (calendar && activeToken(session.calendar)) return session.calendar.value;
  if (activeToken(session.google)) return session.google.value;
  throw problem(401, 'Connect ' + (calendar ? 'Google Calendar' : 'Gmail and Calendar') + ' to continue, or use demo mode.');
}

function clearToken(session, token) {
  if (session.calendar?.value === token) session.calendar = null;
  if (session.google?.value === token) session.google = null;
  if (session.mail?.value === token) session.mail = null;
  if (session.drive?.value === token) session.drive = null;
}

function redirect(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

function settle(job, result) {
  job.result = result;
  job.finish?.(result);
}

function removeDevice(session) {
  if (session.device) devices.delete(session.device.hash);
  session.account.db.prepare('DELETE FROM paired_devices WHERE session = ?').run(session.id);
  session.device = null;
  for (const job of session.jobs.values()) {
    if (!job.result) settle(job, { error: 'Windows disconnected. Pair again and retry.' });
  }
}

// One-click Windows setup: a small .cmd file with this browser's pairing code built in,
// so a low-tech user only has to open the file. The code lasts 15 minutes and works once.
function helperSetup(req, res) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') throw problem(403, 'Open this download from Bob.');
  const session = browser();
  if (!/^https?:\/\/[\w.\-:\[\]]+$/.test(origin)) throw problem(500, 'Bob address cannot be used in a setup file.');
  codes.delete(session.code);
  const code = random(12);
  codes.set(code, { session, expires: Date.now() + 15 * minutes });
  session.code = code;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$f = Join-Path $env:LOCALAPPDATA 'Bob\\BobCompanion.ps1'",
    'New-Item -ItemType Directory -Force -Path (Split-Path $f) | Out-Null',
    `Invoke-WebRequest -UseBasicParsing -Uri '${origin}/BobCompanion.ps1' -OutFile $f`,
    `& $f -Server '${origin}' -Code '${code}' -Defaults -Install`,
  ].join('; ');
  const body = [
    '@echo off',
    'title Bob helper',
    'echo.',
    'echo   Setting up the Bob helper. This takes a few seconds...',
    'echo.',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "${script}"`,
    'if not errorlevel 1 exit /b 0',
    'echo.',
    'echo   The Bob helper has stopped. The lines above say why. You can close this window.',
    'pause',
    '',
  ].join('\r\n');
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="Bob helper setup.cmd"',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function deviceRoute(req, res, path) {
  if (req.method !== 'POST') throw problem(405, 'Use POST.');
  // An email read from Outlook on the computer can be longer than other answers.
  const input = await json(req, path === '/device/result' ? 200000 : undefined);
  if (path === '/device/pair') {
    const code = text(input.code, 48).toLowerCase().replace(/\s/g, '');
    const entry = codes.get(code);
    if (!entry || entry.expires < Date.now()) throw problem(403, 'Pairing code is invalid or expired.');
    codes.delete(code);
    const { session } = entry;
    removeDevice(session);
    session.code = null;
    // The token starts with the account key so later requests know whose database to use.
    const token = session.account.key + '.' + random();
    const version = Number.isInteger(input.version) ? input.version : null;
    const device = { session, hash: tokenHash(token), name: text(input.name, 64) || 'Windows PC', seen: Date.now(), version };
    // Only a hash of the token is saved, so the pairing survives a restart without storing the secret itself.
    session.account.db.prepare('INSERT OR REPLACE INTO paired_devices VALUES (?, ?, ?, ?, ?)').run(device.hash, session.id, device.name, version, Date.now());
    devices.set(device.hash, device);
    session.device = device;
    return send(res, 200, { token });
  }
  const token = req.headers.authorization?.match(/^Bearer (([a-f0-9]{32})\.[a-f0-9]{64})$/);
  let device = token && devices.get(tokenHash(token[1]));
  if (!device && token) {
    const account = accounts.find(token[2]);
    const restored = account && sessionFor(account).device;
    if (restored?.hash === tokenHash(token[1])) device = restored;
  }
  if (!device) throw problem(401, 'Pair this computer again.');
  device.seen = Date.now();
  if (path === '/device/poll') {
    // Reopening the helper updates it without pairing again, so note its new version here.
    if (Number.isInteger(input.version) && input.version !== device.version) {
      device.version = input.version;
      device.session.account.db.prepare('UPDATE paired_devices SET version = ? WHERE token_hash = ?').run(device.version, device.hash);
    }
    const next = [...device.session.jobs.values()].find(job => !job.result && job.deadline > Date.now());
    if (next) next.taken = true;
    return send(res, 200, { job: next ? {
      id: next.id, keyword: next.keyword, action: next.action, recent: next.recent, fileId: next.fileId,
      terms: next.terms, kinds: next.kinds, since: next.since, until: next.until, mail: next.mail,
    } : null });
  }
  if (path === '/device/result') {
    const job = device.session.jobs.get(input.id);
    if (!job || job.deadline <= Date.now()) throw problem(404, 'This search expired.');
    if (!job.result) {
      if (job.action?.startsWith('mail-')) {
        const answer = helperAnswer(job.action, input);
        settle(job, job.action === 'mail-connect' && !answer.error ? connectOutlookPc(device.session.account, answer.addresses) : answer);
        return send(res, 200, { received: true });
      }
      if (job.action === 'open' || job.action === 'open-folder') {
        const error = job.action === 'open-folder' ? 'Windows could not open Bob’s folder. Check that it still exists.' :
          'Windows could not open that file. Search again if it moved.';
        job.result = input.opened === true ? { opened: true } : { error };
        return send(res, 200, { received: true });
      }
      if (job.action === 'search') {
        const files = Array.isArray(input.files) ? input.files.slice(0, 20).flatMap(item => {
          const name = text(item?.name, 256);
          const id = text(item?.id, 36);
          const modified = Date.parse(item?.modified);
          return name && /^[a-f0-9-]{36}$/.test(id) && Number.isFinite(modified) ? [{
            id, name, folder: text(item?.folder, 300), modified: new Date(modified).toISOString(),
            preview: text(item?.preview, 400).replace(/\s+/g, ' '), size: Number.isSafeInteger(item?.size) ? item.size : undefined,
          }] : [];
        }) : [];
        job.result = input.error ? { error: 'Windows could not finish the search.' } : { files };
        return send(res, 200, { received: true });
      }
      if (job.action === 'find') {
        const files = Array.isArray(input.files) ? input.files.slice(0, 8).flatMap(item => {
          const name = text(item?.name, 256);
          const folder = text(item?.folder, 256);
          const id = text(item?.id, 36);
          const modified = Date.parse(item?.modified);
          return name && /^[a-f0-9-]{36}$/.test(id) && Number.isFinite(modified)
            ? [{ id, name, folder, modified: new Date(modified).toISOString() }] : [];
        }) : [];
        job.result = input.error ? { error: 'Windows could not finish searching that folder.' } : { files };
        return send(res, 200, { received: true });
      }
      const name = text(input.name, 256);
      const modified = Date.parse(input.modified);
      job.result = input.error ? { error: 'Windows could not complete the folder search.' } :
        { file: name && Number.isFinite(modified) ? { name, modified: new Date(modified).toISOString() } : null };
    }
    return send(res, 200, { received: true });
  }
  throw problem(404, 'Unknown companion request.');
}

// The person pressed Yes on their computer: remember which mailbox it is, in their own database.
function connectOutlookPc(account, addresses) {
  const email = addresses[0];
  if (!email) return { error: helperProblem({ reason: 'outlook-empty' }) };
  const accountsNow = account.mail.list();
  if (accountsNow.some(row => row.email === email && row.provider !== outlookPc)) return { error: email + ' is already connected to Bob.' };
  // One computer, one Outlook: connecting again replaces the earlier entry.
  account.mail.save(outlookPc, email, {}, accountsNow.find(row => row.provider === outlookPc)?.id);
  return { connected: addresses.join(' and ') };
}

function prepareWorkflow(input) {
  const recipient = text(input.recipient, 254).toLowerCase();
  if (!emailPattern.test(recipient)) throw problem(400, 'Enter a valid client email address.');
  const keyword = text(input.keyword, 120) || 'proposal';
  const timeZone = text(input.timeZone, 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone }); }
  catch { throw problem(400, 'The browser timezone could not be read.'); }
  return { recipient, keyword, timeZone, demo: input.demo === true };
}

function buildPreview(job, file, calendar) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: job.timeZone, weekday: 'long', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const times = calendar.slots.map(slot => format.format(new Date(slot)));
  const choices = times.length
    ? 'Would any of these times work for a 30-minute call?\n\n' + times.map(time => '- ' + time).join('\n')
    : 'Could you share a few times that work for a 30-minute call?';
  const body = 'Hi,\n\nI wanted to follow up on the proposal and see if you have any questions or feedback. ' +
    'I would be happy to walk through it together.\n\n' + choices + '\n\nThanks!';
  return { file, times, calendar: calendar.kind, recipient: job.recipient, subject: 'Following up on the proposal', body, demo: job.demo };
}

async function commit(res, session, input) {
  const prior = db.prepare('SELECT id, title, mode, status, draftId FROM tasks WHERE id = ? AND owner = ?').get(text(input.id, 36), session.id);
  if (prior?.status === 'saved') return send(res, 200, prior);
  if (prior) throw problem(409, 'A draft save was already attempted. Check Gmail Drafts before starting another follow-up.');
  const job = session.jobs.get(input.id);
  if (!job?.preview) throw problem(404, 'Prepare a follow-up first.');
  const subject = text(input.subject, 160);
  const body = text(input.body, 8000);
  if (!subject || !body || /[\r\n]/.test(subject)) throw problem(400, 'Enter a subject and message.');
  if (job.mailboxId && !job.demo) return commitLinked(res, session, job, subject, body, input.send === true);
  const token = job.demo ? null : googleToken(session);
  const sending = input.send === true;
  const title = sending ? 'Sent email to ' + job.recipient : job.preview.file ? 'Follow up with ' + job.recipient + ' about ' + job.preview.file.name :
    'Email draft for ' + job.recipient;
  const mode = job.demo ? 'demo' : 'live';
  db.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, NULL, ?)').run(job.id, session.id, title, mode, 'saving', new Date().toISOString());
  let draftId;
  try {
    draftId = job.demo ? 'demo-' + job.id : await saveDraft(token, { recipient: job.recipient, subject, body,
      threadId: job.threadId, inReplyTo: job.inReplyTo, references: job.references });
  } catch (error) {
    if ([400, 401, 403, 404, 429].includes(error.status)) {
      db.prepare('DELETE FROM tasks WHERE id = ?').run(job.id);
      if (error.status === 401) session.google = null;
      throw problem(502, 'Gmail declined the draft. Check the Google connection and try again.');
    }
    throw problem(502, 'Gmail did not confirm the draft. Check Gmail Drafts before starting another follow-up.');
  }
  let sent = false;
  if (sending) {
    // The person pressed Send on the reviewed email, which is the approval.
    try {
      if (!job.demo) await sendDraft(token, draftId);
      sent = true;
    } catch {
      db.prepare("UPDATE tasks SET status = 'saved', draftId = ?, title = ? WHERE id = ?").run(draftId, 'Email draft for ' + job.recipient, job.id);
      throw problem(502, 'Gmail saved your email as a draft but did not send it. Open Gmail Drafts to send it.');
    }
  }
  db.exec('BEGIN');
  try {
    if (job.demo) db.prepare('INSERT INTO demo_drafts VALUES (?, ?, ?)').run(job.id, subject, body);
    db.prepare("UPDATE tasks SET status = 'saved', draftId = ? WHERE id = ?").run(draftId, job.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  send(res, 200, { id: job.id, title, mode, draftId, status: 'saved', sent });
}

// Same review-then-send flow as Gmail, for Outlook, Yahoo, iCloud, and other linked mailboxes.
async function commitLinked(res, session, job, subject, body, sending) {
  const { account, box } = linkedBox('x_' + job.mailboxId + '_0');
  const message = { recipient: job.recipient, subject, body, inReplyTo: job.inReplyTo, references: job.references, replyTo: job.replyTo };
  const title = sending ? 'Sent email to ' + job.recipient + ' from ' + account.email : 'Email draft for ' + job.recipient + ' in ' + account.email;
  db.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, NULL, ?)').run(job.id, session.id, title, 'live', 'saving', new Date().toISOString());
  let draftId = null;
  try {
    // The person pressed Send on the reviewed email and confirmed it, which is the approval.
    if (sending) await box.send(message);
    else draftId = await box.draft(message);
  } catch (error) {
    db.prepare('DELETE FROM tasks WHERE id = ?').run(job.id);
    // Without a clear yes or no, the message may have gone out: say so, so it isn't sent twice.
    const refused = error.status && error.status !== 504;
    throw mailError(error, !sending ? 'Your email account did not save the draft.' : refused ? 'Your email account did not send the message. Nothing was sent.' :
      'Your email account didn’t confirm the message. Look in your Sent folder before you try again.');
  }
  db.prepare("UPDATE tasks SET status = 'saved', draftId = ? WHERE id = ?").run(draftId, job.id);
  send(res, 200, { id: job.id, title, mode: 'live', draftId, status: 'saved', sent: sending, from: account.email });
}

function beginBrowserRun(session, execute, readyMessage) {
  if (session.browserRun?.state === 'running') throw problem(409, 'A browser run is already in progress.');
  if (activeBrowserRuns >= 2) throw problem(429, 'Bob’s browsers are busy. Try again in a moment.');
  const run = { id: randomUUID(), state: 'running', message: 'Starting…', controller: new AbortController() };
  session.browserRun = run;
  activeBrowserRuns++;
  const deadline = setTimeout(() => run.controller.abort(), 30000);
  execute({
    signal: run.controller.signal,
    progress(message) { if (run.state === 'running') run.message = message; },
  }).then(result => {
    if (run.state !== 'running' || run.controller.signal.aborted) return;
    Object.assign(run, result, { state: 'ready', message: readyMessage });
  }).catch(error => {
    if (run.state !== 'running') return;
    run.state = 'failed';
    run.message = run.controller.signal.aborted ? 'The browser took too long. Try again.' :
      error.message.startsWith('No browser could start') ? error.message : 'Bob could not complete this browser task.';
  }).finally(() => {
    clearTimeout(deadline);
    activeBrowserRuns--;
    if (run.state === 'running') Object.assign(run, { state: 'failed', message: 'The browser took too long. Try again.' });
    setTimeout(() => { if (session.browserRun === run) session.browserRun = null; }, 10 * minutes).unref();
  });
  return run.id;
}

// Renews saved Google sign-ins shortly before they expire.
async function refreshTokens(session) {
  await Promise.all(tokenServices.map(async service => {
    const token = session[service];
    if (!token?.refresh || token.expires > Date.now() + 60000 || !googleConfigured) return;
    session.refreshing ??= {};
    session.refreshing[service] ??= refreshAccess(token).then(fresh => { session[service] = fresh; })
      .catch(error => { if ([400, 401].includes(error.status)) session[service] = null; })
      .finally(() => { delete session.refreshing[service]; });
    await session.refreshing[service];
  }));
}

async function api(req, res, path) {
  const session = browser();
  await refreshTokens(session);
  try { return await apiRoutes(req, res, path, session); }
  finally { vault.sync(session); }
}

async function apiRoutes(req, res, path, session) {
  if (path.startsWith('/api/admin/')) return adminRoutes(req, res, path, session);
  if (path === '/api/checkins' && req.method === 'GET') {
    checkins.cleanup();
    const withDelivery = row => ({ ...row, delivery: row.kind === 'reminder' ? delivery.summary(row.id, row.due) : null });
    return send(res, 200, { due: checkins.due().map(withDelivery), upcoming: checkins.upcoming().map(withDelivery), devices: delivery.devices().length });
  }
  if (path === '/api/push' && req.method === 'GET') return send(res, 200, { publicKey: pushKeys.publicKey, devices: delivery.devices(),
    alerts: alerts.settings(), available: { email: mailSources(session).length > 0, calendar: Boolean(activeToken(session.calendar) || activeToken(session.google)) } });
  if (path === '/api/sorted' && req.method === 'GET') return send(res, 200, { emails: triage.list(), ai: modelConfigured() });
  if (path === '/api/companion' && req.method === 'GET') {
    return send(res, 200, { turns: companion.turns(40), memories: companion.memories(), topics });
  }
  if (path === '/api/grant-jobs' && req.method === 'GET') return send(res, 200, jobs.dispatch(session.id, 'status'));
  const jobAction = path.match(/^\/api\/grant-jobs\/(publish|schedule|pause|enqueue|seen|approve|cancel)$/)?.[1];
  if (jobAction && req.method === 'POST') {
    return send(res, 200, jobs.dispatch(session.id, jobAction, await json(req, 500_000)));
  }
  if (path === '/api/workspace' && req.method === 'GET') return send(res, 200, workspace(session.id, 'status'));
  if (path === '/api/backup' && req.method === 'GET') return send(res, 200, workspace(session.id, 'backup-status', { includeData: false }));
  if (path === '/api/backup/restore' && req.method === 'GET') return send(res, 200, workspace(session.id, 'backup-status', { includeData: true }));
  if (path === '/api/backup' && req.method === 'POST') return send(res, 200, workspace(session.id, 'backup', await json(req, 5_250_000)));
  const workspaceAction = path.match(/^\/api\/workspace\/(create|join|save|invite|revoke|leave)$/)?.[1];
  if (workspaceAction && req.method === 'POST') {
    return send(res, 200, workspace(session.id, workspaceAction, await json(req, 5_250_000)));
  }
  if (req.method === 'GET' && ['/api/browser/status', '/api/browser/preview'].includes(path)) {
    const run = session.browserRun;
    if (!run || run.id !== new URL(req.url, origin).searchParams.get('id')) {
      throw problem(404, 'This browser run expired. Start a new one.');
    }
    if (path === '/api/browser/preview') {
      if (!run.screenshot) throw problem(404, 'The browser preview is unavailable.');
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      return res.end(run.screenshot);
    }
    return send(res, 200, { state: run.state, message: run.message, values: run.values, result: run.result });
  }
  if (req.method === 'GET' && path === '/api/agent/stats') {
    const rows = db.prepare(`SELECT category, tier, COUNT(*) AS runs, COUNT(score) AS rated, AVG(score) AS rate, AVG(ms) AS ms
      FROM agent_runs WHERE owner = ? GROUP BY category, tier ORDER BY category, tier`).all(session.id);
    return send(res, 200, { rows });
  }
  if (req.method === 'GET' && path === '/api/status') {
    return send(res, 200, {
      googleConfigured, googleConnected: activeToken(session.google),
      calendarConnected: activeToken(session.calendar) || activeToken(session.google),
      modelConfigured: modelConfigured(), modelProvider: aiProvider() === 'anthropic' ? 'Claude' : aiProvider() === 'openai' ? 'OpenAI' : null,
      mailSearchConnected: activeToken(session.mail) ?? false,
      otherMail: linkedMail.list().map(({ id, provider, email }) => ({ id, provider, email })),
      microsoftConfigured,
      driveSearchConnected: activeToken(session.drive) ?? false,
      device: session.device ? { name: session.device.name, online: Boolean(online(session)) } : null,
      pairingPending: (codes.get(session.code)?.expires ?? 0) > Date.now(),
      account: (({ email, name, login, guest }) => ({ id: session.id, email: email ?? null, name: name ?? null, login: login ?? null, guest: guest === '1',
        admin: signInRequired && Boolean(email) && access.isAdmin(email) }))(profileOf(session.account)),
      signInRequired,
      tasks: db.prepare(`SELECT tasks.id, title, mode, status, draftId, subject, body
        FROM tasks LEFT JOIN demo_drafts ON tasks.id = demo_drafts.id
        WHERE owner = ? ORDER BY created DESC LIMIT 30`).all(session.id)
        .map(({ subject, body, ...task }) => ({ ...task, preview: subject ? { subject, body } : null })),
    });
  }
  if (req.method === 'GET' && path === '/api/search') {
    const id = new URL(req.url, origin).searchParams.get('id');
    const job = session.jobs.get(id);
    if (!job) throw problem(404, 'Search expired. Start another follow-up.');
    if (!job.result && Date.now() > job.deadline) job.result = { error: 'Windows did not finish in time. Check the companion and try again.' };
    return send(res, 200, { result: job.result });
  }
  if (req.method !== 'POST') throw problem(405, 'Use POST.');
  const input = await json(req, path === '/api/browser/public/fill' ? 365000 : path === '/api/agent' ? 4_200_000 : path === '/api/interpret' ? 64000 : undefined);
  // Sample emails, events and files are only for trying Bob without an account. Once people sign in with
  // Google, Bob never answers from them, whatever the page asks for.
  if (signInRequired && input && typeof input === 'object' && input.demo === true) input.demo = false;
  if (path === '/api/browser/stop') {
    const run = session.browserRun;
    if (!run || run.id !== input.id) throw problem(404, 'This browser run expired.');
    if (run.state === 'running') {
      run.state = 'stopped';
      run.message = 'Browser run stopped.';
      run.controller.abort();
    }
    return send(res, 200, { state: run.state });
  }
  if (path === '/api/browser/start') {
    const name = text(input.name, 100);
    const email = text(input.email, 254);
    const slot = input.session;
    if (!name || !emailPattern.test(email) || !['morning', 'afternoon'].includes(slot)) {
      throw problem(400, 'Enter a name, a valid email address, and a workshop session.');
    }
    return send(res, 202, { id: beginBrowserRun(session, options => prepareRegistration({ name, email, session: slot }, options),
      'Form filled and ready for review.') });
  }
  if (path === '/api/browser/public/start') {
    let url;
    try { url = publicPageUrl(text(input.url, 2048)).href; }
    catch (error) { throw problem(400, error.message); }
    const id = beginBrowserRun(session, async options => {
      options.progress('Opening the public page…');
      const snapshot = await fetchPublicPage(url, AbortSignal.any([options.signal, AbortSignal.timeout(10000)]));
      return { ...await previewPublicPage(snapshot, null, options), snapshot };
    }, 'The page is ready.');
    return send(res, 202, { id });
  }
  if (path === '/api/browser/public/fill') {
    const prior = session.browserRun;
    if (prior?.id !== input.id || !prior.snapshot || !prior.result?.fields) throw problem(409, 'Open the page again before filling a form.');
    const fills = Object.fromEntries(prior.result.fields.flatMap(field => {
      const value = input.fields?.[field.id];
      if (typeof value === 'string' && value.length > 3000) throw problem(400, 'Keep each preview field within 3,000 characters.');
      return value ? [[field.id, value]] : [];
    }).filter(([, value]) => typeof value === 'string' && value.trim()));
    if (!Object.keys(fills).length) throw problem(400, 'Enter a value for at least one field.');
    const id = beginBrowserRun(session, async options => ({
      ...await previewPublicPage(prior.snapshot, fills, options), snapshot: prior.snapshot,
    }), 'Form filled and ready for review.');
    return send(res, 202, { id });
  }
  if (path === '/api/interpret') {
    if (!modelConfigured()) return send(res, 200, { intent: null });
    const request = text(input.request, 4000);
    if (!request) throw problem(400, 'Tell Bob what you would like to do.');
    const now = Date.now();
    while (recentModelRequests.length && recentModelRequests[0] <= now - minutes) recentModelRequests.shift();
    if (session.modelPending || recentModelRequests.length >= 30) return send(res, 200, { intent: null });
    session.modelPending = true;
    recentModelRequests.push(now);
    let intent = null;
    const history = (Array.isArray(input.history) ? input.history : []).slice(-12)
      .filter(turn => ['user', 'assistant'].includes(turn?.role))
      .map(turn => ({ role: turn.role, text: text(turn.text, 1000) })).filter(turn => turn.text);
    const facts = (Array.isArray(input.facts) ? input.facts : []).slice(-60).map(fact => text(fact, 300)).filter(Boolean);
    let timeZone;
    try { timeZone = calendarZone(input.timeZone); } catch { timeZone = undefined; }
    try { intent = await interpretWithModel(request, { drafting: input.drafting === true, history, facts, now, timeZone }); }
    catch { /* The built-in request parser remains available when the AI is unreachable. */ }
    finally { session.modelPending = false; }
    return send(res, 200, { intent });
  }
  if (path === '/api/agent') return send(res, 200, await agentRoute(session, input));
  if (path === '/api/agent/feedback') {
    const outcome = Object.hasOwn(outcomeScores, input.outcome) ? input.outcome : null;
    if (!outcome) throw problem(400, 'Unknown outcome.');
    const row = db.prepare('SELECT outcome FROM agent_runs WHERE id = ? AND owner = ?').get(text(input.runId, 64), session.id);
    if (!row) throw problem(404, 'That answer is no longer available.');
    // Explicit ratings and saves override a weaker signal such as opening an action.
    if (outcome !== 'opened' || !row.outcome) {
      db.prepare('UPDATE agent_runs SET score = ?, outcome = ? WHERE id = ? AND owner = ?')
        .run(outcomeScores[outcome], outcome, text(input.runId, 64), session.id);
    }
    return send(res, 200, { saved: true });
  }
  if (path === '/api/connected-search') {
    const query = text(input.query, 160);
    const inbox = input.inbox === true;
    if (!query && !inbox) throw problem(400, 'Enter something to look for.');
    const sources = {};
    const requests = [];
    if (inbox || input.provider !== 'drive') requests.push(['mail', session.mail, () => searchMail(session.mail.value, query, inbox)]);
    if (!inbox && input.provider !== 'mail') requests.push(['drive', session.drive, () => searchDrive(session.drive.value, query)]);
    await Promise.all(requests.map(async ([name, token, run]) => {
      if (!activeToken(token)) { sources[name] = { connected: false }; return; }
      try { sources[name] = { connected: true, items: await run() }; }
      catch (error) {
        if (error.status === 401) clearToken(session, token.value);
        sources[name] = { connected: error.status !== 401, error: 'Could not read ' + (name === 'mail' ? 'Gmail' : 'Google Drive') + '. Check Connections and try again.' };
      }
    }));
    const linked = sources.mail ? linkedBoxes() : [];
    if (linked.length) {
      const results = await Promise.all(linked.map(row => searchBox(row, inbox ? { inbox } : { terms: query.split(/\s+/).filter(word => !/^(?:the|an?|my|and|or|for|from|of|to|in|on|about|with)$/i.test(word)) })));
      const items = [...(sources.mail.items ?? []), ...results.flatMap(result => result.items)].sort((a, b) => b.date - a.date).slice(0, 12);
      const error = [sources.mail.error, mailTrouble(results, names => 'Could not read ' + names + '.')].filter(Boolean).join(' ');
      sources.mail = { connected: true, items, ...(error ? { error } : {}) };
    }
    return send(res, 200, { sources });
  }
  if (path === '/api/disconnect-search') {
    session.mail = null;
    session.drive = null;
    triage.forget('gmail');
    return send(res, 200, { disconnected: true });
  }
  function queue(fields) {
    for (const [id, job] of session.jobs) if (Date.now() > job.deadline + 30 * minutes) session.jobs.delete(id);
    if (session.jobs.size >= 40) throw problem(429, 'Too many recent requests. Try again later.');
    const id = randomUUID();
    session.jobs.set(id, { ...fields, id, deadline: Date.now() + minutes });
    return id;
  }
  if (path === '/api/files') {
    if (!online(session)) throw problem(409, 'Connect your Windows companion first.');
    if (!(session.device.version >= 2)) throw problem(409, 'Restart and pair the updated Windows companion.');
    const keyword = text(input.keyword, 120);
    if (!keyword && !input.recent) throw problem(400, 'What file should I look for?');
    return send(res, 202, { id: queue({ keyword, action: 'find', recent: input.recent === 'yesterday' ? 'yesterday' : null, device: session.device }) });
  }
  if (path === '/api/find/files') return send(res, 200, findFiles(session, input, queue));
  if (path === '/api/find/online') return send(res, 200, await findOnline(session, input));
  if (path === '/api/mail/message') return send(res, 200, await mailMessage(session, input));
  if (path === '/api/mail/open') {
    const { ref, account, box } = linkedBox(input.id);
    if (account.provider !== outlookPc) throw problem(400, 'That email can’t be opened on your computer.');
    await box.open(ref);
    return send(res, 200, { opened: true });
  }
  if (path === '/api/mail/modify') return send(res, 200, await mailModify(session, input));
  if (path === '/api/open-file') {
    if (input.demo === true && /^00000000-0000-4000-8000-0000000000\d\d$/.test(text(input.fileId, 36))) {
      return send(res, 200, { demo: true });
    }
    if (!online(session)) throw problem(409, 'Connect your Windows companion first.');
    const search = session.jobs.get(input.id);
    const file = search?.result?.files?.find(item => item.id === input.fileId);
    if (!file || search.device !== session.device) throw problem(409, 'Find the file again before opening it.');
    return send(res, 202, { id: queue({ action: 'open', fileId: file.id }) });
  }
  if (path === '/api/open-folder') {
    if (!online(session)) throw problem(409, 'Connect your Windows companion first.');
    if (!(session.device.version >= 3)) throw problem(409, 'Restart and pair the updated Windows companion.');
    return send(res, 202, { id: queue({ action: 'open-folder' }) });
  }
  if (path === '/api/brief') {
    const timeZone = calendarZone(input.timeZone);
    const demo = input.demo === true;
    const token = demo ? null : googleToken(session, 'calendar');
    const period = ['today', 'tomorrow', 'week', 'home'].includes(input.period) ? input.period : 'next';
    let events;
    const anchor = period === 'home' ? input.anchor : undefined;
    if (anchor !== undefined && !validDate(anchor)) throw problem(400, 'Choose a valid calendar date.');
    const length = period === 'home' && input.length === 7 ? 7 : 30;
    try { events = await calendarBrief({ period, timeZone, token, demo, anchor, length, localEvents: demo ? demoEvents(session.id) : [] }); }
    catch (error) {
      if (error.status === 401) clearToken(session, token);
      throw problem(502, 'Bob could not read your calendar. Check the Google connection and try again.');
    }
    const tasks = db.prepare("SELECT title FROM tasks WHERE owner = ? AND status = 'saved' AND mode = ? ORDER BY created DESC LIMIT 3")
      .all(session.id, demo ? 'demo' : 'live');
    return send(res, 200, { events, tasks, demo, period });
  }
  if (path === '/api/calendar/save') {
    const timeZone = calendarZone(input.timeZone);
    const event = calendarEvent(input);
    if (input.demo === true) return send(res, 200, { event: saveDemoEvent(session.id, event) });
    const token = googleToken(session, 'calendar');
    if (event.id && !event.version) throw problem(409, 'Refresh the calendar before editing this event.');
    try { return send(res, 200, { event: await writeCalendarEvent(token, event, timeZone, input.move === true) }); }
    catch (error) {
      if (error.status === 401) clearToken(session, token);
      if ([409, 412].includes(error.status)) throw problem(409, 'The event changed. Refresh and try again.');
      if (error.status === 403) throw problem(403, 'Google Calendar did not allow this change.');
      throw problem(502, 'Google Calendar did not confirm the change. Refresh before trying again.');
    }
  }
  if (path === '/api/prepare-email') {
    const recipient = text(input.recipient, 254).toLowerCase();
    if (!emailPattern.test(recipient)) throw problem(400, 'Enter a valid recipient email address.');
    const demo = input.demo === true;
    // Which mailbox sends: the one the email being answered came from, else Gmail, else the first linked account.
    const linked = demo ? [] : writableMail();
    let mailboxId = linked.find(account => account.id === input.mailbox)?.id;
    if (!demo && !mailboxId && !activeToken(session.google)) mailboxId = linked[0]?.id;
    if (!demo && !mailboxId && !activeToken(session.google) && linkedMail.list().length) throw problem(409, readOnlyMessage);
    if (!demo && !mailboxId) googleToken(session);
    const replyTo = mailboxId && parseLinkedId(input.replyTo)?.account === mailboxId ? parseLinkedId(input.replyTo).ref : undefined;
    const from = mailboxId ? linked.find(account => account.id === mailboxId).email : undefined;
    const preview = { recipient, demo, from };
    const threadId = /^[\w-]{1,64}$/.test(input.threadId ?? '') ? input.threadId : undefined;
    const inReplyTo = /^<[^<>\s]{3,400}>$/.test(input.inReplyTo ?? '') ? input.inReplyTo : undefined;
    const references = typeof input.references === 'string' && /^(?:<[^<>\s]{3,400}>\s*){0,20}$/.test(input.references.trim()) ? input.references.trim() : undefined;
    return send(res, 200, { id: queue({ recipient, demo, preview, result: {}, threadId, inReplyTo, references, mailboxId, replyTo }) });
  }
  if (path === '/api/mail-accounts/connect') {
    const provider = Object.hasOwn(imapProviders, input.provider) ? input.provider : guessProvider(input.email ?? '');
    if (provider === 'microsoft') throw problem(400, 'Use the Outlook button to connect Outlook or Hotmail.');
    const { email, secret } = imapSettings(provider, input);
    try { await verifyImap(secret); }
    catch (error) {
      throw problem(error.status === 401 ? 401 : 502, error.status === 401
        ? 'That didn’t work. Check the email address, and make sure you pasted an app password, not your normal password.'
        : 'Bob couldn’t reach that email server. Check the server names, or try again in a minute.');
    }
    linkedMail.save(provider, email, secret, linkedMail.findByEmail(email) ?? undefined);
    return send(res, 200, { connected: email });
  }
  if (path === '/api/mail-accounts/remove') {
    const provider = linkedMail.get(text(input.id, 16))?.provider;
    if (!linkedMail.remove(text(input.id, 16))) throw problem(404, 'That email account is already disconnected.');
    triage.forget(text(input.id, 16));
    // Also withdraw the permission saved on the computer, when it is reachable. Without an account here, Bob never asks it for email anyway.
    if (provider === outlookPc) askHelper(session, 'mail-forget').catch(() => {});
    return send(res, 200, { removed: true });
  }
  // Outlook on the person's computer: the helper asks them there, and the browser waits for the answer.
  if (path === '/api/mail-accounts/outlook-pc') {
    if (!online(session)) return send(res, 200, { needsHelper: true });
    if (!(session.device.version >= outlookHelperVersion)) throw problem(409, helperTooOld);
    const waiting = [...session.jobs.values()].find(job => job.action === 'mail-connect' && !job.result && job.deadline > Date.now());
    if (waiting) return send(res, 202, { id: waiting.id, computer: session.device.name });
    const { email, name, login } = profileOf(session.account);
    const id = queue({ action: 'mail-connect', mail: { person: text(name || email || login, 100).replace(/\s+/g, ' ') || 'this browser' } });
    session.jobs.get(id).deadline = Date.now() + 150000;
    return send(res, 202, { id, computer: session.device.name });
  }
  // One ongoing conversation and what Bob has learned, kept in this person's database.
  if (path === '/api/companion/turn') { companion.addTurn(input.role, input.text); return send(res, 200, { saved: true }); }
  if (path === '/api/companion/clear') { companion.clearTurns(); return send(res, 200, { cleared: true }); }
  if (path === '/api/checkins/add') {
    const entry = checkins.add(input.kind, input.text, Number(input.due), text(input.repeat, 10));
    if (!entry) throw problem(400, 'Tell Bob what to remind you about, and when.');
    return send(res, 200, { checkIn: entry });
  }
  if (path === '/api/checkins/done') return send(res, 200, { done: checkins.done(text(input.id, 64)) });
  if (path === '/api/checkins/snooze') return send(res, 200, { snoozed: checkins.snooze(text(input.id, 64), input.minutes) });
  if (path === '/api/checkins/pause') return send(res, 200, { paused: input.paused !== false, changed: checkins.pause(text(input.id, 64), input.paused !== false) });
  if (path === '/api/sorted/refresh') {
    const sources = mailSources(session, input.demo === true);
    const trouble = sources.length ? await sortMail(session, input.demo === true) : [];
    return send(res, 200, { emails: triage.list(), ai: modelConfigured(), connected: sources.length > 0, trouble,
      outlookOnPc: linkedMail.list().some(account => account.provider === outlookPc) });
  }
  if (path === '/api/sorted/done') return send(res, 200, { changed: triage.done(text(input.id, 1500), input.done !== false) });
  if (path === '/api/sorted/sender') {
    triage.rule(text(input.address, 254).toLowerCase(), text(input.level, 10));
    return send(res, 200, { emails: triage.list() });
  }
  if (path === '/api/push/settings') {
    alerts.turn(text(input.kind, 20), input.on === true);
    return send(res, 200, { alerts: alerts.settings() });
  }
  if (path === '/api/push/subscribe') {
    if (input.timeZone) alerts.setTimeZone(calendarZone(input.timeZone));
    const device = delivery.subscribe(input.subscription, input.label);
    if (!device) throw problem(400, 'This browser’s notification setup wasn’t accepted. Try again.');
    return send(res, 200, { device, devices: delivery.devices() });
  }
  if (path === '/api/push/remove') return send(res, 200, { removed: delivery.remove(text(input.id, 64)), devices: delivery.devices() });
  if (path === '/api/push/test') return send(res, 200, { results: await delivery.test(pushOptions), devices: delivery.devices() });
  if (path === '/api/checkins/remove') return send(res, 200, { removed: checkins.remove(text(input.id, 64)) });
  if (path === '/api/memory/save') {
    const entry = companion.remember(input.text, { topic: input.topic, source: input.source, id: input.id });
    if (!entry) throw problem(400, 'Tell Bob what to remember.');
    return send(res, 200, { memory: entry });
  }
  if (path === '/api/memory/update') {
    const entry = companion.update(text(input.id, 64), input);
    if (!entry) throw problem(404, 'Bob no longer remembers that.');
    return send(res, 200, { memory: entry });
  }
  if (path === '/api/memory/forget') return send(res, 200, { forgotten: companion.forget(text(input.id, 64)) });
  if (path === '/api/memory/forget-all') {
    if (input.confirm !== 'forget everything') throw problem(400, 'Confirm before Bob forgets everything.');
    companion.forgetAll();
    return send(res, 200, { forgotten: true });
  }
  if (path === '/api/signout') {
    if (req.bobLogin?.id) session.account.db.prepare('DELETE FROM logins WHERE id = ?').run(tokenHash(req.bobLogin.id));
    res.setHeader('Set-Cookie', 'bob=' + cookieFlags + '; Max-Age=0');
    return send(res, 200, { signedOut: true });
  }
  if (path === '/api/pair') {
    codes.delete(session.code);
    const code = random(12);
    codes.set(code, { session, expires: Date.now() + 5 * minutes });
    session.code = code;
    return send(res, 200, { code });
  }
  if (path === '/api/unpair') {
    codes.delete(session.code);
    session.code = null;
    removeDevice(session);
    return send(res, 200, { disconnected: true });
  }
  if (path === '/api/disconnect-google') {
    session.google = null;
    session.calendar = null;
    session.oauth = null;
    return send(res, 200, { disconnected: true });
  }
  if (path === '/api/start') {
    const workflow = prepareWorkflow(input);
    if (!workflow.demo) googleToken(session);
    if (!online(session)) throw problem(409, 'Connect your Windows companion first.');
    return send(res, 202, { id: queue(workflow) });
  }
  if (path === '/api/preview') {
    const job = session.jobs.get(input.id);
    if (!job?.result?.file) throw problem(409, 'Wait for Windows to find a proposal first.');
    const token = job.demo ? null : googleToken(session);
    try {
      const calendar = await availability({ ...job, token });
      job.preview = buildPreview(job, job.result.file, calendar);
    } catch (error) {
      if (error.status === 401) session.google = null;
      throw problem(502, 'Calendar availability could not be checked. Check your Google connection and try again.');
    }
    return send(res, 200, job.preview);
  }
  if (path === '/api/commit') return commit(res, session, input);
  throw problem(404, 'Unknown request.');
}

const loopbackNames = ['localhost', '127.0.0.1', '[::1]'];

// Sends people who typed another name for this computer to the configured address,
// and explains the problem in a page instead of raw JSON otherwise.
// Admins decide who can use Bob. Only admins reach these.
async function adminRoutes(req, res, path, session) {
  const me = emailOf(session.account);
  if (!signInRequired || !me || !access.isAdmin(me)) throw problem(403, 'Only the person in charge of Bob can change who uses it.');
  const list = () => ({ people: access.people(), domains: access.domains(), me, address: origin });
  if (path === '/api/admin/people' && req.method === 'GET') return send(res, 200, list());
  if (req.method !== 'POST') throw problem(405, 'Use POST.');
  const input = await json(req, 2000);
  const email = normalEmail(input.email);
  if (path === '/api/admin/invite') {
    access.invite(email, me, input.admin === true);
    return send(res, 200, list());
  }
  // A name and password for someone without a Google account. The password is in this one answer and never shown again.
  if (path === '/api/admin/login' || path === '/api/admin/password') {
    const password = typeof input.password === 'string' && input.password.trim() ? input.password.trim() : easyPassword();
    if (password.length < shortestPassword) throw problem(400, 'Use at least ' + shortestPassword + ' characters for the password, or leave it empty and Bob will make one.');
    if (password.length > longestPassword) throw problem(400, 'That password is too long.');
    const hash = await hashPassword(password);
    if (path === '/api/admin/login') access.addLogin(input.name, hash, me);
    else {
      // The old password stops working everywhere. Their paired computer stays connected.
      const key = access.setPassword(input.email, hash);
      if (key) accounts.find(key)?.db.prepare('DELETE FROM logins').run();
      guesses.clear(email);
    }
    return send(res, 200, { ...list(), password });
  }
  if (path === '/api/admin/admin') {
    access.setAdmin(email, input.admin === true, me);
    return send(res, 200, list());
  }
  if (path === '/api/admin/remove') {
    endAccess(access.remove(email, me));
    return send(res, 200, list());
  }
  throw problem(404, 'That page does not exist.');
}

function wrongAddress(req, res) {
  const configured = new URL(origin);
  let requested;
  try { requested = new URL('http://' + req.headers.host); } catch { requested = null; }
  const samePort = requested && (requested.port || '80') === (configured.port || (configured.protocol === 'https:' ? '443' : '80'));
  const loopback = requested && loopbackNames.includes(requested.hostname) && loopbackNames.includes(configured.hostname);
  if (req.method === 'GET' && loopback && samePort) {
    res.writeHead(307, { Location: origin + (req.url.startsWith('/') ? req.url : '/') });
    return res.end();
  }
  if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/device/')) {
    const safe = origin.replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]);
    // Hosting health checks (Replit, load balancers) ask for / at an internal address, so that answer is a 200.
    const health = req.url === '/' || req.url === '/healthz';
    res.writeHead(health ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>Open Bob at its address</title><body style="font-family:system-ui,sans-serif;background:#101111;color:#f2eee8;' +
      'display:grid;place-items:center;min-height:100vh;margin:0"><main style="max-width:32rem;padding:2rem">' +
      '<h1 style="font-size:1.4rem">Bob runs at a different address</h1><p>For sign-in and security checks to work, open Bob at ' +
      '<a style="color:#e6c79c" href="' + safe + '/">' + safe + '</a>.</p><p style="color:#bdb5aa">To use this address instead, ' +
      'set <code>BOB_ORIGIN</code> to it and restart Bob.</p></main></body>');
  }
  return send(res, 400, { error: 'Open Bob at ' + origin + '.' });
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    if (req.headers.host !== new URL(origin).host) return wrongAddress(req, res);
    if (req.method === 'GET' && req.url === '/healthz') return send(res, 200, { ok: true });
    const url = new URL(req.url, origin);
    const path = url.pathname;
    if (path.startsWith('/device/')) return await deviceRoute(req, res, path);
    if (path === '/auth/signin' && req.method === 'GET') return signIn(res);
    if (path === '/auth/callback' && pendingSignins.has(url.searchParams.get('state'))) return await signInCallback(res, url);
    if (path === '/api/signin' && req.method === 'POST') return await passwordSignIn(req, res);
    let login = loginFrom(req);
    // Local demo without Google: each browser quietly gets its own private guest account.
    if (!login && !signInRequired && req.method === 'GET' && path === '/api/status') {
      const account = accounts.create(random(16));
      account.db.prepare("INSERT OR REPLACE INTO profile VALUES ('guest', '1')").run();
      login = { account, id: startLogin(res, account) };
    }
    req.bobLogin = login;
    if (path === '/' && signInRequired && !login) return signInPage(res, url.searchParams.get('signin'));
    return await accounts.run(login?.account ?? null, () => route(req, res, url, path));
  } catch (error) {
    if (res.headersSent) return res.end();
    const status = error.status ?? 500;
    if (status === 500) console.error(error);
    send(res, status, { error: status === 500 ? 'Bob hit an unexpected error.' : error.message, ...(error.signIn && signInRequired ? { signIn: true } : {}) });
  }
});

// Everything below runs with the signed-in person's own database.
async function route(req, res, url, path) {
  {
    if (req.method === 'POST' && req.headers.origin !== origin) throw problem(403, 'Request origin was rejected.');
    if (path.startsWith('/api/')) return await api(req, res, path);
    if (req.method !== 'GET') throw problem(405, 'Use GET.');
    if (path === '/auth/microsoft') {
      if (!microsoftConfigured) throw problem(503, 'Outlook sign-in is not set up on this Bob yet.');
      const session = browser();
      const verifier = randomBytes(48).toString('base64url');
      session.microsoftOauth = { state: random(), verifier, expires: Date.now() + 10 * minutes };
      return redirect(res, microsoftAuthorizationUrl(origin, session.microsoftOauth.state, createHash('sha256').update(verifier).digest('base64url')));
    }
    if (path === '/auth/microsoft/callback') {
      const session = browser();
      const pending = session.microsoftOauth;
      session.microsoftOauth = null;
      const code = url.searchParams.get('code');
      if (!pending || pending.expires < Date.now() || pending.state !== url.searchParams.get('state')) return redirect(res, '/?mail=error');
      if (!code) {
        // Work and school accounts often need their IT person to approve a new app first (AADSTS65001, 90094, 90095).
        const approval = /consent_required|AADSTS(?:65001|90094|90095)/.test(url.searchParams.get('error') + ' ' + url.searchParams.get('error_description'));
        console.error('Outlook sign-in: ' + text(url.searchParams.get('error'), 60).replace(/[^\w-]/g, ''));
        return redirect(res, approval ? '/?mail=approval' : '/?mail=error');
      }
      try {
        const { email, secret } = await microsoftExchange(origin, code, pending.verifier);
        if (!email) return redirect(res, '/?mail=error');
        linkedMail.save('microsoft', email, secret, linkedMail.findByEmail(email) ?? undefined);
      } catch (error) {
        console.error('Outlook sign-in:', error.message);
        return redirect(res, '/?mail=error');
      }
      return redirect(res, '/?mail=connected');
    }
    if (['/auth/google', '/auth/calendar', '/auth/mail', '/auth/drive'].includes(path)) {
      if (!googleConfigured) throw problem(503, 'Google is not configured on this server.');
      const session = browser();
      const verifier = randomBytes(48).toString('base64url');
      const state = random();
      const service = path === '/auth/google' ? 'combined' : path.slice('/auth/'.length);
      session.oauth = { state, verifier, service, expires: Date.now() + 10 * minutes };
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      return redirect(res, authorizationUrl(origin, state, challenge, service));
    }
    if (path === '/auth/callback') {
      const session = browser();
      const pending = session.oauth;
      session.oauth = null;
      const code = url.searchParams.get('code');
      if (!code || !pending || pending.expires < Date.now() || pending.state !== url.searchParams.get('state')) {
        return redirect(res, '/?google=error');
      }
      try {
        const token = await exchangeCode(origin, code, pending.verifier, pending.service);
        const service = pending.service === 'combined' ? 'google' : pending.service;
        session[service] = { ...token, refresh: token.refresh ?? session[service]?.refresh };
        vault.sync(session);
      }
      catch { return redirect(res, '/?google=error'); }
      return redirect(res, '/?google=' + (pending.service === 'combined' ? 'connected' : pending.service));
    }
    if (path === '/helper/BobHelper.cmd') return helperSetup(req, res);
    if (path === '/admin') {
      const me = accounts.current() && emailOf(accounts.current());
      if (!signInRequired || !me || !access.isAdmin(me)) return redirect(res, '/');
    }
    const file = files.get(path);
    if (!file) throw problem(404, 'That page does not exist.');
    if (path === '/BobCompanion.ps1') res.setHeader('Content-Disposition', 'attachment; filename="BobCompanion.ps1"');
    res.writeHead(200, { 'Content-Type': file[1] });
    res.end(readFileSync(new URL(file[0], import.meta.url)));
  }
}

function signIn(res) {
  if (!googleConfigured) throw problem(503, 'Google is not configured on this server.');
  for (const [state, pending] of pendingSignins) if (pending.expires < Date.now()) pendingSignins.delete(state);
  if (pendingSignins.size > 5000) throw problem(429, 'Too many sign-ins at once. Try again in a minute.');
  const verifier = randomBytes(48).toString('base64url');
  const state = random();
  pendingSignins.set(state, { verifier, expires: Date.now() + 10 * minutes });
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return redirect(res, authorizationUrl(origin, state, challenge, 'signin'));
}

async function signInCallback(res, url) {
  const state = url.searchParams.get('state');
  const pending = pendingSignins.get(state);
  pendingSignins.delete(state);
  const code = url.searchParams.get('code');
  if (!code || !pending || pending.expires < Date.now()) return redirect(res, '/?signin=error');
  let person;
  try { person = await exchangeCode(origin, code, pending.verifier, 'signin'); }
  catch { return redirect(res, '/?signin=error'); }
  if (!access.configured()) return redirect(res, '/?signin=no-admin');
  // google.mjs already refuses emails Google hasn't verified, so nobody can claim an invited address.
  if (!person.email || !access.allows(person.email)) return redirect(res, '/?signin=not-allowed');
  const account = accounts.create(accounts.keyFor('google', person.sub));
  access.signedIn(person.email, account.key);
  const save = account.db.prepare('INSERT OR REPLACE INTO profile VALUES (?, ?)');
  save.run('email', person.email);
  save.run('name', person.name);
  startLogin(res, account);
  return redirect(res, '/');
}

// Signs in someone an admin gave a name and password. Same 30-day login and separate database as everyone else.
async function passwordSignIn(req, res) {
  if (req.headers.origin !== origin) throw problem(403, 'Request origin was rejected.');
  if (!signInRequired) throw problem(404, 'That page does not exist.');
  const input = await json(req, 2000);
  const name = normalName(input.name);
  const password = typeof input.password === 'string' ? input.password.trim() : '';
  if (!name || !password) throw problem(400, 'Type your name and your password.');
  if (checkingPasswords >= 4) throw problem(429, 'Bob is busy. Try again in a moment.');
  if (!guesses.allow(name)) throw problem(429, 'Too many tries. Wait 15 minutes, or ask the person in charge of Bob for a new password.');
  let matches = false;
  checkingPasswords++;
  const person = access.passwordLogin(name);
  try { matches = password.length <= longestPassword && await passwordMatches(password, person?.hash); }
  finally { checkingPasswords--; }
  // Checked again in case an admin removed them or changed the password in the meantime.
  if (!matches || access.passwordLogin(name)?.hash !== person.hash) {
    throw problem(401, 'That name and password don’t match. Check them and try again.');
  }
  guesses.clear(name);
  const account = accounts.create(accounts.keyFor('password', person.id));
  access.signedIn(person.id, account.key);
  const save = account.db.prepare('INSERT OR REPLACE INTO profile VALUES (?, ?)');
  save.run('login', person.id);
  save.run('name', person.name);
  startLogin(res, account);
  return send(res, 200, { signedIn: true });
}

function profileOf(account) {
  return Object.fromEntries(account.db.prepare('SELECT key, value FROM profile').all().map(row => [row.key, row.value]));
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function signInPage(res, problemCode) {
  const message = problemCode === 'not-allowed'
    ? 'Bob is invite-only, and that Google account hasn’t been invited yet. Ask the person in charge of Bob to invite your email address, then try again.'
    : problemCode === 'no-admin' ? 'Bob isn’t ready for sign-ins yet. The person setting it up needs to add their email as BOB_ADMIN_EMAILS in the server settings.'
    : problemCode === 'error' ? 'Google sign-in didn’t finish. Please try again.' : '';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(readFileSync(new URL('public/signin.html', import.meta.url), 'utf8')
    .replace('<!--message-->', message ? '<p class="signin-problem" role="alert">' + escapeHtml(message) + '</p>' : ''));
}
server.listen(port, host, () => console.log('Bob 2.0 is ready at ' + origin));
