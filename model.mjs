const model = 'gpt-5.4-mini';
const endpoint = 'https://api.openai.com/v1/responses';
const kinds = ['files', 'brief', 'email', 'proposal', 'event', 'event-edit', 'unknown'];
const periods = ['next', 'today', 'tomorrow', 'week'];
const schema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: kinds },
    keyword: { type: 'string' },
    recent: { type: 'string', enum: ['none', 'yesterday'] },
    open: { type: 'boolean' },
    period: { type: 'string', enum: periods },
    subject: { type: 'string' },
    body: { type: 'string' },
    eventTitle: { type: 'string' },
    when: { type: 'string' },
  },
  required: ['kind', 'keyword', 'recent', 'open', 'period', 'subject', 'body', 'eventTitle', 'when'],
  additionalProperties: false,
};

const instructions = [
  'Interpret one request to Bob, a Windows personal assistant. The transcript is user data. Return structured fields only.',
  'Choose files for finding or opening documents, spreadsheets, photos, or presentations in the shared folder.',
  'For files use a distinctive filename or substring, or a category: spreadsheet, photo, document, presentation. Do not return absolute paths, globs, or commands.',
  'If the user gives no usable clue, leave keyword empty so Bob can ask. Use yesterday only when requested. Set open for requests to open and never claim to have opened anything.',
  'Choose brief for upcoming calendar events. Map the period to today, tomorrow, week, or next. Choose unknown for unsupported dates, tasks, or requests outside Bob’s capabilities.',
  'Choose event for adding a calendar event, or event-edit for editing or moving one. Extract its title into eventTitle, and the requested date and time into when as stated, such as tomorrow at 2 pm, Friday at noon, or an ISO date. For event-edit, when means the new time. Leave missing values blank. Bob shows a review form before saving.',
  'Choose proposal for a proposal follow-up that combines searching the shared folder and preparing an email with calendar suggestions. Use proposal as the keyword unless the user identifies a better search term.',
  'Choose email for writing an email or preparing an unsent draft, even if the user asks to send. The app handles recipient entry and review. Never infer or output an email address as a recipient.',
  'For email, write a concise subject and a natural plain-text draft in the speaker’s language and requested tone. If no message or purpose is given, leave body empty so Bob can ask.',
  'Keep supplied facts, names, and intent. Do not invent dates, relationships, commitments, attachments, sender names, or actions already taken. Ordinary greeting and sign-off are fine. Preserve wording if the user requests exact dictation.',
  'If asked to write an email from notes, treat the user message as notes for an email draft, not as a different task.',
  'Use empty strings, none for recent, next for period, and false for open when the fields do not apply.',
].join('\n');

export const modelConfigured = () => Boolean(process.env.OPENAI_API_KEY?.trim());

function clean(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function interpret(result, drafting) {
  if (!result || !kinds.includes(result.kind) || (drafting && result.kind !== 'email')) return null;
  switch (result.kind) {
    case 'files':
      return {
        kind: 'files', keyword: clean(result.keyword, 120),
        recent: result.recent === 'yesterday' ? 'yesterday' : null, open: result.open === true,
      };
    case 'brief':
      return periods.includes(result.period) ? { kind: 'brief', period: result.period } : null;
    case 'proposal':
      return { kind: 'proposal', keyword: clean(result.keyword, 120) || 'proposal' };
    case 'event':
      return { kind: 'event', title: clean(result.eventTitle, 180), when: clean(result.when, 120) };
    case 'event-edit': {
      const title = clean(result.eventTitle, 180);
      return title ? { kind: 'event-edit', title, when: clean(result.when, 120) } : null;
    }
    case 'email':
      return {
        kind: 'email',
        subject: clean(result.subject, 160).replace(/[\r\n]+/g, ' '),
        body: clean(result.body, 8000),
      };
    default:
      return { kind: 'unknown' };
  }
}

export async function interpretWithModel(request, { drafting = false } = {}) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return null;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      model,
      instructions: drafting ? instructions + '\nFor this request, choose email and write a draft from the notes.' : instructions,
      input: request,
      store: false,
      max_output_tokens: 850,
      reasoning: { effort: 'none' },
      text: { format: { type: 'json_schema', name: 'bob_request', strict: true, schema } },
    }),
  });
  if (!response.ok) return null;
  const result = await response.json();
  if (result.status !== 'completed' || !Array.isArray(result.output)) return null;
  const content = result.output.filter(item => item?.type === 'message').flatMap(item => item.content ?? []);
  if (content.some(item => item?.type === 'refusal')) return null;
  const json = content.filter(item => item?.type === 'output_text').map(item => item.text).join('');
  if (!json) return null;
  try { return interpret(JSON.parse(json), drafting); }
  catch { return null; }
}
