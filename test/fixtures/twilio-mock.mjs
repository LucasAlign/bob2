// Test-only: a stand-in for Twilio's send-a-text API. Logs each text to TWILIO_MOCK_LOG.
import { appendFileSync } from 'node:fs';

const realFetch = globalThis.fetch;
const previous = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const address = String(url instanceof Request ? url.url : url);
  if (!address.startsWith('https://api.twilio.com/')) return (previous ?? realFetch)(url, options);
  const fields = Object.fromEntries(new URLSearchParams(String(options.body)));
  appendFileSync(process.env.TWILIO_MOCK_LOG, JSON.stringify({ url: address, auth: new Headers(options.headers).get('authorization'), ...fields }) + '\n');
  return new Response(JSON.stringify({ sid: 'SM' + 'a'.repeat(32), status: 'queued' }), { status: 201, headers: { 'content-type': 'application/json' } });
};
