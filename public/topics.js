// Topics for what Bob knows about a person, shared by the server and the browser.
export const topics = ['About me', 'Family & friends', 'Health', 'Home', 'Work & money', 'Hobbies & interests', 'Likes & preferences', 'Plans & dates', 'Other'];
const normalize = value => String(value).trim().toLowerCase().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');

// A best guess at the topic for a fact saved without the model.
export function topicFor(text) {
  const value = ' ' + normalize(text) + ' ';
  const test = pattern => pattern.test(value);
  if (test(/\b(my name|call me|i am \d|i'm \d|years old|born|i live|retired|i was a|i used to be)\b/)) return 'About me';
  if (test(/\b(wife|husband|son|daughter|grand(son|daughter|kids?|children)|mom|mother|dad|father|sister|brother|friend|neighbou?r|niece|nephew|cousin|aunt|uncle|partner|family)\b/)) return 'Family & friends';
  if (test(/\b(doctor|dr\.|medicine|medication|pills?|blood|diabet|heart|knee|hip|allerg|surgery|appointment|therapy|pressure|health|hospital|dentist|eyes?|hearing)\b/)) return 'Health';
  if (test(/\b(house|home|garden|yard|roof|kitchen|dog|cat|pet|apartment|car|plumber)\b/)) return 'Home';
  if (test(/\b(work|job|boss|office|business|pension|bank|bills?|money|taxes|budget|grant|client)\b/)) return 'Work & money';
  if (test(/\b(love to|i love|enjoy|hobby|play|read|reading|puzzles?|crosswords?|bingo|games?|sports?|garden(ing)?|fish(ing)?|golf|knit|paint|church|music|cook(ing)?|walks?|travel)\b/)) return 'Hobbies & interests';
  if (test(/\b(prefer|preference|i like|i don't like|i dislike|favorite|favourite|please always|never)\b/)) return 'Likes & preferences';
  if (test(/\b(birthday|anniversary|trip|vacation|visit|wedding|next (week|month)|on (monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/)) return 'Plans & dates';
  return 'Other';
}


// Groups facts by topic, in the order above, for "What Bob knows about you".
export function byTopic(rows) {
  const groups = new Map(topics.map(topic => [topic, []]));
  for (const row of rows) groups.get(topics.includes(row.topic) ? row.topic : topicFor(row.text)).push(row);
  return [...groups].filter(([, group]) => group.length);
}
