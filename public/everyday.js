const emailPattern = /[\w.!#$%&'*+/=?^{}|~-]+@[\w-]+(?:\.[\w-]+)+/i;

import { grantPrefill, organizationOptions, organizations } from './grants.js';
import { forgetPhrase, rememberedPhrases, resolvePhrase, savePhrase, validPhrase } from './memory.js';
import { createFinder } from './find.js';
import { byTopic } from './topics.js';
import { cacheFact, conversation, draftEmail, factFrom, facts, forgetFact, localHeadsUp, matchFact, recordTurn, rememberFact, userName, workSnapshot } from './conversation.js';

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
  // A day without a time ("on Thursday") stays a task with a due date, as before.
  if (timing.minute === undefined) return null;
  const date = timing.day ? new Date(timing.day + 'T00:00') : new Date(now.getFullYear(), now.getMonth(), now.getDate());
  date.setMinutes(timing.minute ?? 9 * 60);
  if (!timing.day && date <= now) date.setDate(date.getDate() + 1);
  return { kind: 'reminder', text: tidyReminder(words.slice(0, tail.index)), due: date.getTime() };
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
  const work = productivityIntent(phrase, now);
  if (work) return work;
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
  if (/\b(draft|compose|write|send|email|e-mail)\b/i.test(phrase) &&
      /\b(email|e-mail|message|write to)\b/i.test(phrase)) {
    const message = phrase.match(/\b(?:saying|say|with the message|tell (?:him|her|them)(?: that)?)\s+(.+)/is)?.[1] ?? '';
    const topic = phrase.match(/\b(?:subject(?: line)?(?: is| should be)?|about)\s*[:]?\s*(.+?)(?=\s+(?:saying|with the message|tell (?:him|her|them))\b|$)/is)?.[1] ?? '';
    return { kind: 'email', recipient, subject: topic.slice(0, 160), body: message };
  }
  const command = phrase.replace(/^(?:(?:can|could|would) you |please |hey bob[, ]+)+/i, '').replace(/[?!.]+$/, '');
  if (/^(?:open|show(?: me)?|view|go to)\s+(?:my |the )?(?:bob(?:’s|'s) )?(?:file manager|file explorer|windows explorer|shared folder|files folder|bob folder)$/i.test(command)) return { kind: 'folder' };
  const tools = { calendar: 'calendar', 'quick links': 'shortcuts', shortcuts: 'shortcuts', 'saved work': 'saved', 'saved drafts': 'saved', connections: 'connections', settings: 'connections' };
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
  if (/\b(?:can'?t|cannot|can not|couldn'?t|could not|unable to) (?:find|locate)\b|\b(?:lost|misplaced)\b/i.test(ask)) return true;
  if (/^where(?:'s| is| are| did (?:i|we) (?:put|save|leave)|’s)\b/i.test(ask)) return true;
  if (/^(?:open|show me)\s+(?:the |my |that |this )?(?:e-?mail|message|letter|article|document|photo|picture|spreadsheet)\b/i.test(ask)) return true;
  return false;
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

export async function waitForWindows(api, id) {
  const end = Date.now() + 65000;
  while (Date.now() < end) {
    const { result } = await api('search?id=' + encodeURIComponent(id));
    if (result?.error) throw new Error(result.error);
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('Windows took too long to respond.');
}

export function createEveryday({ $, api, refresh, openView, openFolder, getShortcut, prepareEvent, modelEnabled, submitProposal, openLiveGrant, openProductivity, onTurn }) {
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
    return button('Read aloud', () => say(message));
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

  function showError(error) {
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
    const to = field(form, 'To', { type: 'email', value: intent.recipient, maxLength: 254 });
    const topic = polish ? draftEmail({ subject: intent.subject }).subject : intent.subject;
    const subject = field(form, 'Subject', { value: topic || (intent.body ? 'Quick note' : ''), maxLength: 160 });
    const body = field(form, 'Message', { multiline: true, value: polish && intent.body ? tidy(intent.body) : intent.body, maxLength: 8000 });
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
    async function commit(sending) {
      const recipient = to.value.trim().toLowerCase();
      if (!id || lockedRecipient !== recipient) {
        ({ id } = await api('prepare-email', { recipient, demo, ...(intent.thread ?? {}) }));
        lockedRecipient = recipient;
      }
      const result = await api('commit', { id, subject: subject.value, body: body.value, send: sending });
      status.textContent = sending ? (demo ? 'Sent (demo). In demo mode nothing actually leaves Bob.' : 'Sent to ' + recipient + '.') :
        demo ? 'Demo draft saved in Bob.' : 'Saved in your Gmail Drafts. It has not been sent.';
      if (result.sent || !sending) onSaved?.();
      for (const input of [to, subject, body]) input.readOnly = true;
      buttons.hidden = true;
      confirmRow.hidden = true;
      followUp = null;
      refresh().catch(() => {});
    }
    // Sending always takes a second, explicit yes that names the recipient.
    sendButton.addEventListener('click', () => {
      if (!form.reportValidity()) return;
      const yes = make('button', 'Yes, send it');
      yes.type = 'button';
      yes.className = 'primary big-button';
      const no = make('button', 'Not yet');
      no.type = 'button';
      no.className = 'quiet big-button';
      confirmRow.replaceChildren(make('p', 'Send this email to ' + to.value.trim() + ' now?'), yes, no);
      confirmRow.hidden = false;
      buttons.hidden = true;
      yes.focus();
      no.addEventListener('click', () => { confirmRow.hidden = true; buttons.hidden = false; sendButton.focus(); });
      yes.addEventListener('click', async () => {
        yes.disabled = true;
        try { await commit(true); }
        catch (error) { showError(error); yes.disabled = false; }
      });
      if (voice) say('Send this email to ' + to.value.trim() + ' now? Say yes to send it.');
      followUp = async reply => {
        if (/^(?:yes|yeah|yep|send(?: it)?|go ahead|ok(?:ay)?)\b/i.test(reply.trim())) { yes.click(); return true; }
        no.click();
        return true;
      };
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      try { await commit(false); }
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
        if (!to.validity.valid) to.value = emailFrom(reply) || resolveContact(reply);
        else if (!body.value.trim()) {
          status.textContent = 'Writing your draft…';
          const draft = await interpret(reply, true);
          if (!body.value.trim()) body.value = draft?.body || tidy(reply);
          if (!subject.value.trim()) subject.value = draft?.subject || 'Quick note';
        }
        updatePrompt(spoken);
      } : null;
      if (voice && followUp) say(question);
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
    const message = '⏰ Okay! I’ll remind you to ' + intent.text[0].toLowerCase() + intent.text.slice(1) + ' ' + whenLabel(checkIn.due) + '.';
    answer(message, button('Undo', async () => {
      await api('checkins/remove', { id: checkIn.id });
      answer('Okay, no reminder.');
    }));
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

  const finder = createFinder({ api, answer, status, content, make, button, say, email, demoMode, waitForWindows, openView, showError,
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

  function describe(action) {
    switch (action.type) {
      case 'email': return 'Review email' + (action.recipient ? ' to ' + action.recipient : '') + (action.subject ? ': ' + action.subject : '');
      case 'event': return 'Review new event: ' + action.title + (action.when ? ', ' + action.when : '');
      case 'event-edit': return 'Review change to ' + action.title + (action.when ? ' → ' + action.when : '');
      case 'task': return 'Review task: ' + action.title + (action.due ? ' (due ' + action.due + ')' : '');
      case 'note': return 'Review note: ' + action.text.slice(0, 60);
      case 'files': return 'Find files: ' + action.keyword;
      case 'view': return 'Open ' + action.view;
      default: return action.type;
    }
  }

  async function perform(action, runId, voice) {
    feedback(runId, 'opened');
    switch (action.type) {
      case 'email': return email({ recipient: action.recipient, subject: action.subject, body: action.body }, voice, false, () => feedback(runId, 'saved'));
      case 'event': return calendarEditor({ kind: 'event', title: action.title, ...eventTiming(action.when) });
      case 'event-edit': return editCalendarEvent({ kind: 'event-edit', title: action.title, ...eventTiming(action.when) });
      case 'task': return openProductivity({ kind: 'productivity', action: 'task', title: action.title, due: action.due || undefined }, voice ? say : null);
      case 'note': return openProductivity({ kind: 'productivity', action: 'note', text: action.text }, voice ? say : null);
      case 'files': return files({ kind: 'files', keyword: action.keyword, recent: null, open: false }, voice);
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
    const badge = make('span', (result.route.tier === 'strong' ? 'Deep thinking' : 'Quick') + ' · ' + result.route.model +
      (result.escalated ? ' · escalated' : ''));
    badge.className = 'agent-badge';
    badge.title = result.route.reason;
    meta.append(badge, feedbackRow(result.runId));
    nodes.push(meta);
    agentPanel.replaceChildren(...nodes);
    agentPanel.hidden = false;
    $('answer').hidden = false;
    status.textContent = '';
    content.replaceChildren();
    if (voice) say(result.reply);
    summary = result.reply + (reviewable.length ? '\nProposed for review: ' + reviewable.map(describe).join('; ') : '');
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
      if (/still working|busy/i.test(error.message)) { answer(error.message); return true; }
      return false;
    }
    if (!result || result.unavailable || result.failed) return false;
    await renderAgent(result, voice);
    return true;
  }

  async function headsUp() {
    const box = $('heads-up');
    const show = (lines, suggestions, note) => {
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
        if (modelEnabled() && await agent(request, history, voice, image)) return;
        answer(modelEnabled() ? 'I couldn’t look at that photo just now. Please try again in a moment.' :
          'I can look at photos once Bob’s AI is turned on. Ask whoever set up Bob to add the OpenAI key.');
        return;
      }
      const effectiveRequest = resolvePhrase(request);
      const local = intentFor(effectiveRequest);
      // A pasted link is read and explained, unless the person asked to open it or fill in a form there.
      const shared = /https?:\/\/\S+\.\S/i.test(effectiveRequest);
      const browsing = local.kind === 'live-grant' || (local.kind === 'public-page' && local.url !== effectiveRequest.trim());
      if (shared && !browsing && modelEnabled() && await agent(effectiveRequest, history, voice)) return;
      if (followUp && local.kind === 'unknown') {
        const reply = followUp;
        followUp = null;
        const handled = await reply(request, voice);
        if (handled === 'keep') followUp = reply;
        if (handled !== false) return;
      }
      followUp = null;
      if (local.kind === 'find' || local.kind === 'files') { await finder.find(effectiveRequest, voice); return; }
      if (modelEnabled() && ['unknown', 'email', 'brief', 'event', 'event-edit'].includes(local.kind) &&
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
      else if (intent.kind === 'folder') {
        answer('Opening Bob’s folder on Windows…');
        await openFolder();
        answer('Opened Bob’s folder in Windows Explorer.');
      } else if (intent.kind === 'shortcut') shortcut(intent.name);
      else if (intent.kind === 'event') { $('answer').hidden = true; calendarEditor(intent); }
      else if (intent.kind === 'event-edit') await editCalendarEvent(intent);
      else if (intent.kind === 'browser') browserRegistration(intent);
      else if (intent.kind === 'public-page') await publicPage({ ...intent, organization });
      else if (intent.kind === 'live-grant') openLiveGrant();
      else if (intent.kind === 'productivity') await openProductivity(intent, voice ? say : null);
      else if (intent.kind === 'teach') teach(intent.meaning, intent.phrase);
      else if (intent.kind === 'phrases') showPhrases();
      else answer(modelEnabled() ? 'I’m not sure what you meant. Could you say it another way?' :
        'I’m not sure what you meant. I can find files, plan your day, schedule events, draft emails, or remember things you tell me.',
        button('Teach Bob this phrase', () => teach('', request.slice(0, 120))));
      if (intent.reply && intent.kind !== 'chat' && !$('answer').hidden && !status.textContent) status.textContent = intent.reply;
    } catch (error) { showError(error); }
    finally {
      recordTurn('assistant', summary ?? ($('answer').hidden ? 'Done.' : status.textContent));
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

  handle.headsUp = headsUp;
  handle.introduce = introduce;
  return handle;
}
