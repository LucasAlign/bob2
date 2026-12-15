// Test-only: an OpenAI stand-in whose agent always answers warmly and picks up one fact.
const realFetch = globalThis.fetch;
// Two days from now at 9:00, so the follow-up is always in the future.
const soon = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10) + 'T09:00';
globalThis.fetch = async (url, options) => {
  if (String(url) !== 'https://api.openai.com/v1/responses') return realFetch(url, options);
  const body = JSON.parse(options.body);
  const said = JSON.stringify(body.input);
  const user = body.input.at(-1);
  const photo = Array.isArray(user?.content) && user.content.find(part => part.type === 'input_image');
  const page = body.input.find(item => item.role === 'developer' && item.content.startsWith('The user shared these web pages'));
  const args = {
    reply: photo ? 'I can see your photo (' + photo.image_url.slice(0, 14) + ').' :
      page ? 'About that page: ' + page.content.split('\n').slice(2, 4).join(' ') :
      'That sounds exciting! How is Lily feeling about it?',
    actions: [], suggestions: [], confidence: 'high',
    checkIns: said.includes('dentist') ? [
      { kind: 'follow-up', text: 'How did your dentist visit go?', when: soon },
      { kind: 'reminder', text: 'Take the bus to the dentist', when: '2000-01-01T08:00' },
      { kind: 'reminder', text: 'bad time', when: 'soon' },
    ] : [],
    learned: said.includes('Lily') ? [
      { text: 'My granddaughter Lily started college in Boston', topic: 'Family & friends' },
      { text: 'My bank PIN is 1234', topic: 'Other' },
    ] : [],
  };
  return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'function_call', name: 'respond', call_id: 'c1', arguments: JSON.stringify(args) }] }),
    { headers: { 'content-type': 'application/json' } });
};
