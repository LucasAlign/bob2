// Turns everyday asks such as "the article I wrote last week" or "the email from Mark a month ago"
// into a search plan: words to match, kinds of file, a date window, a person, and where to look.

const day = 86400000;
const kinds = [
  ['document', /\b(?:article|essay|letter|story|stories|document|doc|docs|report|paper|notes?|write-?up|resume|cv|manuscript|draft|word file|pdf|poem|speech|newsletter|recipe)s?\b/gi],
  ['spreadsheet', /\b(?:spreadsheet|excel|sheet|workbook|budget sheet|csv)s?\b/gi],
  ['photo', /\b(?:photo|picture|pic|image|screenshot|snapshot)s?\b/gi],
  ['presentation', /\b(?:presentation|slides?|slideshow|power ?point|deck)s?\b/gi],
];
const emailWords = /\b(?:e-?mails?|mails?|messages?|inbox|gmail)\b/i;
const driveWords = /\b(?:google drive|my drive|drive|google docs?)\b/i;
const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const numbers = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, couple: 2, few: 3, several: 4 };
const stop = new Set(('i me my mine we our you your it its this that these those the a an and or of to in on at for with from by about ' +
  'find found finding look looking locate search searching get pull bring up show open where wheres is was were are be been ' +
  'can cant cannot couldnt could would will please help bob hey need want wrote write written made make created create ' +
  'saved save sent send got receive received had have has did do does dont lost misplaced remember something thing stuff ' +
  'one file files some any just now again still but so then there here what which who when how back last ago week weeks ' +
  'month months year years day days today yesterday recently recent earlier old older new newest latest the around ' +
  'computer pc laptop desktop folder somewhere think maybe ive im id idk anymore since before after ' +
  'called named titled said says email emails mail message messages inbox gmail drive google').split(' '));

const startOfDay = date => { const copy = new Date(date); copy.setHours(0, 0, 0, 0); return copy; };
const shift = (date, days) => new Date(startOfDay(date).getTime() + days * day);

// A deliberately generous window: people misremember dates, so "last week" looks back two weeks.
function window(text, now) {
  const phrase = text.toLowerCase();
  const today = startOfDay(now);
  if (/\btoday\b|\bthis morning\b|\bearlier today\b/.test(phrase)) return { since: today, until: null, label: 'today' };
  if (/\byesterday\b/.test(phrase)) return { since: shift(now, -1), until: today, label: 'yesterday' };
  if (/\bthis week\b/.test(phrase)) return { since: shift(now, -today.getDay() - 1), until: null, label: 'this week' };
  if (/\blast week\b|\ba week ago\b/.test(phrase)) return { since: shift(now, -14), until: shift(now, -3), label: 'last week' };
  if (/\bthis month\b/.test(phrase)) return { since: new Date(today.getFullYear(), today.getMonth(), 1), until: null, label: 'this month' };
  if (/\blast month\b/.test(phrase)) {
    return { since: shift(new Date(today.getFullYear(), today.getMonth() - 1, 1), -7), until: shift(new Date(today.getFullYear(), today.getMonth(), 1), 7), label: 'last month' };
  }
  if (/\blast year\b/.test(phrase)) return { since: new Date(today.getFullYear() - 1, 0, 1), until: new Date(today.getFullYear(), 0, 15), label: 'last year' };
  const ago = phrase.match(/\b(\d+|an?|one|two|three|four|five|six|couple|few|several)\s+(?:of\s+)?(day|week|month|year)s?\s+ago\b/);
  if (ago) {
    const count = Number(ago[1]) || numbers[ago[1]] || 1;
    const unit = { day: 1, week: 7, month: 30, year: 365 }[ago[2]];
    const center = count * unit;
    const spread = Math.max(2, Math.round(center * 0.5));
    return { since: shift(now, -(center + spread)), until: shift(now, -(center - spread) + 1), label: ago[0] };
  }
  if (/\b(?:recently|the other day|a few days|lately)\b/.test(phrase)) return { since: shift(now, -14), until: null, label: 'recently' };
  const month = months.findIndex(name => new RegExp('\\b(?:in |from |back in )?' + name + '\\b').test(phrase));
  if (month >= 0 && !/\bmay i\b/.test(phrase)) {
    const year = month > today.getMonth() ? today.getFullYear() - 1 : today.getFullYear();
    return { since: shift(new Date(year, month, 1), -3), until: shift(new Date(year, month + 1, 1), 3), label: 'in ' + months[month][0].toUpperCase() + months[month].slice(1) };
  }
  return { since: null, until: null, label: '' };
}

