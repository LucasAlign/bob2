import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitText, normalPhone, parseContacts, sendTwilioText, smsChat, smsConfig, twilioSignature, validSignature } from '../sms.mjs';

test('signatures match Twilio’s published example and reject anything else', () => {
  const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
  const params = { CallSid: 'CA1234567890ABCDE', Caller: '+12349013030', Digits: '1234', From: '+12349013030', To: '+18005551212' };
  assert.equal(twilioSignature('12345', url, params), '0/KCTR6DLpKmkAf8muzZqo1nDgQ=');
  assert.equal(validSignature('12345', url, params, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='), true);
  assert.equal(validSignature('12345', url, { ...params, Digits: '9' }, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='), false);
  assert.equal(validSignature('wrong', url, params, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='), false);
  assert.equal(validSignature('12345', url, params, undefined), false);
  assert.equal(validSignature('12345', url, params, 'short'), false);
});

test('phone numbers, contacts and settings', () => {
  assert.equal(normalPhone('(484) 218-4699'), '+14842184699');
  assert.equal(normalPhone('1-484-218-4699'), '+14842184699');
  assert.equal(normalPhone('+442071234567'), '+442071234567');
  assert.equal(normalPhone('12345'), '');
  assert.deepEqual([...parseContacts(' 610-555-0100 = Ann@Example.com ; bad=x, +14845550111=gary\n=nobody')],
    [['+16105550100', 'ann@example.com'], ['+14845550111', 'gary']]);
  assert.equal(smsConfig({ TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't' }), null, 'off until every secret is set');
  const config = smsConfig({ TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_PHONE_NUMBER: '484 218 4699', BOB_SMS_CONTACTS: '6105550100=ann@example.com' });
  assert.equal(config.from, '+14842184699');
  assert.equal(config.timeZone, 'America/New_York');
});

test('long answers are trimmed at a sentence', () => {
  assert.equal(fitText('Short.'), 'Short.');
  const long = 'One sentence here. '.repeat(80);
  const cut = fitText(long);
  assert.ok(cut.length <= 900 && cut.endsWith('here.…'));
});

test('only listed numbers get answers, one at a time, with a fresh conversation each day', async () => {
  let now = Date.now();
  const sent = [], asked = [];
  let release;
  const config = { from: '+14842184699', contacts: parseContacts('+16105550100=ann@example.com') };
  const chat = smsChat({ config, now: () => now, perHour: 3,
    ask: async (identity, text, history) => { asked.push({ identity, text, history }); if (text === 'slow') await new Promise(r => { release = r; }); return 'Answer to ' + text; },
    send: async (to, body) => { sent.push({ to, body }); } });
  assert.deepEqual(await chat.receive({ From: '+19995550000', To: config.from, Body: 'hi' }), { ignored: true });
  assert.deepEqual(await chat.receive({ From: '+16105550100', To: '+15555550000', Body: 'hi' }), { ignored: true });
  assert.equal(sent.length, 0, 'strangers get no reply');
  await chat.receive({ From: '+16105550100', To: config.from, Body: 'hello' });
  assert.deepEqual(sent.at(-1), { to: '+16105550100', body: 'Answer to hello' });
  const slow = chat.receive({ From: '+16105550100', To: config.from, Body: 'slow' });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(await chat.receive({ From: '+16105550100', To: config.from, Body: 'again' }), { busy: true });
  release(); await slow;
  assert.equal(asked.at(-1).history.length, 2, 'earlier turns go along');
  assert.deepEqual(await chat.receive({ From: '+16105550100', To: config.from, Body: 'four' }), { limited: true });
  now += 7 * 60 * 60 * 1000;
  await chat.receive({ From: '+16105550100', To: config.from, Body: 'next day' });
  assert.equal(asked.at(-1).history.length, 0);
});

test('sending a text calls Twilio with the account’s own credentials', async () => {
  let call;
  const sid = await sendTwilioText({ accountSid: 'AC123', authToken: 'tok', from: '+14842184699' }, '+16105550100', 'Hi', async (url, options) => {
    call = { url, options }; return new Response(JSON.stringify({ sid: 'SM1' }), { status: 201 });
  });
  assert.equal(sid, 'SM1');
  assert.equal(call.url, 'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json');
  assert.equal(call.options.headers.Authorization, 'Basic ' + Buffer.from('AC123:tok').toString('base64'));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(call.options.body)), { From: '+14842184699', To: '+16105550100', Body: 'Hi' });
  await assert.rejects(sendTwilioText({ accountSid: 'AC1', authToken: 't', from: '+1' }, '+1', 'x',
    async () => new Response(JSON.stringify({ code: 30034, message: 'Unregistered number' }), { status: 400 })), /30034/);
});
