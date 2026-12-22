// Another Gmail account, next to the main Google connection: the same mailbox methods as mailbox() in
// mail-accounts.mjs, and its calendars behind the same methods as googleCalendar() in google.mjs.
// It is stored like the other linked accounts, sealed in the person's own database.

import { b64, linkedId, unb64 } from './mail-accounts.mjs';
import { gmailLink, googleCalendar, mailFolders, modifyMessage, moveMessage, peekMessage, readAttachment, readMessage, refreshAccess,
  restoreMessage, saveDraft, searchMail, sendDraft, trashMessage, unreadMail } from './google.mjs';
import { gmailQuery } from './public/find-query.js';
import { tooBig } from './email-files.mjs';

const problem = (status, message, more) => Object.assign(new Error(message), { status, ...more });
const refreshing = new Map();

// `account.secret` is what Google gave: { value, expires, refresh, scope }. `broken` means Google no longer
// accepts it, and the person has to connect the account again.
async function access(account, save) {
  const ended = () => {
    if (!account.secret.broken) { account.secret = { ...account.secret, broken: true }; save(account); }
    return problem(401, account.email + ' needs to be connected again in Connections.');
  };
  if (account.secret.broken) throw ended();
  if (account.secret.expires > Date.now() + 60000) return { token: account.secret, ended };
  // Searching email and calendars at once shouldn't ask Google for several new keys.
  const key = account.id + ':' + account.secret.refresh;
  if (!refreshing.has(key)) refreshing.set(key, refreshAccess(account.secret).finally(() => refreshing.delete(key)));
  try { account.secret = await refreshing.get(key); }
  catch (error) {
    if ([400, 401].includes(error.status)) throw ended();
    throw problem(502, 'Google did not answer.');
  }
  save(account);
  return { token: account.secret, ended };
}

// Runs one request, and notices when Google has ended the connection.
async function ask(account, save, work) {
  const { token, ended } = await access(account, save);
  try { return await work(token); }
  catch (error) { throw error.status === 401 ? ended() : error; }
}

export function gmailBox(account, save) {
  const id = ref => linkedId(account.id, ref);
  const mail = async work => {
    try { return await ask(account, save, token => work(token.value)); }
    catch (error) {
      if (error.status === 404) throw problem(404, 'That email is no longer there.');
      throw error;
    }
  };
  const named = row => ({ ...row, id: id(row.id), url: row.url && gmailLink(row.url, account.email), mailbox: account.email });
  const opened = message => ({ ...named(message), account: account.id, me: account.email });
  const draft = message => mail(token => saveDraft(token, message)).catch(error => {
    if (error.status === 413) throw problem(413, tooBig, { plain: true });
    throw error.status ? error : problem(502, 'Gmail did not confirm the draft.');
  });
  return {
    search: async plan => (await mail(token => searchMail(token, plan.inbox ? '' : plan.query || gmailQuery({ terms: [], ...plan }) || 'in:inbox', plan.inbox === true))).map(named),
    read: async ref => opened(await mail(token => readMessage(token, ref))),
    unread: async (known, limit) => (await mail(token => unreadMail(token, ref => known(id(ref)), limit))).map(opened),
    modify: async (ref, add, remove) => ({ id: id(ref), ...await mail(token => modifyMessage(token, ref, add, remove)) }),
    peek: refs => mail(token => Promise.all(refs.map(async ref => ({ ...await peekMessage(token, ref), id: id(ref) })))),
    async move(ref, folder) { return { ...await mail(token => moveMessage(token, ref, folder)), id: id(ref) }; },
    async trash(ref) { await mail(token => trashMessage(token, ref)); return { id: id(ref) }; },
    async restore(ref) { await mail(token => restoreMessage(token, ref)); return { id: id(ref) }; },
    folders: () => mail(mailFolders),
    attachment: (ref, file) => mail(token => readAttachment(token, ref, file)),
    canAttach: true,
    draft: async message => id(await draft(message)),
    // The server only calls send() and trash() from an approval (approvals.mjs).
    async send(message) {
      const saved = await draft(message);
      try { await mail(token => sendDraft(token, saved)); }
      catch (error) {
        // Without an answer it may have gone out, which the server says in its own words.
        if (!error.status || error.status >= 500) throw problem(504, 'Gmail did not confirm the message.');
        throw problem(502, 'Gmail saved your email as a draft in ' + account.email + ' but did not send it. Open Gmail Drafts to send it.', { plain: true });
      }
    },
    calendar: linkedCalendar(account, save),
  };
}

// Google's event ids have characters a linked id can't, so they are wrapped.
function linkedCalendar(account, save) {
  const mine = event => ({ ...event, id: linkedId(account.id, b64(event.id)), ...(event.series ? { series: linkedId(account.id, b64(event.series)) } : {}) });
  const run = work => ask(account, save, token => work(googleCalendar(token, { name: account.email, prefix: account.email + ' · ' })));
  return {
    calendars: () => run(calendar => calendar.calendars()),
    events: async period => (await run(calendar => calendar.events(period))).map(mine),
    get: async ref => mine(await run(calendar => calendar.get(unb64(ref)))),
    save: async (event, options) => mine(await run(calendar => calendar.save({ ...event, id: event.id && unb64(event.id) }, options))),
    remove: (ref, version, options) => run(calendar => calendar.remove(unb64(ref), version, options)),
    respond: async (ref, answer) => mine(await run(calendar => calendar.respond(unb64(ref), answer))),
  };
}