function holidayWindow(name, now) {
  const today = startOfDay(now);
  const recent = (month, date) => {
    let year = today.getFullYear();
    if (new Date(year, month, date) > today) year -= 1;
    return new Date(year, month, date);
  };
  const center = name.startsWith('christmas') || name === 'xmas' ? recent(11, 25) : name.startsWith('thanksgiving') ? recent(10, 26) :
    name.startsWith('easter') ? recent(3, 10) : name.startsWith('new year') ? recent(0, 1) : name.startsWith('halloween') ? recent(9, 31) :
    name.startsWith('valentine') ? recent(1, 14) : recent(6, 4);
  const label = name.replace(/^xmas$/, 'christmas');
  return { since: shift(center, -10), until: shift(center, 12), label: 'around ' + label[0].toUpperCase() + label.slice(1) };
}

export function parseFind(request, now = new Date()) {
  let text = ' ' + request.replace(/[’']/g, "'").replace(/[“”"]/g, '"') + ' ';
  const quoted = [...text.matchAll(/"([^"]{2,80})"/g)].map(match => match[1].trim());
  text = text.replace(/"[^"]*"/g, ' ')
    // "My whole hard drive" is a place to look, not Google Drive and not words to match.
    .replace(/\b(?:(?:in|on|through|all of)\s+)*(?:my |the |this )?(?:(?:whole|entire)\s+(?:computer|pc|laptop|(?:hard )?drive|machine)|hard ?(?:drive|disk))\b/gi, ' ');
  const source = emailWords.test(text) ? 'email' : driveWords.test(text) ? 'drive' : 'any';
  const found = new Set();
  for (const [kind, pattern] of kinds) {
    if (pattern.test(text)) found.add(kind);
    pattern.lastIndex = 0;
  }
  const holiday = text.match(/\b(christmas|xmas|thanksgiving|easter|new year'?s?|halloween|valentine'?s?|4th of july|fourth of july)\b/i)?.[1];
  const named = text.match(/\b(?:i |we )?sent\s+((?!(?:me|it|you|them|him|her|this|that|the|a|an)\b)[A-Z][\w.'-]*)/);
  const person = named?.[1] ?? text.match(/\b(?:from|by|sent by|to)\s+((?!(?:me|my|the|a|an|last|this|yesterday|today|work|home|google|gmail|drive|christmas|xmas|thanksgiving|easter|halloween)\b)[a-z][\w.'-]*(?:\s+(?!(?:about|last|this|a|an|the|from|on|in|ago|yesterday|today|that|which|who|i|regarding|re)\b)[A-Z][\w.'-]*)?)/i)?.[1] ?? '';
  const sentByMe = Boolean(named) || (/\b(?:i|we) (?:sent|wrote|emailed)\b/i.test(text) && source === 'email');
  const time = holiday ? holidayWindow(holiday.toLowerCase(), now) : window(text, now);
  let rest = text.replace(/\b(?:\d+|an?|one|two|three|four|five|six|couple|few|several)\s+(?:of\s+)?(?:day|week|month|year)s?\s+ago\b/gi, ' ')
    .replace(new RegExp('\\b(?:' + months.join('|') + ')\\b', 'gi'), ' ');
  const specific = [...text.matchAll(/\b(resume|cv|recipe|newsletter|poem|speech|invoice|manuscript)s?\b/gi)].map(match => match[1].toLowerCase());
  for (const [, pattern] of kinds) rest = rest.replace(pattern, ' ');
  rest += ' ' + specific.join(' ');
  if (holiday) rest = rest.replace(new RegExp('\\b' + holiday + '\\b', 'i'), ' ');
  if (named) rest = rest.replace(new RegExp('\\bsent\\s+' + named[1], 'i'), ' ');
  if (person) rest = rest.replace(new RegExp('\\b(?:from|by|sent by|to)\\s+' + person.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ');
  const terms = [...new Set([...quoted, ...rest.toLowerCase().replace(/[^\p{L}\p{N}\s.-]/gu, ' ').split(/\s+/)
    .map(word => word.replace(/^[.-]+|[.-]+$/g, '')).filter(word => word.length > 1 && !stop.has(word.replace(/'/g, '')))])].slice(0, 6);
  const kindList = [...found];
  const what = source === 'email' ? 'emails' : kindList.length === 1 ? { document: 'documents', spreadsheet: 'spreadsheets', photo: 'photos', presentation: 'presentations' }[kindList[0]] : 'files or emails';
  const label = [what, terms.length ? 'about “' + terms.join(' ') + '”' : '', person ? (sentByMe ? 'to ' : 'from ') + person : '', time.label].filter(Boolean).join(' ');
  return {
    terms, kinds: kindList, person, sentByMe, source, mailed: /\b(?:sent|emailed|mailed|forwarded)\b/i.test(text),
    since: time.since ? time.since.toISOString() : null, until: time.until ? time.until.toISOString() : null,
    label, timeLabel: time.label,
  };
}

// Widens a plan when nothing turned up, so Bob can offer "Look further back".
export function widen(plan, now = new Date()) {
  if (!plan.since) return null;
  const span = (plan.until ? Date.parse(plan.until) : now.getTime()) - Date.parse(plan.since);
  return { ...plan, since: new Date(Date.parse(plan.since) - Math.max(span * 2, 30 * day)).toISOString(), until: null,
    label: plan.label.replace(plan.timeLabel, '').trim() + ' (looking further back)', timeLabel: 'further back' };
}

// Builds a Gmail search query from a plan.
export function gmailQuery(plan) {
  const parts = [...plan.terms.map(term => /\s/.test(term) ? '"' + term.replace(/"/g, '') + '"' : term.replace(/[(){}:"]/g, ''))];
  if (plan.person) {
    const who = plan.person.replace(/[^\w.@' -]/g, '').trim();
    parts.push((plan.sentByMe ? 'to:' : 'from:') + (/\s/.test(who) ? '(' + who + ')' : who));
  }
  if (plan.sentByMe && !plan.person) parts.push('in:sent');
  const date = iso => { const value = new Date(iso); return value.getFullYear() + '/' + (value.getMonth() + 1) + '/' + value.getDate(); };
  if (plan.since) parts.push('after:' + date(plan.since));
  if (plan.until) parts.push('before:' + date(plan.until));
  return parts.join(' ').trim();
}

const extensions = {
  document: ['pdf', 'docx', 'doc', 'txt', 'md', 'rtf', 'odt', 'pages'],
  spreadsheet: ['xlsx', 'xls', 'csv', 'ods', 'numbers'],
  photo: ['png', 'jpg', 'jpeg', 'webp', 'heic', 'gif'],
  presentation: ['pptx', 'ppt', 'odp', 'key'],
};

export function kindOf(item) {
  if (item.source === 'email') return 'email';
  const mime = item.mime ?? '';
  if (/document|pdf|text/.test(mime)) return 'document';
  if (/spreadsheet|excel|csv/.test(mime)) return 'spreadsheet';
  if (/presentation|powerpoint/.test(mime)) return 'presentation';
  if (/^image\//.test(mime)) return 'photo';
  const extension = String(item.title ?? '').split('.').pop().toLowerCase();
  return Object.keys(extensions).find(kind => extensions[kind].includes(extension)) ?? 'file';
}

const fold = value => String(value ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

// Scores results from every source against the plan and keeps the best first.
// items: { source: 'file'|'email'|'drive', title, detail, preview, date, mime }
export function rankResults(items, plan) {
  const since = plan.since ? Date.parse(plan.since) : null;
  const until = plan.until ? Date.parse(plan.until) : null;
  const person = fold(plan.person);
  return items.flatMap(item => {
    if (since && item.date && item.date < since) return [];
    if (until && item.date && item.date >= until) return [];
    if (plan.source === 'email' && item.source !== 'email') return [];
    if (plan.kinds.length && item.source !== 'email' && !plan.kinds.includes(kindOf(item))) return [];
    // "The article I sent to the garden club" may be an email, so emails stay in when something was sent.
    if (plan.kinds.length && item.source === 'email' && plan.source !== 'email' && !plan.mailed) return [];
    const title = fold(item.title);
    const body = fold([item.detail, item.preview, item.snippet].join(' '));
    let score = 0;
    let missing = 0;
    for (const term of plan.terms.map(fold)) {
      if (title.includes(term)) score += 3;
      else if (body.includes(term)) score += 1;
      else missing++;
    }
    if (plan.terms.length && missing === plan.terms.length && !item.trusted) return [];
    if (person) {
      const who = fold(item.detail);
      if (person.split(/\s+/).every(part => who.includes(part))) score += 3;
      else if (item.source === 'email' && !item.trusted) return [];
    }
    return [{ ...item, kind: kindOf(item), score: score - missing }];
  }).sort((a, b) => b.score - a.score || (b.date || 0) - (a.date || 0));
}
