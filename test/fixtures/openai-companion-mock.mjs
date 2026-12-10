// Test-only: an OpenAI stand-in whose agent always answers warmly and picks up one fact.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url) !== 'https://api.openai.com/v1/responses') return realFetch(url, options);
  const body = JSON.parse(options.body);
  const said = JSON.stringify(body.input);
  const args = {
    reply: 'That sounds exciting! How is Lily feeling about it?',
    actions: [], suggestions: [], confidence: 'high',
    learned: said.includes('Lily') ? [
      { text: 'My granddaughter Lily started college in Boston', topic: 'Family & friends' },
      { text: 'My bank PIN is 1234', topic: 'Other' },
    ] : [],
  };
  return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'function_call', name: 'respond', call_id: 'c1', arguments: JSON.stringify(args) }] }),
    { headers: { 'content-type': 'application/json' } });
};
