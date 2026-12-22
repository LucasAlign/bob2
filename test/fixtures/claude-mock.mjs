// Test-only: a stand-in for the Claude Messages API. Logs each request body to CLAUDE_MOCK_LOG.
import { appendFileSync } from 'node:fs';

const realFetch = globalThis.fetch;
const reply = (content, stop = 'end_turn', model = 'claude-sonnet-5-5') => new Response(JSON.stringify({
  id: 'msg_' + Math.random().toString(16).slice(2), type: 'message', role: 'assistant', model, content, stop_reason: stop,
  stop_details: stop === 'refusal' ? { type: 'refusal', category: null, explanation: null } : null,
  usage: { input_tokens: 10, output_tokens: 10 },
}), { headers: { 'content-type': 'application/json', 'request-id': 'req_test' } });

globalThis.fetch = async (url, options = {}) => {
  const address = String(url instanceof Request ? url.url : url);
  if (!address.startsWith('https://api.anthropic.com/v1/messages')) return realFetch(url, options);
  const body = JSON.parse(options.body);
  if (process.env.CLAUDE_MOCK_LOG) appendFileSync(process.env.CLAUDE_MOCK_LOG, JSON.stringify({ url: address, headers: Object.fromEntries(new Headers(options.headers)), body }) + '\n');
  const said = JSON.stringify(body.messages);
  if (body.output_config?.format) {
    return reply([{ type: 'text', text: JSON.stringify({ kind: 'chat', keyword: '', recent: 'none', open: false, period: 'next', subject: '', body: '', eventTitle: '', when: '', fact: '', reply: 'Hello from Claude.' }) }]);
  }
  if (said.includes('please refuse') && body.model === 'claude-sonnet-5-5') return reply([], 'refusal');
  const last = body.messages.at(-1);
  const answered = Array.isArray(last.content) && last.content.some(block => block.type === 'tool_result');
  if (said.includes('calendar') && !answered) {
    return reply([{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 'toolu_1', name: 'get_calendar', input: { period: 'today' } }], 'tool_use', body.model);
  }
  const photo = Array.isArray(last.content) && last.content.find(block => block.type === 'image');
  const input = {
    reply: photo ? 'I can see your photo (' + photo.source.media_type + ').' : answered ? 'You have a busy day.' : 'Hi from ' + body.model + '.',
    actions: [], suggestions: ['Plan my day'], confidence: 'high',
    missing: /unsubscribe/i.test(JSON.stringify(last)) ? 'unsubscribe from emails' : '',
    learned: said.includes('Lily') ? [{ text: 'My granddaughter is Lily', topic: 'Family & friends' }] : [], checkIns: [],
  };
  return reply([{ type: 'tool_use', id: 'toolu_2', name: 'respond', input }], 'tool_use', body.model);
};
