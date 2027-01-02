// Texting Bob on a Twilio number: a person texts the number, Bob answers by text.
//
// Twilio sends each incoming text to POST /sms/twilio. Bob checks Twilio's signature, answers only
// the phone numbers listed in BOB_SMS_CONTACTS (each tied to one Bob sign-in), and replies through
// Twilio's API, so a slow answer never runs into Twilio's 15-second webhook limit.
// Texts from any other number get no reply at all, so strangers can't run up the bill.

import { createHmac, timingSafeEqual } from 'node:crypto';

const hour = 60 * 60 * 1000;

// "+1 (484) 218-4699" and "4842184699" both become "+14842184699". Returns '' for anything else.
export function normalPhone(value) {
  const digits = String(value ?? '').replace(/[^\d+]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  if (/^\d{10}$/.test(digits)) return '+1' + digits;
  if (/^1\d{10}$/.test(digits)) return '+' + digits;
  return '';
}

// BOB_SMS_CONTACTS="+16105550100=person@example.com, +14845550111=name": phone → Bob sign-in.
export function parseContacts(text) {
  const contacts = new Map();
  for (const entry of String(text ?? '').split(/[,;\n]/)) {
    const [phone, identity] = entry.split('=').map(part => part?.trim());
    const number = normalPhone(phone);
    if (number && identity) contacts.set(number, identity.toLowerCase());
  }
  return contacts;
}

export function smsConfig(env = process.env) {
  const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const from = normalPhone(env.TWILIO_PHONE_NUMBER);
  const contacts = parseContacts(env.BOB_SMS_CONTACTS);
  if (!accountSid || !authToken || !from || !contacts.size) return null;
  return { accountSid, authToken, from, contacts, timeZone: env.BOB_SMS_TIME_ZONE?.trim() || 'America/New_York' };
}

// Twilio's request signature: HMAC-SHA1 of the full URL plus every POST field, sorted by name.
export function twilioSignature(authToken, url, params) {
  const data = Object.keys(params).sort().reduce((all, key) => all + key + params[key], url);
  return createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}

export function validSignature(authToken, url, params, header) {
  if (typeof header !== 'string' || !header) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

// Keeps a text to about six SMS segments, cut at a sentence where possible.
export function fitText(text, limit = 900) {
  const clean = String(text ?? '').replace(/\s+\n/g, '\n').trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit - 1);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '), cut.lastIndexOf('\n'));
  return (end > limit / 2 ? cut.slice(0, end + 1) : cut.trimEnd()) + '…';
}

export async function sendTwilioText({ accountSid, authToken, from }, to, body, fetchImpl = fetch) {
  const response = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(accountSid + ':' + authToken).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ From: from, To: to, Body: body }).toString(),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Twilio refused the text' + (result.code ? ' (error ' + result.code + ')' : '') + ': ' + (result.message ?? response.status));
  return result.sid;
}

// ask(identity, text, history) answers as Bob for that person; send(to, body) sends a text.
export function smsChat({ config, ask, send, now = () => Date.now(), perHour = 30 }) {
  const chats = new Map(); // phone → { history, busy, recent }

  async function receive(params) {
    const from = normalPhone(params.From);
    const identity = config.contacts.get(from);
    if (!identity || normalPhone(params.To) !== config.from) return { ignored: true };
    const body = String(params.Body ?? '').trim().slice(0, 1600);
    if (!body) return { ignored: true };
    const chat = chats.get(from) ?? { history: [], busy: false, recent: [], at: 0 };
    chats.set(from, chat);
    const time = now();
    if (time - chat.at > 6 * hour) chat.history = []; // A new day's texts start a fresh conversation.
    chat.at = time;
    chat.recent = chat.recent.filter(at => at > time - hour);
    if (chat.recent.length >= perHour) return { limited: true };
    chat.recent.push(time);
    if (chat.busy) {
      await send(from, 'Still working on your last text. I’ll answer that one first.');
      return { busy: true };
    }
    chat.busy = true;
    try {
      let reply;
      try { reply = await ask(identity, body, chat.history.slice(-12)); }
      catch (error) {
        console.error('Text to Bob:', error.message);
        reply = 'Sorry, I hit a problem answering that. Try again in a minute.';
      }
      reply = fitText(reply || 'Sorry, I can’t answer right now.');
      chat.history.push({ role: 'user', text: body.slice(0, 1000) }, { role: 'assistant', text: reply.slice(0, 1000) });
      chat.history = chat.history.slice(-12);
      await send(from, reply);
      return { replied: true };
    } finally { chat.busy = false; }
  }

  return { receive, clear: () => chats.clear() };
}

export const emptyTwiml = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
