// Picks a model tier for each request and tunes that choice from outcomes.
// Fast: cheap and quick for single-step asks. Strong: more reasoning for planning and multi-step work.

import { modelFor } from './ai.mjs';

// Models follow the AI in use: Claude Sonnet 5.5 / Opus 5.5, or GPT-5.4 mini / GPT-5.4 on OpenAI.
export const tiers = {
  fast: { get model() { return modelFor('fast'); }, steps: 4 },
  strong: { get model() { return modelFor('strong'); }, steps: 8 },
};

const categories = [
  ['memory', /\b(?:remember|forget|know about me|my name|prefer)\b/i],
  ['planning', /\b(?:plan|prepare|prep|prioriti[sz]e|organi[sz]e|strategy|figure out|what should i|needs my attention|ahead|this week|next week|get ready|heads[- ]up)\b/i],
  ['email', /\b(?:e-?mail|inbox|reply|respond|draft|message|follow[ -]?up|write to|send)\b/i],
  ['calendar', /\b(?:calendar|meeting|schedule|reschedule|event|appointment|availability|free|busy|tomorrow|today|monday|tuesday|wednesday|thursday|friday)\b/i],
  ['files', /\b(?:files?|documents?|spreadsheets?|photos?|presentations?|drive|folder|pdf)\b/i],
];

export function categoryFor(request) {
  return categories.find(([, pattern]) => pattern.test(request))?.[0] ?? 'chat';
}

// A rough difficulty score from the wording alone.
export function difficulty(request, history = []) {
  let score = 0;
  const reasons = [];
  const add = (points, reason) => { score += points; reasons.push(reason); };
  if (request.length > 220) add(2, 'long request');
  else if (request.length > 120) add(1, 'detailed request');
  const steps = request.match(/\b(?:and then|then|after that|also|as well as|plus|once that's done)\b|;|\n/gi)?.length ?? 0;
  const verbs = request.match(/\b(?:find|check|draft|write|send|schedule|move|add|book|remind|compare|summari[sz]e|look up|search|prepare|reply|plan|research|set up|arrange)\b/gi) ?? [];
  const distinct = new Set(verbs.map(verb => verb.toLowerCase())).size;
  const chained = /\b(?:and|then)\s+(?:also\s+)?(?:find|check|draft|write|send|schedule|move|add|book|remind|compare|summari[sz]e|look up|search|prepare|reply|plan|research|set up|arrange)\b/i.test(request);
  if (steps >= 2 || distinct >= 3 || (chained && distinct >= 2)) add(3, 'several steps');
  else if (steps === 1 || distinct === 2) add(1, 'two steps');
  if (/\b(?:plan|strategy|prioriti[sz]e|figure out|compare|pros and cons|decide|trade-?offs?|analy[sz]e|proposal|report|agenda)\b/i.test(request)) add(3, 'needs judgment');
  if (/\b(?:everything|all my|across|whole week|this week|next week|this month)\b/i.test(request)) add(1, 'broad scope');
  if (history.length && /^(?:and |also |now |ok(?:ay)?,? |then )?(?:do|make|change|move|use|try|what about)\b/i.test(request.trim())) add(1, 'follow-up');
  return { score, reasons };
}

function rate(rows) {
  const scored = rows.filter(row => row.score !== null && row.score !== undefined).slice(0, 20);
  return scored.length ? { n: scored.length, rate: scored.reduce((sum, row) => sum + row.score, 0) / scored.length } : { n: 0, rate: null };
}

// history: recent runs for this owner and category, newest first, as { tier, score }.
export function chooseTier({ request, history = [], runs = [], random = Math.random }) {
  const category = categoryFor(request);
  const { score, reasons } = difficulty(request, history);
  const fast = rate(runs.filter(row => row.tier === 'fast'));
  const strong = rate(runs.filter(row => row.tier === 'strong'));
  let tier = score >= 3 ? 'strong' : 'fast';
  let reason = tier === 'strong' ? 'Harder request: ' + reasons.join(', ') + '.' : 'Simple request.';
  if (tier === 'fast' && fast.n >= 4 && fast.rate < 0.6) {
    tier = 'strong';
    reason = 'The fast model has worked ' + Math.round(fast.rate * 100) + '% of the time for ' + category + ', so Bob uses the stronger one.';
    if (random() < 0.1) {
      tier = 'fast';
      reason = 'Rechecking the fast model for ' + category + ' to see if it has improved.';
    }
  } else if (tier === 'strong' && score < 5 && fast.n >= 4 && fast.rate >= 0.85) {
    tier = 'fast';
    reason = 'The fast model has worked well for ' + category + ' (' + Math.round(fast.rate * 100) + '%), so Bob keeps it quick.';
  }
  const effort = tier === 'fast' ? (score === 0 ? 'none' : 'low') : (score >= 5 ? 'medium' : 'low');
  return { tier, model: tiers[tier].model, effort, steps: tiers[tier].steps, category, score, reason, stats: { fast, strong } };
}

export const outcomeScores = { saved: 1, up: 1, opened: 0.7, dismissed: 0.2, down: 0 };
