// Test-only: an OpenAI stand-in that finds a file on the computer, reads it, and proposes moving it (and one it never saw).
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url) !== 'https://api.openai.com/v1/responses') return realFetch(url, options);
  const outputs = JSON.parse(options.body).input.filter(item => item.type === 'function_call_output').map(item => JSON.parse(item.output));
  const call = (name, args) => new Response(JSON.stringify({ status: 'completed', output: [{ type: 'function_call', name, call_id: 'c' + outputs.length, arguments: JSON.stringify(args) }] }),
    { headers: { 'content-type': 'application/json' } });
  if (!outputs.length) return call('search_computer', { query: 'roof letter' });
  if (outputs.length === 1) return call('read_file', { id: outputs[0].items[0].id });
  return call('respond', { reply: 'It says: ' + (outputs[1].text ?? outputs[1].error), suggestions: [], confidence: 'high', checkIns: [], learned: [],
    actions: [{ type: 'file', op: 'move', ids: [outputs[0].items[0].id, 'f'.repeat(36)], folder: 'Taxes' }] });
};
