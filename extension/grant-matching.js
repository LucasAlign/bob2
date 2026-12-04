export const facts = [
  ['name', 'Organization name', /^(?:(?:legal|official|applicant) )*(?:organization|organisation|nonprofit|agency) name$|^name of (?:the |your )?(?:applicant |nonprofit )?organi[sz]ation$|^legal name$/],
  ['website', 'Website', /^(?:organi[sz]ation |applicant )?(?:website(?: url)?|web site|homepage|url)$/],
  ['contact', 'Contact name', /^(?:primary |grant |applicant |organization )?contact(?: person| name| full name)?$/],
  ['email', 'Contact email', /^(?:primary |grant |applicant )?(?:contact )?(?:email|e mail)(?: address)?$/],
  ['phone', 'Contact phone', /^(?:primary |grant |organization )?(?:contact )?(?:phone|telephone)(?: number)?$/],
  ['city', 'City', /^(?:organi[sz]ation |applicant )?city$/],
  ['state', 'State or province', /^(?:organi[sz]ation |applicant )?(?:state|province|state or province|state province)$/],
  ['mission', 'Mission statement', /\b(?:mission|purpose of (?:your |the )?organi[sz]ation)\b/, true],
  ['community', 'People and communities served', /\b(?:population served|communities served|community served|who (?:do you serve|you serve|you work with)|whom do you serve|target population|people (?:you serve|served)|whom (?:you serve|your organization serves))\b/, true],
  ['programs', 'Current programs', /\b(?:current programs|core programs|existing programs|programs and services|what programs (?:do you offer|do you run)|organizational activities)\b/, true],
  ['outcomes', 'Past outcomes and evidence', /\b(?:track record|past (?:program )?(?:outcomes|impact|results)|previous (?:outcomes|results)|outcomes achieved|demonstrated impact)\b/, true],
];

export function keyFor(value) {
  return value.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function grantAnswer(profile, question) {
  const key = keyFor(question);
  const approved = profile?.answers?.find(entry => keyFor(entry.question) === key);
  if (approved) return { text: approved.text, source: 'Saved answer for this question' };
  const direct = key.replace(/^(?:what is|please provide|provide|enter|list) (?:your |the )?/, '').replace(/^your /, '');
  // Compound prompts and forward-looking requests need project-specific context.
  if (/\b(?:proposed|planned|this project|this grant|budget|requested|requesting|will|how much|tax id|ein|signature|certify)\b/.test(direct)) return null;
  const matches = facts.filter(([, , pattern]) => pattern.test(direct));
  if (matches.length !== 1) return null;
  const [id, label] = matches[0];
  const text = profile?.facts?.[id];
  return text ? { text, source: label } : null;
}

export function grantPrefill(profile, fields) {
  return fields.flatMap(field => {
    const answer = grantAnswer(profile, field.label);
    if (!answer || field.type === 'number' || field.type === 'date') return [];
    const value = field.choices
      ? field.choices.find(choice => [choice.label, choice.value].some(option => keyFor(option) === keyFor(answer.text)))?.value
      : field.type === 'textarea' ? answer.text : /[\r\n]/.test(answer.text) ? '' : answer.text;
    return value ? [[field.id, value]] : [];
  });
}
