// Which AI Bob uses. Claude (ANTHROPIC_API_KEY) is preferred; OpenAI (OPENAI_API_KEY) still works as a fallback.
// BOB_AI_PROVIDER=openai or =anthropic picks one when both keys are set.

import Anthropic from '@anthropic-ai/sdk';

const defaults = {
  anthropic: { fast: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' },
  openai: { fast: 'gpt-5.4-mini', strong: 'gpt-5.4' },
};
const fallbackModels = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-1', 'claude-fable-5-2']);

export function aiProvider() {
  const claude = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  const openai = Boolean(process.env.OPENAI_API_KEY?.trim());
  const choice = process.env.BOB_AI_PROVIDER?.trim().toLowerCase();
  if (choice === 'openai' && openai) return 'openai';
  if (choice === 'anthropic' && claude) return 'anthropic';
  return claude ? 'anthropic' : openai ? 'openai' : null;
}

export const aiConfigured = () => aiProvider() !== null;

// BOB_FAST_MODEL / BOB_STRONG_MODEL override a tier, but only with a model from the provider in use.
export function modelFor(tier, provider = aiProvider() ?? 'anthropic') {
  const chosen = process.env[tier === 'fast' ? 'BOB_FAST_MODEL' : 'BOB_STRONG_MODEL']?.trim();
  if (chosen && (provider === 'anthropic') === chosen.startsWith('claude-')) return chosen;
  return defaults[provider][tier];
}

let client;
let clientKey;
export function claude() {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!client || clientKey !== apiKey) {
    client = new Anthropic({ apiKey, maxRetries: 1, timeout: 90_000 });
    clientKey = apiKey;
  }
  return client;
}

// Claude's effort levels. Older OpenAI names map to the nearest one.
export function claudeEffort(effort) {
  return ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? effort : 'low';
}

// One Messages API call. Uses the beta endpoint for server-side fallback where the model supports it,
// so a rare safety decline is answered by another Claude model instead of failing.
export function claudeMessage(params, options) {
  if (fallbackModels.has(params.model)) {
    return claude().beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, options);
  }
  return claude().messages.create(params, options);
}

export function imageBlock(dataUrl) {
  const [, mediaType, data] = dataUrl.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/) ?? [];
  return mediaType ? { type: 'image', source: { type: 'base64', media_type: mediaType, data } } : null;
}
