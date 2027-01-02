const emailPattern = /[\w.!#$%&'*+/=?^{}|~-]+@[\w-]+(?:\.[\w-]+)+/i;

import { grantPrefill, organizationOptions, organizations } from './grants.js';
import { forgetPhrase, rememberedPhrases, resolvePhrase, savePhrase, validPhrase } from './memory.js';
import { createFinder } from './find.js';
import { withApproval } from './approvals.js';
import { attachments, mentionsAttachment } from './attach.js';
import { parseFind } from './find-query.js';
import { byTopic } from './topics.js';
import { turnOnNotifications } from './push.js';
import { cacheFact, conversation, draftEmail, factFrom, facts, forgetFact, localHeadsUp, matchFact, recordTurn, rememberFact, userName, workSnapshot } from './conversation.js';

// Common misspellings and texting shortcuts, fixed before Bob reads a request.
const typos = [
  [/\b(?:remnd|remid|remin|reminde|rmind)\b/gi, 'remind'],
  [/\b(?:remeber|rember|rememeber|remembr)\b/gi, 'remember'],
  [/\b(?:tomorow|tommorow|tommorrow|tomorro|tomorrw|tmrw|tmrrw|2morrow|2moro)\b/gi, 'tomorrow'],
  [/\b(?:tonite|2nite)\b/gi, 'tonight'],
  [/\b(?:artical|articel|artcle|artice)\b/gi, 'article'],
  [/\b(?:emial|emal|emai|e-mial|emaill)\b/gi, 'email'],
  [/\b(?:emials|emals|emails?s)\b/gi, 'emails'],
  [/\b(?:calender|calander|calandar)\b/gi, 'calendar'],
  [/\b(?:documnet|docment|dokument)\b/gi, 'document'],
  [/\b(?:spreadsheat|spredsheet|spreadshet)\b/gi, 'spreadsheet'],
  [/\b(?:lettr|leter)\b/gi, 'letter'],
  [/\b(?:pils|pilss)\b/gi, 'pills'],
  [/\b(?:apointment|appointmant|appointmnet|apointmant|appt)\b/gi, 'appointment'],
  [/\b(?:docter|doctr)\b/gi, 'doctor'],
  [/\b(?:wensday|wednsday|wedensday)\b/gi, 'Wednesday'],
  [/\b(?:tuseday|tusday|teusday)\b/gi, 'Tuesday'],
  [/\b(?:thurday|thursdy|thrusday)\b/gi, 'Thursday'],
  [/\b(?:saterday|satuday)\b/gi, 'Saturday'],
  [/\b(?:cant|cnat)\b/gi, 'can\'t'],
  [/\bdont\b/gi, 'don\'t'],
  [/\bwheres\b/gi, 'where\'s'],
  [/\bwhats\b/gi, 'what\'s'],
  [/\b(?:pls|plz|pleas)\b/gi, 'please'],
  [/\bu\b/gi, 'you'],
  [/\bur\b/gi, 'your'],
];

export function tidyTypos(phrase) {
  return typos.reduce((text, [pattern, word]) => text.replace(pattern, word), phrase);
}

// Stop words that end whatever Bob was in the middle of.
export function isCancel(phrase) {
  return /^(?:(?:no|ok(?:ay)?|oh)[,.!]?\s+)?(?:cancel(?: (?:that|it|this))?|never ?mind|nevermind|stop(?: (?:that|it))?|forget (?:it|that)|start over|no thanks?|not now|don'?t|undo(?: (?:that|it))?)(?: please)?[.!]*$/i
    .test(phrase.trim());
}

// Strong signs of a common scam, used as a safety net when Bob's AI can't answer.
export function scamSigns(phrase) {
  const text = phrase.toLowerCase();
  const pay = /\b(?:gift ?cards?|itunes|google play cards?|wire (?:money|transfer)|western union|moneygram|bitcoin|crypto|zelle|venmo|cash ?app)\b/.test(text);
  const pressure = /\b(?:arrest|warrant|police|lawsuit|suspend(?:ed)?|frozen|locked|today|immediately|right away|urgent|within 24 hours)\b/.test(text);
  const official = /\b(?:irs|social security|medicare|the government|tax(?:es)?|microsoft|apple support|amazon|your bank|grandson|granddaughter|grandchild)\b/.test(text);
  const prize = /\b(?:you(?:'ve| have)? won|lottery|sweepstakes|prize|inheritance)\b/.test(text);
  return pay || prize || (official && pressure && /\b(?:pay|owe|send|money|fee|fine)\b/.test(text));
}

export function emailFrom(request) {
  const normalized = request.replace(/\bat sign\b/gi, '@')
    .replace(/([\w.+-]+)\s+at\s+([\w-]+)\s+dot\s+([\w-]+)/gi, '$1@$2.$3')
    .replace(/\s*@\s*/g, '@')
    .replace(/(@[\w.-]+)\s+dot\s+([\w-]+)/gi, '$1.$2');
  const matches = [...new Set((normalized.match(new RegExp(emailPattern.source, 'gi')) ?? []).map(value => value.toLowerCase()))];
  return matches.length === 1 ? matches[0] : '';
}

export function eventTiming(phrase, now = new Date()) {
  const iso = phrase.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const weekday = days.findIndex(day => new RegExp('\\b' + day + '\\b', 'i').test(phrase));
  const date = new Date(now);
  let day;
  if (iso && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 10) === iso) day = iso;
  else if (weekday >= 0 || /\b(today|tomorrow)\b/i.test(phrase)) {
    const offset = weekday >= 0 ? ((weekday - date.getDay() + 7) % 7 || (/\bnext\b/i.test(phrase) ? 7 : 0)) : /tomorrow/i.test(phrase) ? 1 : 0;
    date.setDate(date.getDate() + offset);
    day = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  }
  const clock = phrase.match(/\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
  const twentyFour = phrase.match(/\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/);
  let minute;
  if (clock && +clock[1] >= 1 && +clock[1] <= 12) minute = (+clock[1] % 12 + (/^p/i.test(clock[3]) ? 12 : 0)) * 60 + Number(clock[2] ?? 0);
  else if (twentyFour) minute = +twentyFour[1] * 60 + +twentyFour[2];
  else if (/\bnoon\b/i.test(phrase)) minute = 720;
  return { day, minute };
}

// "Remind me to call Mom at 5" or "remind me to take my pills in 2 hours" becomes a timed reminder
// that pops up. Without a time of day it stays a task with a due date, as before.
export function reminderIntent(phrase, now = new Date()) {
  // "Remind me tomorrow morning to call the doctor" reads the same as "remind me to call the doctor tomorrow morning".
  const early = phrase.match(/^((?:(?:hey )?bob[, ]+)?(?:please |can you |could you )?remind me )((?:(?:tomorrow|today|tonight|this|next|on|at)\b|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|in \S+ (?:minutes?|mins?|hours?|hrs?|days?)\b)[^]*?) to (.+?)([.!?]?)$/i);
  if (early) phrase = early[1] + 'to ' + early[3] + ' ' + early[2] + early[4];
  const match = phrase.match(/^(?:(?:hey )?bob[, ]+)?(?:please |can you |could you )?remind me (?:to |about |that )?(.+?)[.!?]?$/i);
  if (!match) return null;
  const words = match[1];
  const relative = words.match(/\s+in\s+(an?|\d{1,3})\s+(minutes?|mins?|hours?|hrs?|days?)$/i);
  if (relative) {
    const count = /^an?$/i.test(relative[1]) ? 1 : Number(relative[1]);
    const unit = /^m/i.test(relative[2]) ? 60000 : /^h/i.test(relative[2]) ? 3600000 : 86400000;
    return { kind: 'reminder', text: tidyReminder(words.slice(0, relative.index)), due: now.getTime() + count * unit };
  }
  const tail = words.match(/\s+((?:(?:at|on|by|this|next|tomorrow|today|tonight)\b.*)|(?:(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b.*)|\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.))$/i);
  if (!tail) return null;
  // "at 5" with no am/pm: 1–7 means afternoon or evening, 8–11 morning, 12 noon.
  const when = tail[1].replace(/\bat (\d{1,2})(?::(\d{2}))?(?!\s*(?::|\d|a\.?m|p\.?m))/i, (all, hour, minute) =>
    'at ' + hour + (minute ? ':' + minute : '') + (Number(hour) >= 1 && Number(hour) <= 7 ? ' pm' : Number(hour) === 12 ? ' pm' : ' am'));
  const timing = eventTiming(when.replace(/\btonight\b/i, 'today 7 pm').replace(/\bthis morning\b/i, 'today 9 am').replace(/\bthis afternoon\b/i, 'today 2 pm').replace(/\bthis evening\b/i, 'today 6 pm')
    .replace(/\bmorning\b/i, '9 am').replace(/\bafternoon\b/i, '2 pm').replace(/\bevening\b/i, '6 pm'), now);
  if (timing.minute === undefined && !timing.day) return null;
  // A day without a time ("on Thursday") reminds that morning at 9, so it still pops up.
  if (timing.minute === undefined) timing.minute = 9 * 60;
  const date = timing.day ? new Date(timing.day + 'T00:00') : new Date(now.getFullYear(), now.getMonth(), now.getDate());
  date.setMinutes(timing.minute ?? 9 * 60);
  if (!timing.day && date <= now) date.setDate(date.getDate() + 1);
  return { kind: 'reminder', text: tidyReminder(words.slice(0, tail.index)), due: date.getTime() };
}

// "Take my pills" reads back as "take your pills".
export function yours(text) {
  const value = text.replace(/\bmy\b/gi, 'your').replace(/\bmine\b/gi, 'yours').replace(/\bI am\b|\bI'm\b/g, 'you are').replace(/\bme\b/gi, 'you').replace(/\bI\b/g, 'you');
  return value ? value[0].toLowerCase() + value.slice(1) : value;
}

function tidyReminder(text) {
  const value = text.trim().replace(/^to\s+/i, '');
  return value ? value[0].toUpperCase() + value.slice(1) : '';
}

export function intentFor(request, now = new Date()) {
  const phrase = request.trim();
  const recipient = emailFrom(phrase);
  const teaching = phrase.match(/^when i say\s+(.+?),?\s+(?:i mean|remember that i mean)\s+(.+?)[.!?]?$/i);
  if (teaching) {
    const unquote = part => part.trim().replace(/^["“]|["”]$/g, '').trim();
    return { kind: 'teach', phrase: unquote(teaching[1]), meaning: unquote(teaching[2]) };
  }
  if (/^teach (?:bob |you )?(?:a |my )?phrase[.!?]?$/i.test(phrase)) return { kind: 'teach' };
  if (/^(?:show|list|open)(?: me)? (?:my )?(?:learned|remembered) phrases[.!?]?$/i.test(phrase)) return { kind: 'phrases' };
  if (/^(?:hey bob[, ]+)?what do you (?:know|remember) about me\??$|^(?:show|list)(?: me)? (?:the )?(?:things you know about me|what you know about me)[.!?]?$/i.test(phrase)) {
    return { kind: 'facts' };
  }
  const forget = phrase.match(/^(?:hey bob[, ]+)?(?:please )?forget (?:that |about )?(.+?)[.!]?$/i)?.[1];
  if (forget && !/^(?:(?:the|this|that|my) )?(?:phrase|answer)\b|^(?:it|that|this|everything|all of it|all)$/i.test(forget)) return { kind: 'forget-fact', words: forget };
  const fact = factFrom(phrase);
  if (fact) return { kind: 'remember', fact };
  const reminder = reminderIntent(phrase, now);
  if (reminder) return reminder;
  const polite = phrase.replace(/[’‘]/g, "'").replace(/^(?:(?:can|could|would|will) you |please |hey bob[, ]+|bob[, ]+)+/i, '');
  if (/^(?:turn (?:on|off)|enable|disable|stop|start|change|set up|open|show(?: me)?)\s+(?:the |my |all )?(?:push )?(?:notifications?|alerts?)(?: settings?)?[.!?]?$|^(?:notify|alert) me[.!?]?$|^(?:push )?notifications?[.!?]?$/i.test(polite)) return { kind: 'view', view: 'notifications' };
  if (/^(?:sort|triage|go through|sift through|prioriti[sz]e)\s+(?:through )?(?:my |the )?(?:new )?(?:e-?mails?|inbox|mail)(?: for me)?[.!?]?$|^(?:what'?s|what is|which e-?mails? (?:is|are)|show me what'?s)\s+important\s*(?:in my (?:e-?mails?|inbox|mail))?[.!?]?$|^(?:open|show(?: me)?)\s+(?:my |the )?(?:sorted|important) (?:e-?mails?|mail)[.!?]?$/i.test(polite)) return { kind: 'view', view: 'sorted' };
  const work = productivityIntent(phrase, now);
  if (work) return work;
  // The chat is the only front door. Explicit requests for an existing tool
  // open that tool, while action requests continue through the normal agent.
  const toolName = polite.replace(/[?!.]+$/, '').match(/^(?:open|show(?: me)?|view|go to)\s+(?:my |the |bob's )?(.+)$/i)?.[1]?.toLowerCase();
  const chatTools = { calendar: 'calendar', notes: 'notes', workflows: 'workflows',
    routines: 'workflows', 'work queue': 'queue', queue: 'queue', memory: 'memory',
    devices: 'devices', 'linked devices': 'devices', 'search work': 'work-search',
    'work search': 'work-search', settings: 'connections', connections: 'connections',
    grants: 'grants', 'grant applications': 'grants', 'saved work': 'saved',
    'saved drafts': 'saved', 'quick links': 'shortcuts', shortcuts: 'shortcuts',
    notifications: 'notifications', 'proactive updates': 'notifications',
    today: 'today', activity: 'activity', projects: 'projects', tasks: 'projects',
    'projects & tasks': 'projects', 'sorted emails': 'sorted', 'sorted email': 'sorted' };
  if (toolName && Object.hasOwn(chatTools, toolName)) return { kind: 'view', view: chatTools[toolName] };
  const grant = /\b(?:grant applications?|grant forms?|apply for (?:a |the )?grant|(?:train|teach)\b.+\b(?:organizations?|nonprofits?)|organi[sz]ation profiles?)\b/i.test(phrase);
  const publicUrl = phrase.match(/https?:\/\/[^\s<>"“”]+/i)?.[0];
  const browse = /^(?:(?:can|could|would) you |please |hey bob[, ]+)*(?:open|inspect|visit|browse|show me|go to)\s+(?:(?:the |a |this )?(?:website|web ?page|public page|link|form)\b|https?:\/\/)/i.test(phrase);
  if (publicUrl && (grant || browse || publicUrl === phrase)) return { kind: 'public-page', url: publicUrl };
  if (/\b(?:help(?: me)?(?: to)? fill(?: out| in)?|auto[ -]?fill|fill(?: out| in)?|help me with)\s+(?:this|the open|my open)\s+grant\b/i.test(phrase) ||
      /\b(?:auto[ -]?fill|fill(?: out| in)?)\b.+\bgrant\b.+\b(?:this|the|my) tab\b/i.test(phrase)) return { kind: 'live-grant' };
  if (grant) return { kind: 'view', view: 'grants' };
  if (browse) return { kind: 'public-page' };
  if (/\bbrowser registration\b/i.test(phrase) || /\b(?:find|open|fill(?: out)?|try|help(?: me)? with)\b.+\bregistration form\b/i.test(phrase)) {
    const name = phrase.match(/(?:\bname\s*[:=]\s*|\bname is\s+)([^,;\n]+?)(?=\s+(?:and )?email\b|[,;\n]|$)/i)?.[1]?.trim();
    return { kind: 'browser', name, recipient, session: /\bafternoon\b/i.test(phrase) ? 'afternoon' : 'morning' };
  }
  if (/\bproposal\b/i.test(phrase) && /\bfollow[ -]?up\b/i.test(phrase)) {
    const name = phrase.match(/(?:called|named|file name contains)\s+["“]?([^"”,]+?)(?=\s+(?:and|then|for|to)\b|[.!?]?$)/i);
    return { kind: 'proposal', recipient, keyword: name?.[1].trim() ?? 'proposal' };
  }
  if (findRequest(phrase)) return { kind: 'find' };
  if (/^(?:(?:can|could|would) you |please )?(?:what'?s new in|what'?s in|check|show me|open|read|look at|go through|anything new in|any new)\s+(?:my |the )?(?:e-?mails?|inbox|mail)\??$|^(?:do i have|did i get) (?:any )?(?:new )?(?:e-?mails?|mail)\??$/i.test(phrase.replace(/[’‘]/g, "'"))) return { kind: 'inbox' };
  // Writing an email starts with asking for one ("email Jo", "write a message to Mark", "send an email…").
  // Questions and other mentions of email ("how do I get my email on here?") are not a request to write one.
  const writing = phrase.replace(/^(?:(?:can|could|would|will) you |please |hey bob[, ]+|bob[, ]+|i (?:want|need|would like) to |help me )+/i, '');
  if (/^(?:draft|compose|write|send|e-?mail|reply|respond)\b/i.test(writing) &&
      /\b(email|e-mail|message|write to|reply|respond)\b/i.test(writing) && !/^(?:e-?mail|reply|respond)\s+(?:me|on|here|setup|set up|settings?)\b/i.test(writing)) {
    const message = phrase.match(/\b(?:saying|say|with the message|tell (?:him|her|them)(?: that)?)\s+(.+)/is)?.[1] ?? '';
    const topic = phrase.match(/\b(?:subject(?: line)?(?: is| should be)?|about)\s*[:]?\s*(.+?)(?=\s+(?:saying|with the message|tell (?:him|her|them))\b|$)/is)?.[1] ?? '';
    return { kind: 'email', recipient, subject: topic.slice(0, 160), body: message };
  }
  const command = phrase.replace(/^(?:(?:can|could|would) you |please |hey bob[, ]+)+/i, '').replace(/[?!.]+$/, '');
  if (/^(?:open|show(?: me)?|view|go to)\s+(?:my |the )?(?:bob(?:’s|'s) )?(?:file manager|file explorer|windows explorer|shared folder|files folder|bob folder)$/i.test(command)) return { kind: 'folder' };
  const tools = { calendar: 'calendar', 'quick links': 'shortcuts', shortcuts: 'shortcuts', 'saved work': 'saved', 'saved drafts': 'saved', connections: 'connections', settings: 'connections' };
  // "Connect to Outlook", "use Gary's Outlook on this computer": starts connecting it, so the question really appears.
  const outlook = command.match(/^(?:i (?:want|need|would like)(?: you)? to |help me )?(?:connect|link|hook up|add|set up|use|access)\s+(?:bob |you |yourself )?(?:up )?(?:to |with )?(?:(?:my|the|an?|his|her|their|\w+['’]?s)\s+)?(?:work )?(?:microsoft )?outlook((?:\s+(?:office|2019|e-?mails?|account|mail|inbox|program|app))*(?:\s+(?:on|from)\s+(?:my|this|the|his|her|their|\w+['’]?s)\s+(?:computer|pc|laptop|desktop|machine))?)$/i);
  if (outlook) return { kind: 'outlook', computer: /2019|program|computer|pc|laptop|desktop|machine/i.test(outlook[1]) };
  // "Look through my whole hard drive", "let Bob use all my files": starts asking on the computer.
  if (/^(?:i (?:want|need|would like)(?: you| bob)? to |let (?:bob|yourself) |help me )?(?:have |get )?(?:full |complete )?(?:access(?: to)?|use|search|look (?:through|thru|at|in)|go through|scan|see)\s+(?:in |on )?(?:all (?:of )?(?:my |the )?(?:files|computer)|everything on my (?:computer|pc)|(?:my |the |this )?(?:(?:whole|entire) (?:computer|pc|laptop|(?:hard )?drive)|hard ?(?:drive|disk)))(?:\s+on (?:my|this) (?:computer|pc|laptop))?$/i.test(command)) return { kind: 'all-files' };
  // "Connect my Yahoo", "link my email", "add my Hotmail account".
  if (/^(?:i (?:want|need|would like) to |help me )?(?:connect|link|hook up|add|set up)\s+(?:to\s+)?(?:my |an? |the )?(?:other |work )?(?:outlook|hotmail|gmail|yahoo|icloud|aol|e-?mail)(?:\s+(?:e-?mail|account|mail|inbox))*$/i.test(command)) return { kind: 'view', view: 'connections' };
  const openTool = command.match(/^(?:open|show(?: me)?|view|go to)\s+(?:my |the )?(.+)$/i)?.[1]?.toLowerCase();
  if (openTool && Object.hasOwn(tools, openTool)) return { kind: 'view', view: tools[openTool] };
  if (openTool && ['gmail', 'google calendar', 'mail', 'notes'].includes(openTool)) {
    const name = { gmail: 'Email', 'google calendar': 'Calendar', mail: 'Email', notes: 'Notes' }[openTool];
    return { kind: 'shortcut', name };
  }
  const namedShortcut = command.match(/^open\s+(?:my\s+)?(.+?)\s+shortcut$/i)?.[1];
  if (namedShortcut) return { kind: 'shortcut', name: namedShortcut };
  const edit = command.match(/^(?:edit|move|reschedule)\s+(?:the |my )?(.+?)(?:\s+to\s+(.+))?$/i);
  if (edit) {
    const title = edit[1].replace(/^event\s+(?:called|named)\s+/i, '').replace(/["“”]/g, '').trim();
    return { kind: 'event-edit', title, ...eventTiming(edit[2] ?? '', now) };
  }
  // "Delete the dentist appointment", "take book club off my calendar". Emails and files are never matched here.
  const remove = command.match(/^(?:delete|cancel|remove|take)\s+(?:the |my )?(?:(?:event|appointment|meeting)\s+(?:called|named)\s+)?(.+?)(\s+(?:event|appointment|meeting))?(\s+(?:from|off|on)\s+(?:my |the )?calendar)?$/i);
  if (remove && (remove[2] || remove[3] || /\b(?:event|appointment|meeting)\s+(?:called|named)\b/i.test(command)) && !/\b(?:e-?mails?|messages?|files?)\b/i.test(remove[1])) {
    return { kind: 'event-delete', title: remove[1].replace(/["“”]/g, '').trim() };
  }
  const create = command.match(/^(?:schedule|add|create|put|set up|book)\s+(.+)$/i);
  if (create && (/^(?:schedule|book)\b/i.test(command) || /\b(event|appointment|meeting|on (?:my |the )?calendar)\b/i.test(command))) {
    const title = create[1].replace(/^(?:(?:a|an|the)\s+)?event(?:\s+(?:called|named))?\b\s*/i, '')
      .replace(/\s+on (?:my |the )?calendar\b/ig, '')
      .replace(/(?:^|\s+)(?:on |for )?(?:today|tomorrow|(?:next |this )?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)|\d{4}-\d{2}-\d{2})\b.*$/i, '')
      .replace(/\s+at\s+(?:noon|\d.+)$/i, '').replace(/^(?:a|an)\s+/i, '').trim();
    return { kind: 'event', title, ...eventTiming(command, now) };
  }
  if (/\b(calendar|schedule|meetings?|appointments?|agenda|upcoming|coming up|on my day|what.+ tomorrow|what.+ today)\b/i.test(phrase) &&
      !/\b(find|open|locate)\b.+\b(file|spreadsheet|document|photo)\b/i.test(phrase)) {
    const period = /\btomorrow\b/i.test(phrase) ? 'tomorrow' : /\btoday\b/i.test(phrase) ? 'today' :
      /\bweek\b/i.test(phrase) ? 'week' : 'next';
    return { kind: 'brief', period };
  }
  const file = phrase.match(/\b(find|open|locate|look for|show me|bring up|pull up)\b\s*(.*)/i);
  if (file) {
    const recent = /\byesterday\b/i.test(file[2]) ? 'yesterday' : null;
    const quoted = file[2].match(/["“]([^"”]+)["”]/)?.[1];
    let keyword = quoted ?? file[2].replace(/[?!.,]+$/, '')
      .replace(/^(?:(?:the|my|a|an|latest|newest|recent)\s+)+/i, '')
      .replace(/\s+(?:(?:that )?I (?:worked on|edited|used)|from|on)?\s*yesterday\b.*$/i, '')
      .replace(/\s+(?:on my (?:computer|pc)|for me|please|in (?:Word|Excel|PowerPoint))(?:\s*[,!.]*)$/i, '')
      .replace(/^(?:file|document|spreadsheet|photo|presentation)\s+(?:called|named)\s+/i, '').trim();
    if (!quoted) keyword = keyword.replace(/\s+(?:file|spreadsheet|document|photo|presentation)$/i, '');
    if (/^(files?|stuff|something)$/i.test(keyword)) keyword = '';
    if (/^(spreadsheets|photos|documents|presentations)$/i.test(keyword)) keyword = keyword.toLowerCase().slice(0, -1);
    return { kind: 'files', keyword: keyword.slice(0, 120), recent, open: /^(open|bring up|pull up)$/i.test(file[1]) };
  }
  return { kind: 'unknown' };
}

// Everyday ways of asking Bob to find something on the computer or in email.
export function findRequest(phrase) {
  const ask = phrase.replace(/[’‘]/g, "'").replace(/^(?:(?:can|could|would|will) you |please |hey bob[, ]+|bob[, ]+)+/i, '').trim();
  if (/\b(?:calendar|schedule|agenda|meetings?|appointments?|events?)\b/i.test(ask) && !/\b(?:file|document|e-?mail|message|photo|spreadsheet)\b/i.test(ask)) return false;
  if (/^(?:help me )?(?:find|locate|look for|search for|track down|dig up|pull up|bring up)\b/i.test(ask)) return true;
  if (/^(?:search|look (?:through|thru|in|on))\s+(?:(?:my|the|this|all my)\s+)?(?:(?:whole|entire)\s+)?(?:computer|pc|laptop|files|documents|hard ?(?:drive|disk)|drive)\s+for\b/i.test(ask)) return true;
  if (/\b(?:can'?t|cannot|can not|couldn'?t|could not|unable to) (?:find|locate)\b|\b(?:lost|misplaced)\b/i.test(ask)) return true;
  if (/^where(?:'s| is| are| did (?:i|we) (?:put|save|leave)|’s)\b/i.test(ask)) return true;
  if (/^(?:open|show me)\s+(?:the |my |that |this )?(?:e-?mail|message|letter|article|document|photo|picture|spreadsheet)\b/i.test(ask)) return true;
  if (/^what(?:'s| does| did| is in)\s+(?:my|the|that)\s+.{0,40}\b(?:letter|e-?mail|bill|document|note)\s+(?:say|about)\b/i.test(ask)) return true;
  // "Did Mark ever email me about the roof?" and "the article I sent to the garden club".
  if (/^(?:did|has|have)\s+(?!i\b|you\b)[\w' ]{1,40}?\s+(?:ever\s+)?(?:e-?mail(?:ed)?|write|written|wrote|send|sent)\s+me\b/i.test(ask)) return true;
  if (/^(?:the|that|my)\s+(?:article|letter|e-?mail|message|document|file|photo|picture|spreadsheet|thing|story|recipe|note)\b.*\bi\s+(?:wrote|sent|made|saved|got|typed|was working on|worked on)\b/i.test(ask)) return true;
  return false;
}

// "Move the roof estimate file to Taxes", "delete the old budget spreadsheet": only when it is clearly about a file.
export function fileChange(phrase) {
  const ask = phrase.replace(/[’‘]/g, "'").replace(/^(?:(?:can|could|would|will) you |please |hey bob[, ]+|bob[, ]+)+/i, '').replace(/[.!?]+$/, '').trim();
  const about = /\b(?:files?|documents?|spreadsheets?|photos?|pictures?|pdfs?|letters?|articles?|resume|presentations?)\b/i;
  if (/\b(?:e-?mails?|messages?|inbox|calendar|event|appointment|meeting)\b/i.test(ask)) return null;
  const move = ask.match(/^(?:move|put)\s+(.+)\s+(?:in|into|to|inside)\s+(?:my |the )?(.+?)(\s+folder)?$/i);
  if (move && (about.test(move[1]) || move[3])) return { op: 'move', what: move[1], folder: move[2] };
  const gone = ask.match(/^(?:delete|erase|throw (?:away|out)|get rid of|recycle)\s+(.+)$/i);
  return gone && about.test(gone[1]) ? { op: 'delete', what: gone[1] } : null;
}

function productivityIntent(phrase, now) {
  const command = phrase.replace(/^(?:(?:can|could|would) you |please |hey bob[, ]+)+/i, '').replace(/[?!.]+$/, '');
  const work = (action, options = {}) => ({ kind: 'productivity', action, ...options });
  if (/^(?:open|show)(?: me)? (?:bob['’]s |my |the )?(?:work queue|memory)$|^what do you remember$/i.test(command)) {
    return { kind: 'view', view: /queue$/i.test(command) ? 'queue' : 'memory' };
  }
  if (/\bgrants?\b/i.test(command) && /\b(?:deadlines?|attachments?)\b/i.test(command)) {
    const weekly = command.match(/\bevery\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
    if (weekly || /\b(?:weekly|schedule)\b/i.test(command)) {
      const { minute } = eventTiming(command, now);
      const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
      return work('grant-schedule', {
        weekday: weekly ? weekdays.indexOf(weekly[1].toLowerCase()) : undefined,
        time: minute === undefined ? undefined : String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0'),
      });
    }
    if (/^(?:check|show|what|which)\b/i.test(command)) return work('grant-check');
  }
  if (/^(?:check|show|open)(?: me)? (?:my |the )?(?:gmail )?inbox$/i.test(command)) return work('inbox');
  if (/^(?:open|show)(?: me)? (?:my )?(?:linked devices|workflows|bob['’]s notes)$/i.test(command)) {
    const view = /devices$/i.test(command) ? 'devices' : /notes$/i.test(command) ? 'notes' : 'workflows';
    return { kind: 'view', view };
  }
  const note = command.match(/^(?:take a note|make a note|save a note)(?:\s*(?::|saying|that)\s*([\s\S]+))?$/i);
  if (note) return work('note', { text: note[1] ?? '' });
  const workflow = command.match(/^(?:run|start)(?: my| the)? workflow\s+(.+)$/i);
  if (workflow) return work('workflow', { name: workflow[1] });
  const external = command.match(/^(?:search (?:my )?(gmail|google drive|drive) for|find (?:an? |the )?(email|drive file) (?:about|called))\s+(.+)$/i);
  if (external) return work('search', { query: external[3].slice(0, 120),
    provider: /gmail|email/i.test(external[1] ?? external[2]) ? 'mail' : 'drive' });
  if (/^undo (?:the |my |that )?(?:last )?calendar move$/i.test(command)) return work('calendar-undo');
  if (/^(?:what did you change|show (?:me )?(?:my |your |the )?activity|open activity)$/i.test(command)) return work('activity');
  if (/^(?:take care of|work on|open|start) (?:the )?first (?:one|item|task)$/i.test(command)) return work('first');
  if (/\b(?:weekly|friday) (?:status )?(?:update|report)\b/i.test(command) && /^(?:get|draft|prepare|write|make)\b/i.test(command)) return work('weekly-update');
  if (/^(?:who|what) am i waiting on$|^(?:show|list)(?: me)?(?: my)? (?:waiting tasks|follow-ups)$/i.test(command)) return work('today', { period: 'waiting' });
  if (/^(?:what needs my attention(?: today| this week)?|what(?:’|'| i)?s due(?: today| this week(?:,? and who am i waiting on)?)?|plan my day|open today|show (?:me )?today)$/i.test(command)) {
    return work('today', { period: /week/i.test(command) ? 'week' : 'today' });
  }
  if (/^(?:open|show|list)(?: me)?(?: my)? (?:projects|tasks|projects and tasks)$/i.test(command)) return work('projects');
  const search = command.match(/^(?:search (?:my |saved )?work for|find in (?:my )?(?:work|projects|grants))\s+(.+)$/i);
  if (search) return work('search', { query: search[1].slice(0, 120) });
  if (/^turn (?:these |my |the )?(?:meeting )?notes into a project\b/i.test(command)) {
    return work('project', { notes: command.match(/:\s*([\s\S]+)/)?.[1] ?? '' });
  }
  const project = command.match(/^(?:(?:create|start|add) (?:a |new |a new )?project|new project)(?:\s+(?:called |named )?(.+))?$/i);
  if (project) return work('project', { title: project[1] });
  const waiting = command.match(/^i(?:['’]m| am) waiting on (.{1,120}?) (?:for|to) (.+)$/i);
  if (waiting) return work('task', { title: waiting[2], owner: waiting[1], state: 'Waiting' });
  const task = command.match(/^(?:remind me to|add (?:a |the )?task(?: called| to)?|make a to-do(?: to)?|track a follow-up to)\s+(.+)$/is);
  if (task) {
    const deadline = task[1].match(/\s+(?:(?:on|by|due)\s+)?((?:next |this )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|today|tomorrow|\d{4}-\d{2}-\d{2})(?:\s+at .+)?$/i);
    const timing = deadline ? eventTiming(deadline[1], now) : {};
    return work('task', { title: timing.day ? task[1].slice(0, deadline.index) : task[1], due: timing.day });
  }
}

// "today at 5:00 PM", "tomorrow at 9:00 AM", "on Friday, December 12 at 2:00 PM".
export function whenLabel(time, now = new Date()) {
  const date = new Date(time);
  const clock = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const startOf = value => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((startOf(date) - startOf(now)) / 86400000);
  if (days === 0) return 'today at ' + clock;
  if (days === 1) return 'tomorrow at ' + clock;
  return 'on ' + date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + ' at ' + clock;
}

const periods = { today: 'today', tomorrow: 'tomorrow', week: 'over the next seven days', next: 'coming up next' };

export async function waitForWindows(api, id, wait = 65000) {
  const end = Date.now() + wait;
  while (Date.now() < end) {
    const { result } = await api('search?id=' + encodeURIComponent(id));
    if (result?.error) throw new Error(result.error);
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('Windows took too long to respond.');
}

export function createEveryday({ $, api, filesAccess, refresh, openView, openFolder, getShortcut, prepareEvent, removeEvent, modelEnabled, submitProposal, openLiveGrant, openProductivity, onTurn, logAsk = () => null }) {
  function make(tag, label) {
    const node = document.createElement(tag);
    if (label) node.textContent = label;
    return node;
  }
  const content = $('answer-content');
  const status = $('answer-status');
  const demoMode = () => $('demo').checked;
  let followUp;

  let summary;

  async function interpret(request, drafting = false, history = []) {
    if (!modelEnabled()) return null;
    try {
      const { intent } = await api('interpret', {
        request, drafting, history, facts: facts().map(row => row.text),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      return intent?.kind === 'unknown' ? null : intent;
    } catch { return null; }
  }

  function say(text) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  }

  function answer(message, ...nodes) {
    $('answer').hidden = false;
    status.textContent = message;
    content.replaceChildren(...nodes);
  }

  function readAloud(message) {
    const read = button('Read aloud', () => say(message));
    read.classList.add('read-aloud');
    return read;
  }

  function button(label, handler) {
    const result = make('button', label);
    result.type = 'button';
    result.className = 'quiet';
    result.addEventListener('click', handler);
    return result;
  }

  function field(parent, label, options = {}) {
    const wrapper = make('label', label);
    const input = make(options.multiline ? 'textarea' : 'input');
    if (options.multiline) input.rows = 7;
    else input.type = options.type ?? 'text';
    input.value = options.value ?? '';
    input.required = true;
    input.maxLength = options.maxLength ?? 120;
    wrapper.append(input);
    parent.append(wrapper);
    return input;
  }

  function submitButton(form, label) {
    const submit = make('button', label);
    submit.className = 'primary';
    submit.type = 'submit';
    form.append(submit);
    return submit;
  }

  // How the request Bob is working on is going, for the log the admin sees. Answers to Bob's own questions aren't logged.
  let asked = null;
  function ledger(text, photo) {
    const id = crypto.randomUUID();
    asked = { id, outcome: 'answered', started: logAsk({ id, text, photo }) };
  }
  async function closeLedger() {
    const entry = asked;
    asked = null;
    if (!entry) return;
    await entry.started;
    logAsk({ id: entry.id, outcome: entry.outcome, missing: entry.missing, run: entry.run });
  }

  function showError(error) {
    if (asked) asked.outcome = /connect|pair|helper|computer is off|set up/i.test(error.message) ? 'setup' : 'failed';
    $('answer').hidden = false;
    status.textContent = error.message;
    if (/connect|pair/i.test(error.message) && !content.querySelector('[data-connections]')) {
      const setup = button('Open Connections', () => openView('connections'));
      setup.dataset.connections = '';
      content.append(setup);
    }
  }

  function showFilePrompt(intent, message, voice) {
    const form = make('form');
    const query = field(form, 'File name or type', { value: intent.keyword });
    const submit = submitButton(form, 'Search Windows');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      try { await files({ ...intent, keyword: query.value }); }
      catch (error) { showError(error); }
      finally { submit.disabled = false; }
    });
    answer(message, form);
    followUp = async reply => files({ ...intent, keyword: reply.trim().replace(/[.!?]$/, '') });
    query.focus();
    if (voice) say(message);
  }

  async function files(intent, voice = false) {
    if (!intent.keyword && !intent.recent) {
      return showFilePrompt(intent, 'What file should I look for?', voice);
    }
    answer('Searching your shared folder on Windows…');
    const { id } = await api('files', { keyword: intent.keyword, recent: intent.recent });
    const result = await waitForWindows(api, id);
    if (!result.files.length) return showFilePrompt(intent, 'I couldn’t find a match in the shared folder. Try another name.', voice);
    const list = make('ul');
    list.className = 'results';
    for (const file of result.files) {
      const row = make('li');
      const name = make('strong', file.name);
      const meta = make('small', [file.folder, 'Edited ' + new Date(file.modified).toLocaleDateString()].filter(Boolean).join(' · '));
      const open = button('Open on Windows', async () => {
        open.disabled = true;
        status.textContent = 'Opening ' + file.name + '…';
        try {
          const job = await api('open-file', { id, fileId: file.id });
          await waitForWindows(api, job.id);
          status.textContent = 'Opened ' + file.name + ' on Windows.';
        } catch (error) { showError(error); }
        finally { open.disabled = false; }
      });
      open.setAttribute('aria-label', 'Open ' + file.name + ' on Windows');
      const details = make('div');
      details.append(name, meta);
      row.append(details, open);
      list.append(row);
    }
    const count = result.files.length;
    answer(count === 1 ? (intent.open ? 'I found one match. Open it below.' : 'I found one match.') :
      'I found ' + count + ' matches. Choose the file you want.', list);
  }

  async function brief(intent, voice) {
    answer('Checking what’s coming up…');
    const result = await api('brief', {
      demo: demoMode(), period: intent.period, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    const items = make('ul');
    items.className = 'results';
    const spoken = [];
    const date = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
    const dateTime = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    for (const event of result.events) {
      const when = event.date ? date.format(new Date(event.date)) + ', all day' : dateTime.format(new Date(event.dateTime));
      const row = make('li');
      row.append(make('strong', event.title), make('span', when));
      items.append(row);
      spoken.push(event.title + ', ' + when + '.');
    }
    const heading = result.events.length
      ? (result.demo ? 'On your demo calendar ' : 'On your calendar ') + periods[result.period] + '.'
      : 'There are no calendar events ' + periods[result.period] + '.';
    const nodes = result.events.length ? [items] : [];
    if (result.tasks.length) {
      const tasks = make('ul');
      for (const task of result.tasks) tasks.append(make('li', task.title));
      nodes.push(make('h3', 'Recently saved'), tasks);
    }
    const summary = heading + ' ' + spoken.join(' ');
    if (window.speechSynthesis) nodes.push(readAloud(summary));
    answer(heading, ...nodes);
    if (voice) say(summary);
  }

  function calendarEditor(intent, event) {
    openView('calendar');
    prepareEvent({ ...intent, event });
  }

  async function editCalendarEvent(intent) {
    answer('Looking for that event…');
    const result = await api('brief', {
      demo: demoMode(), period: 'home', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    const query = intent.title.toLowerCase();
    const matches = result.events.filter(event => event.title.toLowerCase().includes(query));
    if (!matches.length) return answer('I couldn’t find that event in the next 30 days. Try its title or open the calendar.',
      button('Open Calendar', () => openView('calendar')));
    if (intent.kind === 'event-delete') {
      const remove = async event => { if (await removeEvent(event)) answer('Deleted “' + event.title + '” from your calendar.'); else status.textContent = 'Okay, nothing was deleted.'; };
      if (matches.length === 1) { answer('Is this the one?'); return remove(matches[0]); }
      return answer('Which one should I delete?', ...matches.slice(0, 12).map(event =>
        button(event.title + ' · ' + (event.date || new Date(event.dateTime).toLocaleString()), () => remove(event).catch(showError))));
    }
    const choices = matches.map(event => {
      const date = event.date || new Date(event.dateTime).toLocaleString();
      return button(event.title + ' · ' + date, () => calendarEditor(intent, event));
    });
    answer('Choose the event to review.', ...choices);
  }

  function shortcut(name) {
    const link = getShortcut(name);
    if (!link) return answer('That shortcut isn’t set up yet.', button('Open Quick links', () => openView('shortcuts')));
    const launch = make('a', 'Open ' + link.name);
    launch.className = 'action-link';
    launch.href = link.url;
    launch.target = '_blank';
    launch.rel = 'noopener noreferrer';
    answer('Your shortcut is ready.', launch);
  }

  function teach(meaning = '', phrase = '') {
    const form = make('form');
    const original = field(form, 'When I say', { value: phrase, maxLength: 120 });
    const action = field(form, 'I mean', { value: meaning, maxLength: 300 });
    submitButton(form, 'Remember phrase');
    form.addEventListener('submit', event => {
      event.preventDefault();
      const wording = original.value.trim();
      const request = action.value.trim();
      if (!validPhrase(wording, request, intentFor)) {
        status.textContent = 'Enter a phrase and a request Bob can already handle, such as “Open my calendar.”';
        return;
      }
      try {
        savePhrase({ phrase: wording, meaning: request });
        answer('I’ll remember “' + wording + '” on this browser.', button('View remembered phrases', showPhrases));
      } catch { status.textContent = 'This browser could not save the phrase.'; }
    });
    answer('Teach Bob what your wording means.', form);
    if (!phrase) original.focus();
  }

  function showPhrases() {
    const entries = rememberedPhrases().filter(entry => !entry.organization);
    const list = make('ul');
    list.className = 'results';
    for (const entry of entries) {
      const row = make('li');
      row.append(make('span', entry.phrase + ' → ' + entry.meaning), button('Forget', () => {
        try {
          forgetPhrase(entry);
          showPhrases();
        } catch { status.textContent = 'This browser could not remove the phrase.'; }
      }));
      list.append(row);
    }
    answer(entries.length ? 'Phrases remembered on this browser.' : 'Bob hasn’t learned any phrases on this browser yet.',
      list, button('Teach a phrase', () => teach()), button('Open Memory', () => openView('memory')));
  }

  function browserRegistration(intent) {
    const form = make('form');
    const name = field(form, 'Full name', { value: intent.name || 'Jamie Example', maxLength: 100 });
    const email = field(form, 'Email address', { type: 'email', value: intent.recipient || 'jamie@example.com', maxLength: 254 });
    const wrapper = make('label', 'Workshop session');
    const slot = make('select');
    for (const [value, title] of [['morning', 'Morning'], ['afternoon', 'Afternoon']]) {
      const option = make('option', title);
      option.value = value;
      slot.append(option);
    }
    slot.value = intent.session;
    wrapper.append(slot);
    form.append(wrapper);
    const start = submitButton(form, 'Fill practice form');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      start.disabled = true;
      $('ask').disabled = true;
      let stop;
      try {
        status.textContent = 'Starting the practice browser…';
        const { id } = await api('browser/start', { name: name.value, email: email.value, session: slot.value });
        stop = button('Stop browser', async () => {
          stop.disabled = true;
          try { await api('browser/stop', { id }); }
          catch (error) { status.textContent = error.message; stop.disabled = false; }
        });
        answer('Starting the practice browser…', stop);
        const deadline = Date.now() + 35000;
        while (Date.now() < deadline) {
          const run = await api('browser/status?id=' + encodeURIComponent(id));
          status.textContent = run.message;
          if (run.state === 'ready') {
            const review = make('dl');
            for (const [label, value] of [['Full name', run.values.name], ['Email address', run.values.email],
              ['Session', run.values.session === 'morning' ? 'Morning' : 'Afternoon']]) {
              review.append(make('dt', label), make('dd', value));
            }
            const preview = make('img');
            preview.className = 'browser-preview';
            preview.src = '/api/browser/preview?id=' + encodeURIComponent(id);
            preview.alt = 'Practice registration form after Bob filled it in';
            answer('Ready for review. Bob stopped before submitting.', review, preview,
              button('Try again', () => browserRegistration(intent)), button('Teach a phrase for this', () => teach('Try browser registration')));
            return;
          }
          if (run.state !== 'running') {
            answer(run.message, button('Try again', () => browserRegistration(intent)));
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 400));
        }
        answer('The practice browser took too long.', button('Try again', () => browserRegistration(intent)));
      } catch (error) {
        answer(error.message, form);
      } finally {
        start.disabled = false;
        $('ask').disabled = false;
      }
    });
    answer('Try a workshop registration on a practice website. You can change these sample details.', form);
  }

  async function runPublicBrowser(path, payload, onReady, onRetry) {
    $('ask').disabled = true;
    try {
      answer('Starting the browser preview…');
      const { id } = await api(path, payload);
      const stop = button('Stop browser', async () => {
        stop.disabled = true;
        try { await api('browser/stop', { id }); }
        catch (error) { status.textContent = error.message; stop.disabled = false; }
      });
      answer('Starting the browser preview…', stop);
      const deadline = Date.now() + 35000;
      while (Date.now() < deadline) {
        const run = await api('browser/status?id=' + encodeURIComponent(id));
        status.textContent = run.message;
        if (run.state === 'ready') { onReady(run.result, id); return; }
        if (run.state !== 'running') { onRetry(run.message); return; }
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      onRetry('The browser took too long. Open the page again to retry.');
    } catch (error) { onRetry(error.message); }
    finally { $('ask').disabled = false; }
  }

  function publicPage(intent) {
    const addressForm = make('form');
    const address = field(addressForm, 'Public page address', { type: 'url', value: intent.url, maxLength: 2048 });
    submitButton(addressForm, 'Inspect page');
    let selectedProfile = intent.organization ?? '';
    const showAddress = (message = 'Paste the address of a public HTTPS page.') => answer(message, addressForm);
    const start = url => {
      address.value = url;
      return runPublicBrowser('browser/public/start', { url }, showPage, showAddress);
    };
    addressForm.addEventListener('submit', event => {
      event.preventDefault();
      start(address.value.trim());
    });

    function showPage(page, id, previousInputs = {}) {
      const title = make('h3', page.title);
      const link = make('a', page.url);
      link.className = 'public-page-address';
      link.href = page.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const nodes = [title, link];
      if (page.text) {
        const excerpt = make('details');
        excerpt.append(make('summary', 'Page excerpt'), make('p', page.text));
        nodes.push(excerpt);
      }
      if (page.filled) {
        const review = make('dl');
        for (const { label, value } of page.filled) review.append(make('dt', label), make('dd', value));
        const preview = make('img');
        preview.className = 'browser-preview';
        preview.src = '/api/browser/preview?id=' + encodeURIComponent(id);
        preview.alt = 'Application preview after filling the selected fields';
        nodes.push(review, preview);
      }
      if (page.fields.length) {
        const form = make('form');
        const profiles = organizations();
        const inputs = new Map();
        if (profiles.length) {
          const label = make('label', 'Use an organization profile');
          const select = make('select');
          organizationOptions(select, profiles, selectedProfile);
          select.addEventListener('change', () => {
            selectedProfile = select.value;
            if ([...inputs.values()].some(input => input.value) || page.filled) {
              showPage({ ...page, filled: undefined }, id);
              status.textContent = 'The form was cleared when you changed organizations.';
              $('answer-content').querySelector('select')?.focus();
            }
          });
          label.append(select);
          form.append(label, button('Use saved facts', () => {
            const profile = profiles.find(profile => profile.id === select.value);
            if (!profile) { select.focus(); return; }
            let count = 0;
            for (const [id, value] of grantPrefill(profile, page.fields)) {
              const input = inputs.get(id);
              if (input.value) continue;
              input.value = value;
              if (input.value) count++;
            }
            status.textContent = count ? 'Added ' + count + ' matching facts. Review the values below.' :
              'No blank fields matched the saved facts for this organization.';
          }));
        }
        form.append(make('p', 'Enter only the fields you want Bob to fill in the preview.'));
        for (const item of page.fields) {
          const label = make('label', item.label + (item.required ? ' (required on site)' : ''));
          const input = make(item.choices ? 'select' : item.type === 'textarea' ? 'textarea' : 'input');
          if (item.choices) {
            input.append(new Option('Leave blank', ''), ...item.choices.map(choice => new Option(choice.label, choice.value)));
          } else if (item.type === 'textarea') {
            input.rows = 4;
            input.maxLength = 3000;
          } else {
            input.type = item.type;
            input.maxLength = 3000;
          }
          input.value = previousInputs[item.id] ?? '';
          label.append(input);
          form.append(label);
          inputs.set(item.id, input);
        }
        submitButton(form, 'Fill preview');
        form.addEventListener('submit', event => {
          event.preventDefault();
          const fields = Object.fromEntries([...inputs].map(([id, input]) => [id, input.value]));
          runPublicBrowser('browser/public/fill', { id, fields }, (result, runId) => showPage(result, runId, fields),
            error => answer(error, form, button('Reopen this page', () => start(page.url))));
        });
        nodes.push(form);
      }
      if (page.links.length) {
        const links = make('div');
        links.className = 'public-page-links';
        for (const link of page.links) links.append(button('Inspect ' + link.label, () => start(link.url)));
        nodes.push(links);
      }
      nodes.push(button('Open another page', () => showAddress()),
        button('Go to Grants', () => openView('grants')));
      answer(page.filled ? 'Preview ready for review. Open the original page to complete and submit it.' :
        page.fields.length ? 'Bob found fields you can prepare for review.' :
          'Bob found no supported fields on this page. Try an application link or paste the questions in Grants.', ...nodes);
    }
    if (intent.url) return start(intent.url);
    showAddress();
  }

  function email(intent, voice, polish = false, onSaved) {
    const demo = demoMode();
    const form = make('form');
    const tidy = notes => draftEmail({ recipient: to.value, subject: '', body: notes, name: userName(facts()) }).body;
    // With several accounts, the person sees and chooses which one it goes out from.
    const fromRow = make('label', 'From');
    const from = make('select');
    const origin = intent.thread?.mailbox || 'gmail';
    fromRow.append(from);
    fromRow.hidden = true;
    form.append(fromRow);
    const ready = demo ? Promise.resolve() : api('mail/senders').then(({ senders }) => {
      if (senders.length < 2) return;
      from.replaceChildren(...senders.map(row => new Option(row.email, row.id)));
      const wanted = intent.mailbox || (intent.thread ? origin : '');
      if (senders.some(row => row.id === wanted)) from.value = wanted;
      fromRow.hidden = false;
    }).catch(() => {});
    // The conversation it belongs to only exists in the account it came from.
    const thread = () => {
      const chosen = from.value;
      if (!chosen || (intent.thread && chosen === origin)) return intent.thread ?? {};
      return { inReplyTo: intent.thread?.inReplyTo, references: intent.thread?.references, mailbox: chosen };
    };
    const to = field(form, 'To', { type: 'email', value: intent.recipient, maxLength: 254 });
    const topic = polish ? draftEmail({ subject: intent.subject }).subject : intent.subject;
    // Copies stay out of the way until someone needs them.
    const extra = make('div');
    extra.className = 'email-extra';
    const cc = field(extra, 'Cc (they get a copy)', { value: (intent.cc ?? []).join(', '), maxLength: 2000 });
    const bcc = field(extra, 'Bcc (a copy nobody else sees)', { maxLength: 2000 });
    extra.hidden = !intent.cc?.length;
    cc.required = bcc.required = false;
    const more = button('Add Cc or Bcc', () => { extra.hidden = false; more.hidden = true; cc.focus(); });
    more.hidden = !extra.hidden;
    form.append(more, extra);
    const addresses = input => input.value.split(/[\s,;]+/).filter(Boolean);
    const subject = field(form, 'Subject', { value: topic || (intent.body ? 'Quick note' : ''), maxLength: 160 });
    const body = field(form, 'Message', { multiline: true, value: polish && intent.body ? tidy(intent.body) : intent.body, maxLength: 8000 });
    const files = attachments({ api, showError, forwarded: demo ? [] : intent.files });
    form.append(files.node);
    form.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
    form.addEventListener('drop', event => {
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault();
      files.take([...event.dataTransfer.files]);
    });
    summary = 'I drafted an email for review.' + (subject.value ? '\nSubject: ' + subject.value : '') +
      (body.value ? '\n' + body.value : '');
    const buttons = make('div');
    buttons.className = 'email-send-row';
    const sendButton = make('button', 'Send…');
    sendButton.type = 'button';
    sendButton.className = 'primary big-button';
    const save = make('button', demo ? 'Save demo draft' : 'Save as a draft');
    save.type = 'submit';
    save.className = 'quiet big-button';
    const confirmRow = make('div');
    confirmRow.className = 'email-confirm';
    confirmRow.hidden = true;
    buttons.append(sendButton, save);
    form.append(buttons, confirmRow);
    let id;
    let lockedRecipient;
    let lockedSender;
    let editing;
    const inputs = [to, cc, bcc, subject, body];
    const lock = on => { for (const input of inputs) input.readOnly = on; from.disabled = on; files.lock(on); };
    async function commit(sending) {
      await ready;
      const attached = await files.ids();
      const recipient = to.value.trim().toLowerCase();
      if (!id || lockedRecipient !== recipient || lockedSender !== from.value) {
        ({ id } = await api('prepare-email', { recipient, demo, ...thread() }));
        lockedRecipient = recipient;
        lockedSender = from.value;
      }
      return api('commit', { id, subject: subject.value, body: body.value, cc: addresses(cc), bcc: addresses(bcc), files: attached, send: sending });
    }
    function finished(result, sending) {
      status.textContent = sending ? (demo ? 'Sent (demo). In demo mode nothing actually leaves Bob.' : 'Sent to ' + lockedRecipient + (result.from ? ' from ' + result.from : '') + '.' + (result.note ? ' ' + result.note : '')) :
        demo ? 'Demo draft saved in Bob.' : result.from ? 'Saved in the Drafts folder of ' + result.from + '. It has not been sent.' : 'Saved in your Gmail Drafts. It has not been sent.';
      if (result.sent || !sending) onSaved?.();
      lock(true);
      more.hidden = true;
      buttons.hidden = true;
      confirmRow.hidden = true;
      followUp = null;
      refresh().catch(() => {});
    }
    // Sending always takes a second, explicit yes that names who gets it. The server keeps the exact email
    // it asked about and sends that one, so nothing can change between the question and the Yes.
    sendButton.addEventListener('click', async () => {
      if (!form.reportValidity()) return;
      sendButton.disabled = true;
      lock(true);
      let approval;
      try { ({ approval } = await commit(true)); }
      catch (error) { showError(error); lock(false); return; }
      finally { sendButton.disabled = false; }
      if (!approval) { lock(false); return; }
      const yes = make('button', approval.yes);
      yes.type = 'button';
      yes.className = 'primary big-button';
      const no = make('button', 'Not yet');
      no.type = 'button';
      no.className = 'quiet big-button';
      const forgot = !files.count() && mentionsAttachment(body.value) ? 'You mention an attachment, but no file is attached.' : '';
      confirmRow.replaceChildren(...(forgot ? [make('p', forgot)] : []), make('p', approval.title), yes, no);
      confirmRow.hidden = false;
      buttons.hidden = true;
      yes.focus();
      // Once the question is answered, what the person says is about the email again.
      const back = () => { followUp = editing; confirmRow.hidden = true; buttons.hidden = false; lock(false); sendButton.focus(); };
      no.addEventListener('click', () => { api('approvals/decline', { id: approval.id }).catch(() => {}); back(); });
      yes.addEventListener('click', async () => {
        yes.disabled = no.disabled = true;
        try { finished(await api('approvals/approve', { id: approval.id }), true); }
        // Each yes works once, so trying again asks again.
        catch (error) { back(); showError(error); }
      });
      if (voice) say((forgot ? forgot + ' ' : '') + approval.title + ' Say yes to send it.');
      followUp = async (reply, spoken) => {
        if (/^(?:yes|yeah|yep|send(?: it)?|go ahead|ok(?:ay)?)\b/i.test(reply.trim())) { yes.click(); return true; }
        if (/^(?:no|nope|not yet|wait|hold on|don'?t)\b/i.test(reply.trim())) { no.click(); return true; }
        no.click();
        return editing(reply, spoken);
      };
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      try { finished(await commit(false), false); }
      catch (error) {
        showError(error);
        save.disabled = false;
      }
    });
    function updatePrompt(voice = false) {
      const question = !to.validity.valid ? 'Who should I address the email to? Say or enter their email address.' :
        !body.value.trim() ? 'What should the email say?' : 'Read it over. Press Send when it looks right, or save it as a draft.';
      status.textContent = question;
      followUp = !to.validity.valid || !body.value.trim() ? async (reply, spoken) => {
        // They filled it in by hand meanwhile, so this isn't the answer to that question.
        if (to.validity.valid && body.value.trim()) { updatePrompt(); return followUp(reply, spoken); }
        if (!to.validity.valid) {
          const address = emailFrom(reply) || resolveContact(reply);
          // A question or a new request is not a name: let Bob handle it instead of trapping it here.
          if (!address && (/\?|^(?:what|how|where|when|why|who|did|does|do|is|are|can|could|will|would|find|open|show|remind|help)\b/i.test(reply.trim()) ||
            reply.trim().split(/\s+/).length > 4)) return false;
          to.value = address;
          if (!address) {
            status.textContent = 'I don’t have an email address for ' + reply.trim().replace(/[.!?]+$/, '') +
              ' yet. Please type it in the To box, like name@gmail.com.';
            to.focus();
            followUp = null;
            if (spoken) say(status.textContent);
            return;
          }
        } else if (!body.value.trim()) {
          status.textContent = 'Writing your draft…';
          const draft = await interpret(reply, true);
          if (!body.value.trim()) body.value = draft?.body || tidy(reply);
          if (!subject.value.trim()) subject.value = draft?.subject || 'Quick note';
        }
        updatePrompt(spoken);
      } : async (reply, spoken) => {
        // "Send it" and "save it" press the buttons. Sending still asks the yes-or-no question that names who it goes to.
        if (/^(?:ok(?:ay)?,?\s+)?(?:send(?: it| the email| that)?|yes,? send(?: it)?|go ahead and send(?: it)?)(?: please| now)?[.!]*$/i.test(reply.trim())) { sendButton.click(); return true; }
        // Browsers only open the file picker from a press, so Bob points at the button.
        if (/^(?:please |can you |could you )?(?:attach|add|include)\b.*\b(?:files?|attachments?|documents?|photos?|pictures?|pdf|it|that)\b/i.test(reply.trim())) {
          status.textContent = 'Press “Attach a file” and pick it. Then press Send when it looks right.';
          files.focus();
          if (spoken) say(status.textContent);
          return 'keep';
        }
        if (/^(?:save(?: it)?(?: as a draft| for later)?|keep it as a draft)[.!]*$/i.test(reply.trim())) { save.click(); return true; }
        return false;
      };
      editing = followUp;
      if (voice && (!to.validity.valid || !body.value.trim())) say(question);
    }
    answer('', form);
    updatePrompt(voice);
    if (!to.value) to.focus();
    else if (!body.value.trim()) { body.focus(); body.setSelectionRange(0, 0); }
  }

  // Finds an address for a name from saved facts such as "Mark's email is mark@example.com".
  function resolveContact(name) {
    const wanted = name.trim().toLowerCase().replace(/[.!?]$/, '');
    if (!wanted) return '';
    const row = facts().find(fact => fact.text.toLowerCase().includes(wanted) && emailFrom(fact.text));
    return row ? emailFrom(row.text) : '';
  }

  function rememberAnswer(fact, voice) {
    const entry = rememberFact(fact);
    if (!entry) return answer('Tell me what you’d like me to remember.');
    const message = 'Got it. I’ll remember: ' + entry.text;
    answer(message, button('Undo', () => {
      forgetFact(entry.id);
      answer('Okay, I forgot that.');
    }), button('See what I know', () => knownFacts()));
    if (voice) say('Got it. I’ll remember that.');
  }

  async function reminderAnswer(intent, voice) {
    if (!intent.text) return answer('What should I remind you about?');
    const { checkIn } = await api('checkins/add', { kind: 'reminder', text: intent.text, due: intent.due });
    lastReminders = [checkIn];
    const message = '⏰ Okay! I’ll remind you to ' + yours(intent.text) + ' ' + whenLabel(checkIn.due) + '.';
    // If no phone gets reminders yet, offer it right here: otherwise it only shows while Bob is open.
    const reach = await api('push').catch(() => ({ devices: [true] }));
    const phone = reach.devices?.length ? [] : [button('Send it to my phone too', async () => answer(await turnOnNotifications()))];
    answer(message, button('Undo', async () => {
      await api('checkins/remove', { id: checkIn.id });
      answer('Okay, no reminder.');
    }), ...phone);
    window.dispatchEvent(new Event('bob:checkins'));
    if (voice) say(message.replace('⏰ ', ''));
  }

  function knownFacts(voice = false) {
    const rows = facts();
    if (!rows.length) {
      answer('I don’t know anything about you yet. Try “Remember that my sister Jo lives in Denver.”');
      if (voice) say('I don’t know anything about you yet.');
      return;
    }
    const list = make('div');
    for (const [topic, group] of byTopic(rows)) {
      list.append(make('h4', topic));
      const items = make('ul');
      items.className = 'work-list';
      for (const row of group) {
        const item = make('li');
        item.append(make('span', row.text), button('Forget', () => {
          forgetFact(row.id);
          knownFacts();
        }));
        items.append(item);
      }
      list.append(items);
    }
    answer('Here’s what I know about you.', list, button('Open Memory', () => openView('memory')));
    if (voice) say('Here’s what I know about you.');
  }

  function forgetAnswer(words) {
    const row = matchFact(words);
    if (!row) return answer('I couldn’t find that in what I remember.', button('See what I know', () => knownFacts()));
    forgetFact(row.id);
    answer('Okay, I forgot: ' + row.text);
  }

  function chat(intent, voice) {
    answer(intent.reply, readAloud(intent.reply));
    if (voice) say(intent.reply);
  }

  const finder = createFinder({ api, filesAccess, answer, status, content, make, button, say, email, demoMode, waitForWindows, openView, showError,
    setFollowUp(fn) { followUp = fn; } });
  const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const agentPanel = $('agent-reply');
  const feedback = (runId, outcome) => api('agent/feedback', { runId, outcome }).catch(() => {});

  function ask(request) {
    $('request').value = request;
    $('request-form').requestSubmit();
  }

  function chips(suggestions) {
    const row = make('div');
    row.className = 'agent-suggestions';
    for (const suggestion of suggestions) {
      const chip = button(suggestion, () => ask(suggestion));
      chip.classList.add('suggestion');
      row.append(chip);
    }
    return row;
  }

  const viewNames = { today: 'Today', projects: 'Projects', 'work-search': 'Search', notes: 'Notes', workflows: 'Routines', queue: 'Work queue',
    memory: 'what I remember about you', calendar: 'your calendar', grants: 'Grants', shortcuts: 'Quick links', saved: 'Saved work', connections: 'Connections (to link your email and calendar)' };

  function describe(action) {
    switch (action.type) {
      case 'email': return 'Review email' + (action.recipient ? ' to ' + action.recipient : '') + (action.subject ? ': ' + action.subject : '');
      case 'event': return 'Review new event: ' + action.title + (action.when ? ', ' + action.when : '');
      case 'event-edit': return 'Review change to ' + action.title + (action.when ? ' → ' + action.when : '');
      case 'event-delete': return 'Delete event: ' + action.title;
      case 'file': return (action.op === 'delete' ? 'Delete ' : 'Move ') + (action.items.length === 1 ? '“' + action.items[0].title + '”' : action.items.length + ' files') + (action.op === 'move' ? ' to ' + action.folder : '');
      case 'mail': return mailWords[action.op](action.items.length === 1 ? '“' + action.items[0].title + '”' : action.items.length + ' emails', action.folder);
      case 'task': return 'Review task: ' + action.title + (action.due ? ' (due ' + action.due + ')' : '');
      case 'note': return 'Review note: ' + action.text.slice(0, 60);
      case 'files': return 'Look for “' + action.keyword + '”';
      case 'view': return 'Open ' + (viewNames[action.view] ?? action.view);
      default: return action.type;
    }
  }

  const mailWords = { delete: what => 'Delete ' + what, archive: what => 'Move ' + what + ' out of the inbox', spam: what => 'Report ' + what + ' as spam',
    move: (what, folder) => 'Move ' + what + ' to ' + folder, star: what => 'Star ' + what, unstar: what => 'Remove the star from ' + what,
    read: what => 'Mark ' + what + ' as read', unread: what => 'Mark ' + what + ' as unread' };

  // Changes to emails or files that Bob proposed. The person sees which ones, and nothing happens until they press the button.
  function mailAction(action, runId) {
    const list = make('ul');
    list.className = 'work-list';
    for (const item of action.items) { const row = make('li'); row.append(make('strong', item.title), ' ', make('span', item.detail)); list.append(row); }
    const ids = action.items.map(item => item.id);
    const act = button(describe(action), async () => {
      act.disabled = true;
      try {
        const done = action.type === 'file' ? await finder.changeFiles(action.op, ids, { name: action.folder }) : await finder.changeMail(action.op, ids, action.folder);
        if (!done) { act.disabled = false; status.textContent = 'Okay, nothing was changed.'; return; }
        feedback(runId, 'saved');
        answer(done.message, ...(done.undo ? [button('Undo', async () => { try { await done.undo(); answer('Okay, I put it back.'); } catch (error) { showError(error); } })] : []));
      } catch (error) { showError(error); act.disabled = false; }
    });
    act.classList.add('big-button', 'primary');
    answer('Here’s what I’ll change. Press the button if it’s right.', list, act);
  }

  async function perform(action, runId, voice) {
    feedback(runId, 'opened');
    switch (action.type) {
      case 'email': return email({ recipient: action.recipient, subject: action.subject, body: action.body, mailbox: action.mailbox }, voice, false, () => feedback(runId, 'saved'));
      case 'event-delete': return editCalendarEvent({ kind: 'event-delete', title: action.title });
      case 'mail':
      case 'file': return mailAction(action, runId);
      case 'event': return calendarEditor({ kind: 'event', title: action.title, guests: action.guests, ...eventTiming(action.when) });
      case 'event-edit': return editCalendarEvent({ kind: 'event-edit', title: action.title, ...eventTiming(action.when) });
      case 'task': return openProductivity({ kind: 'productivity', action: 'task', title: action.title, due: action.due || undefined }, voice ? say : null);
      case 'note': return openProductivity({ kind: 'productivity', action: 'note', text: action.text }, voice ? say : null);
      // The same search as "Find my stuff": the computer, email, and Drive at once, with big cards.
      case 'files': return finder.find('find ' + action.keyword, voice);
      case 'view': return openView(action.view);
    }
  }

  function feedbackRow(runId) {
    const row = make('div');
    row.className = 'agent-feedback';
    const up = button('👍', () => { feedback(runId, 'up'); row.replaceChildren(make('span', 'Thanks. Bob will lean on what worked.')); });
    const down = button('👎', () => {
      feedback(runId, 'down');
      const form = make('form');
      const input = make('input');
      input.placeholder = 'What should Bob do differently next time?';
      input.maxLength = 240;
      input.setAttribute('aria-label', 'What should Bob do differently next time?');
      const save = make('button', 'Teach Bob');
      save.type = 'submit';
      save.className = 'quiet';
      form.append(input, save);
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (input.value.trim()) rememberFact('Preference: ' + input.value.trim(), localStorage, { topic: 'Likes & preferences', source: 'feedback' });
        row.replaceChildren(make('span', input.value.trim() ? 'Got it. Bob will use that from now on.' : 'Thanks for the feedback.'));
      });
      row.replaceChildren(form);
      input.focus();
    });
    up.setAttribute('aria-label', 'This helped');
    down.setAttribute('aria-label', 'This missed');
    row.append(up, down);
    return row;
  }

  function renderAgent(result, voice) {
    const nodes = [make('p', result.reply)];
    nodes[0].className = 'agent-text';
    if (result.steps.length) {
      const details = make('details');
      details.className = 'agent-steps';
      details.append(make('summary', 'What I checked (' + result.steps.length + ')'));
      const list = make('ul');
      for (const step of result.steps) list.append(make('li', step.summary));
      details.append(list);
      nodes.push(details);
    }
    const saved = [];
    for (const action of result.actions.filter(action => action.type === 'remember')) {
      const entry = rememberFact(action.text);
      if (entry) saved.push(entry);
    }
    const reminders = (result.checkIns ?? []).filter(row => row.kind === 'reminder');
    lastReminders = reminders;
    if (reminders.length) {
      const note = make('p', reminders.map(row => '⏰ I’ll remind you: ' + row.text + ', ' + whenLabel(row.due)).join(' · ') + ' ');
      note.className = 'learned-note';
      note.append(button('Undo', async () => {
        await Promise.all(reminders.map(row => api('checkins/remove', { id: row.id })));
        note.textContent = 'Okay, no reminder.';
      }));
      nodes.push(note);
    }
    if (result.checkIns?.length) window.dispatchEvent(new Event('bob:checkins'));
    // Things Bob picked up on its own while talking, already saved on the server.
    for (const memory of result.learned ?? []) saved.push(cacheFact(memory));
    if (saved.length) {
      const note = make('p', '🧠 I’ll remember: ' + saved.map(entry => entry.text).join('; ') + ' ');
      note.className = 'learned-note';
      note.append(button('Undo', () => { saved.forEach(entry => forgetFact(entry.id)); note.textContent = 'Okay, I won’t remember that.'; }));
      nodes.push(note);
    }
    const reviewable = result.actions.filter(action => action.type !== 'remember');
    if (reviewable.length > 1) {
      const plan = make('ol');
      plan.className = 'agent-plan';
      for (const action of reviewable) {
        const item = make('li');
        item.append(button(describe(action), () => perform(action, result.runId, voice).catch(showError)));
        plan.append(item);
      }
      nodes.push(make('p', 'Here’s the plan. Nothing happens until you review and approve each step.'), plan);
    }
    if (result.suggestions.length) nodes.push(chips(result.suggestions));
    const meta = make('div');
    meta.className = 'agent-meta';
    // Which AI model answered is for whoever set Bob up, so it stays in the tooltip instead of on screen.
    meta.title = (result.route.tier === 'strong' ? 'Deep thinking' : 'Quick') + ' · ' + result.route.model +
      (result.escalated ? ' · escalated' : '') + ' · ' + result.route.reason;
    meta.append(feedbackRow(result.runId));
    nodes.push(meta);
    agentPanel.replaceChildren(...nodes);
    agentPanel.hidden = false;
    $('answer').hidden = false;
    status.textContent = '';
    content.replaceChildren();
    if (voice) say(result.reply);
    summary = result.reply + (reviewable.length ? '\nProposed for review: ' + reviewable.map(describe).join('; ') : '');
    // Opening another screen would hide Bob's answer, so that one waits for a tap.
    if (reviewable.length === 1 && reviewable[0].type === 'view') {
      const go = button(describe(reviewable[0]), () => perform(reviewable[0], result.runId, voice));
      go.classList.add('big-button', 'primary');
      agentPanel.insertBefore(go, meta);
      return;
    }
    if (reviewable.length === 1) return perform(reviewable[0], result.runId, voice);
  }

  async function agent(request, history, voice, image) {
    answer(image ? 'Looking at your photo…' : /https?:\/\//i.test(request) ? 'Reading that page…' : 'Thinking…');
    let result;
    try {
      result = await api('agent', {
        request, history, facts: facts().map(row => row.text), work: workSnapshot(), demo: demoMode(), timeZone: zone(),
        ...(image ? { image } : {}),
      });
    } catch (error) {
      if (/still working|busy/i.test(error.message)) { if (asked) asked.outcome = 'failed'; answer(error.message); return true; }
      return false;
    }
    if (!result || result.unavailable || result.failed) return false;
    if (asked) {
      asked.run = result.runId;
      const unconnected = result.steps.length && result.steps.every(step => /(?:not connected|is off|needs an update|connect it again)[^”]*$/i.test(step.summary));
      asked.missing = result.missing;
      asked.outcome = result.missing ? 'cant' : unconnected ? 'setup' : result.confidence === 'low' ? 'unsure' : 'answered';
    }
    await renderAgent(result, voice);
    return true;
  }

  async function headsUp({ needsGoogle = false, outlook = false } = {}) {
    const box = $('heads-up');
    // Signed in but nothing connected yet: one big button that starts the Google connection.
    const connectNote = () => {
      if (!needsGoogle) return null;
      const note = make('div');
      note.className = 'connect-google';
      note.append(make('p', 'Connect your ' + (outlook ? 'Google or Outlook' : 'Google') + ' account so I can help with your email' + (outlook ? '.' : ' and calendar.')));
      const link = make('a', 'Connect Google');
      link.href = '/auth/google';
      link.className = 'button-link big-button primary';
      note.append(link);
      if (outlook) {
        const other = make('a', 'Connect Outlook');
        other.href = '/auth/microsoft';
        other.className = 'button-link big-button primary';
        note.append(' ', other);
      }
      return note;
    };
    const show = (lines, suggestions, note = connectNote()) => {
      if (needsGoogle && !lines.length && !suggestions.length) lines = ['Welcome to Bob!'];
      if (!lines.length && !suggestions.length) { box.hidden = true; return; }
      const text = make('p', lines.join(' '));
      // Greets the person by name, like a friend would, then the heads-up and a small personal touch.
      const hour = new Date().getHours();
      const name = userName(facts());
      const label = make('strong', name ? (hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening') + ', ' + name + '! ' : 'Heads up ');
      text.prepend(label);
      box.replaceChildren(text, ...(suggestions.length ? [chips(suggestions)] : []), ...(note ? [note] : []));
      box.hidden = false;
    };
    const local = localHeadsUp();
    show(local.lines, local.suggestions);
    if (!modelEnabled()) return;
    try {
      const result = await api('agent', { mode: 'brief', facts: facts().map(row => row.text), work: workSnapshot(), demo: demoMode(), timeZone: zone() });
      if (result?.reply && !result.failed) show([result.reply], result.suggestions);
    } catch { /* The local heads-up stays. */ }
  }

  // The big, plain choices Bob offers when someone is stuck.
  function findPrompt() {
    answer('What are you looking for? Tell me anything you remember, like “the letter to the bank” or “Mark’s email about the roof.”');
    followUp = async reply => { await finder.find('find ' + reply); };
    $('request').focus();
  }

  function reminderPrompt() {
    answer('What should I remind you about, and when? For example: “call Jo at 5” or “take my pills tomorrow at 8 am.”');
    followUp = async reply => {
      const phrase = tidyTypos(/^remind\b/i.test(reply) ? reply : 'remind me to ' + reply.replace(/^to\s+/i, ''));
      const reminder = reminderIntent(phrase);
      if (reminder) return reminderAnswer(reminder);
      answer('When should I remind you? Say a day and a time, like “tomorrow at 9 am” or “at 5 pm.”');
      followUp = async when => {
        const again = reminderIntent(phrase.replace(/[.!?]+$/, '') + ' ' + tidyTypos(when));
        if (again) return reminderAnswer(again);
        answer('Sorry, I didn’t catch the time. Try saying it like this: “remind me to call Jo at 5 pm.”');
      };
    };
    $('request').focus();
  }

  function letterPrompt() {
    answer(modelEnabled() ? 'Take a photo of the letter or bill, or choose one you already have. Then press the arrow and I’ll explain it in plain words.' :
      'I can read letters and bills from a photo once Bob’s AI is turned on. Ask whoever set up Bob to add the AI key.');
    if (modelEnabled()) $('photo').click();
  }

  function scamWarning(voice) {
    const message = 'Please be careful: this sounds like a scam. Real government offices, banks, and companies never ask you to pay with gift cards, ' +
      'wire money, or crypto, and they don’t threaten you to pay today. Don’t pay, don’t call the number they gave, and don’t share any codes. ' +
      'Talk to someone you trust first, or call the company using a number from your own bill or card.';
    answer(message, readAloud(message));
    if (voice) say(message);
  }

  let lastReminders = [];
  let running = false;
  async function handle(request, { voice = false, organization, image } = {}) {
    if (running || !request.trim()) return;
    running = true;
    $('ask').disabled = true;
    summary = undefined;
    agentPanel.hidden = true;
    agentPanel.replaceChildren();
    const history = conversation();
    recordTurn('user', image ? '📷 ' + request : request);
    try {
      // Photos go straight to Bob's agent, which can look at them.
      if (image) {
        ledger(request, true);
        if (modelEnabled() && await agent(request, history, voice, image)) return;
        asked.outcome = modelEnabled() ? 'failed' : 'setup';
        answer(modelEnabled() ? 'I couldn’t look at that photo just now. Please try again in a moment.' :
          'I can look at photos once Bob’s AI is turned on. Ask whoever set up Bob to add the AI key.');
        return;
      }
      const effectiveRequest = tidyTypos(resolvePhrase(request));
      // Explicit owner pilot commands never reach a model or ordinary skill router.
      // The server is the authority for identity, allowlist, and rate limits.
      if (/^codex(?:\s+(?:start|status|cancel)\b|\s*$)/i.test(request.trim())) {
        const result = await api('codex-pilot/command', { command: request, requestId: crypto.randomUUID() });
        const nodes = [];
        if (result.task) {
          const details = result.task.result;
          if (details) {
            nodes.push(make('p', 'Verified test exit codes: before ' + details.baseline.exitCode + ', after ' + details.verified.exitCode + '.'));
            const patch = make('pre', details.patch);
            // Safe rendering; the patch is text, never interpreted as code or HTML.
            nodes.push(patch);
          }
          if (['queued', 'running', 'cancel_requested'].includes(result.task.state)) {
            nodes.push(button('Check demo status', () => ask('Codex status ' + result.task.id)));
            if (result.task.cancellable) nodes.push(button('Cancel demo task', () => ask('Codex cancel ' + result.task.id)));
          }
        }
        answer(result.message, ...nodes);
        if (voice) say(result.message);
        return;
      }
      // "Cancel", "never mind", "stop": drop whatever Bob was asking, and take back a reminder Bob just set.
      if (isCancel(effectiveRequest)) {
        followUp = null;
        window.speechSynthesis?.cancel();
        const undo = lastReminders;
        lastReminders = [];
        if (undo.length) {
          await Promise.all(undo.map(row => api('checkins/remove', { id: row.id }).catch(() => {})));
          window.dispatchEvent(new Event('bob:checkins'));
          answer('Okay, I won’t remind you to ' + undo.map(row => yours(row.text)).join(' or ') + '.');
        } else answer('Okay, I stopped. What would you like to do?');
        return;
      }
      lastReminders = [];
      // "Open it", "that one", "the second one" right after Bob showed what it found.
      if (await finder.pick(effectiveRequest, voice)) return;
      const local = intentFor(effectiveRequest);
      // A pasted link is read and explained, unless the person asked to open it or fill in a form there.
      const shared = /https?:\/\/\S+\.\S/i.test(effectiveRequest);
      const browsing = local.kind === 'live-grant' || (local.kind === 'public-page' && local.url !== effectiveRequest.trim());
      if (shared && !browsing && modelEnabled()) {
        ledger(request);
        if (await agent(effectiveRequest, history, voice)) return;
      }
      if (followUp && local.kind === 'unknown') {
        const reply = followUp;
        followUp = null;
        const handled = await reply(request, voice);
        if (handled === 'keep') followUp = reply;
        if (handled !== false) return;
      }
      followUp = null;
      if (!asked) ledger(request);
      // "What does the letter from the bank say?" is answered from the file or email itself.
      if (local.kind === 'find' && /^what\b/i.test(effectiveRequest) && modelEnabled() && await agent(effectiveRequest, history, voice)) return;
      const change = fileChange(effectiveRequest);
      if (change) { await finder.findToChange(change, voice); summary = finder.summary(); return; }
      if (local.kind === 'find' || local.kind === 'files') { await finder.find(effectiveRequest, voice); summary = finder.summary(); return; }
      if (local.kind === 'inbox') {
        if (modelEnabled() && await agent(effectiveRequest, history, voice)) return;
        await finder.findPlan({ ...parseFind('emails'), source: 'email', label: 'recent emails', inbox: true }, voice);
        summary = finder.summary();
        return;
      }
      if (modelEnabled() && ['unknown', 'email', 'brief', 'event', 'event-edit', 'event-delete'].includes(local.kind) &&
          await agent(effectiveRequest, history, voice)) return;
      const useModel = modelEnabled() && ['unknown', 'email', 'brief', 'files', 'event', 'event-edit'].includes(local.kind);
      if (useModel) answer('Working on your request…');
      const assisted = useModel ? await interpret(effectiveRequest, false, history) : null;
      const intent = assisted ? { ...assisted, ...eventTiming(assisted.when ?? ''), recipient: emailFrom(effectiveRequest) } : local;
      if (intent.kind === 'chat') chat(intent, voice);
      else if (intent.kind === 'remember') rememberAnswer(intent.fact, voice);
      else if (intent.kind === 'reminder') await reminderAnswer(intent, voice);
      else if (intent.kind === 'facts') knownFacts(voice);
      else if (intent.kind === 'forget-fact') forgetAnswer(intent.words);
      else if (intent.kind === 'proposal') {
        $('answer').hidden = true;
        submitProposal(intent);
      } else if (intent.kind === 'files') await files(intent, voice);
      else if (intent.kind === 'brief') await brief(intent, voice);
      else if (intent.kind === 'email') email(intent, voice, !assisted);
      else if (intent.kind === 'view') { $('answer').hidden = true; summary = 'Opened ' + intent.view + '.'; openView(intent.view); }
      else if (intent.kind === 'outlook') {
        $('answer').hidden = true;
        summary = 'Opened Connections to connect Outlook.';
        openView('connections');
        window.dispatchEvent(new CustomEvent('bob:outlook', { detail: { computer: intent.computer } }));
      } else if (intent.kind === 'all-files') {
        $('answer').hidden = true;
        summary = 'Opened Connections to let Bob use all files on the computer.';
        openView('connections');
        window.dispatchEvent(new Event('bob:files'));
      } else if (intent.kind === 'folder') {
        answer('Opening Bob’s folder on Windows…');
        await openFolder();
        answer('Opened Bob’s folder in Windows Explorer.');
      } else if (intent.kind === 'shortcut') shortcut(intent.name);
      else if (intent.kind === 'event') { $('answer').hidden = true; calendarEditor(intent); }
      else if (intent.kind === 'event-edit' || intent.kind === 'event-delete') await editCalendarEvent(intent);
      else if (intent.kind === 'browser') browserRegistration(intent);
      else if (intent.kind === 'public-page') await publicPage({ ...intent, organization });
      else if (intent.kind === 'live-grant') openLiveGrant();
      else if (intent.kind === 'productivity') await openProductivity(intent, voice ? say : null);
      else if (intent.kind === 'teach') teach(intent.meaning, intent.phrase);
      else if (intent.kind === 'phrases') showPhrases();
      else if (scamSigns(effectiveRequest)) scamWarning(voice);
      else if (/^(?:hi|hello|hey|good (?:morning|afternoon|evening))\b[\s\w,!?.]{0,20}$/i.test(effectiveRequest)) {
        answer('Hey! I’m here. What can I do for you?');
      } else {
        asked.outcome = modelEnabled() ? 'failed' : 'lost';
        const teachIt = button('Teach Bob what this means', () => teach('', request.slice(0, 120)));
        answer('I didn’t quite understand that. Tell me what you want to accomplish in your own words.', teachIt);
        if (voice) say('I didn’t quite understand. Try saying it another way.');
      }
      if (intent.reply && intent.kind !== 'chat' && !$('answer').hidden && !status.textContent) status.textContent = intent.reply;
    } catch (error) { showError(error); }
    finally {
      recordTurn('assistant', summary ?? ($('answer').hidden ? 'Done.' : status.textContent));
      if (asked?.outcome === 'answered' && /^I couldn’t find/.test(summary ?? status.textContent)) asked.outcome = 'nothing';
      closeLedger();
      onTurn?.();
      running = false;
      $('ask').disabled = false;
    }
  }
  // Getting to know you: a few friendly questions the first time someone uses Bob.
  const introQuestions = [
    { ask: 'What should I call you?', topic: 'About me', fact: answer => 'My name is ' + answer.replace(/^(?:my name is|i'?m|call me)\s+/i, ''), placeholder: 'For example: Margaret' },
    { ask: 'Who are the important people in your life?', topic: 'Family & friends', fact: answer => 'Important people in my life: ' + answer, placeholder: 'For example: my daughter Sarah and my grandson Leo' },
    { ask: 'What do you enjoy doing?', topic: 'Hobbies & interests', fact: answer => 'I enjoy ' + answer.replace(/^i (?:like|love|enjoy)\s+/i, ''), placeholder: 'For example: gardening, church, and crossword puzzles' },
    { ask: 'Is there anything about your health or daily routine I should keep in mind?', topic: 'Health', fact: answer => answer, placeholder: 'You can skip this one' },
    { ask: 'What would you most like my help with?', topic: 'About me', fact: answer => 'I would like help with ' + answer.replace(/^(?:i(?:'d| would) like help with|help with)\s+/i, ''), placeholder: 'For example: finding my files and keeping up with email' },
  ];
  function introduce(step = -1) {
    const done = () => localStorage.setItem('bob-intro-done', '1');
    if (step < 0) {
      const yes = button('Sure, let’s go', () => introduce(0));
      yes.className = 'primary big-button';
      const later = button('Maybe later', () => { done(); $('answer').hidden = true; });
      later.classList.add('big-button');
      answer('Hi, I’m Bob 👋 I’d love to get to know you a little, so I can be more helpful. Can I ask you a few quick questions?', yes, later);
      return;
    }
    if (step >= introQuestions.length) {
      done();
      const name = userName(facts());
      const message = 'Thank you' + (name ? ', ' + name : '') + '! I’ll remember all of that. You can ask me anything, any time, or see what I know about you in Memory.';
      answer(message, button('See what I know', () => knownFacts()));
      recordTurn('assistant', message);
      onTurn?.();
      return;
    }
    const question = introQuestions[step];
    const form = make('form');
    form.className = 'intro-form';
    const input = make('input');
    input.placeholder = question.placeholder;
    input.maxLength = 280;
    input.setAttribute('aria-label', question.ask);
    const next = make('button', step === introQuestions.length - 1 ? 'Done' : 'Next');
    next.type = 'submit';
    next.className = 'primary big-button';
    const skip = button('Skip', () => introduce(step + 1));
    skip.classList.add('big-button');
    const progress = make('p', 'Question ' + (step + 1) + ' of ' + introQuestions.length);
    progress.className = 'muted';
    form.append(input, next, skip, progress);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const value = input.value.trim().replace(/[.!]+$/, '');
      if (value) rememberFact(question.fact(value), localStorage, { topic: question.topic, source: 'intro' });
      introduce(step + 1);
    });
    answer(question.ask, form);
    input.focus();
  }

  // Reopens something from the Recent panel: an email opens right away, a file is found again
  // (so its Open button works even after the computer helper restarted).
  handle.openRecent = async item => {
    if (item.source === 'email' && item.id) return finder.openEmail(item.id).catch(showError);
    const plan = parseFind('find ' + item.title.replace(/\.[a-z0-9]{1,5}$/i, ''));
    return finder.findPlan({ ...plan, source: item.source === 'drive' ? 'drive' : 'files' }).catch(showError);
  };
  handle.headsUp = headsUp;
  handle.reminderPrompt = reminderPrompt;
  handle.letterPrompt = letterPrompt;
  handle.introduce = introduce;
  return handle;
}
