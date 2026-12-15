import { organizations, editOrganization } from './grants.js';
import { facts, forgetEverything, forgetFact, rememberFact, updateFact } from './conversation.js';
import { byTopic, topics } from './topics.js';
import { phoneReminders } from './push.js';

const phraseKey = 'bob-learned-phrases-v1';
const contextKey = 'bob-active-memory-organization';
const normalize = value => value.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');

export function rememberedPhrases(storage = localStorage) {
  try {
    const rows = JSON.parse(storage.getItem(phraseKey));
    return Array.isArray(rows) ? rows.filter(row => typeof row?.phrase === 'string' && typeof row.meaning === 'string') : [];
  } catch { return []; }
}

function same(a, b) {
  return (a.organization || '') === (b.organization || '') && normalize(a.phrase) === normalize(b.phrase);
}

export function savePhrase(entry, replacing, storage = localStorage) {
  const rows = rememberedPhrases(storage).filter(row => !same(row, entry) && (!replacing || !same(row, replacing)));
  storage.setItem(phraseKey, JSON.stringify([...rows, entry].slice(-80)));
}

export function forgetPhrase(entry, storage = localStorage) {
  storage.setItem(phraseKey, JSON.stringify(rememberedPhrases(storage).filter(row => !same(row, entry))));
}

export function resolvePhrase(request, storage = localStorage) {
  const organization = storage.getItem(contextKey);
  const candidates = rememberedPhrases(storage).filter(row => normalize(row.phrase) === normalize(request));
  return candidates.find(row => row.organization && row.organization === organization)?.meaning ??
    candidates.find(row => !row.organization)?.meaning ?? request;
}

export function validPhrase(wording, meaning, intentFor) {
  return Boolean(wording && meaning && !['unknown', 'teach', 'phrases'].includes(intentFor(meaning).kind) &&
    !['teach', 'phrases'].includes(intentFor(wording).kind));
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function action(label, run) {
  const node = element('button', label);
  node.type = 'button';
  node.className = 'quiet';
  node.addEventListener('click', run);
  return node;
}

export function memoryView($, intentFor, openFacts) {
  const active = $('memory-organization');
  const scope = $('memory-scope');
  let editing;
  const notify = message => { $('memory-status').textContent = message; };
  const pushPanel = phoneReminders({ $, notify });

  function options(select, label, rows, value = '') {
    select.replaceChildren(new Option(label, ''), ...rows.map(row => new Option(row.facts.name, row.id)));
    select.value = rows.some(row => row.id === value) ? value : '';
  }

  function render() {
    const rows = organizations();
    options(active, 'No organization selected', rows, localStorage.getItem(contextKey));
    options(scope, 'Everywhere', rows, scope.value);
    const phrases = rememberedPhrases();
    $('memory-phrases').replaceChildren(...phrases.map(entry => {
      const item = element('li');
      const text = element('div');
      text.append(element('strong', entry.phrase + ' → ' + entry.meaning),
        element('p', rows.find(row => row.id === entry.organization)?.facts.name ?? 'Everywhere'));
      item.append(text, action('Edit phrase', () => {
        editing = entry;
        $('memory-phrase').value = entry.phrase;
        $('memory-meaning').value = entry.meaning;
        scope.value = entry.organization ?? '';
        $('memory-phrase').focus();
      }), action('Forget phrase', () => {
        try {
          forgetPhrase(entry);
          editing = null;
          $('memory-phrase-form').reset();
          render();
          notify('Phrase removed.');
        } catch (error) { notify(error.message); }
      }));
      return item;
    }));
    if (!phrases.length) $('memory-phrases').append(element('li', 'Teach Bob a phrase to get started.'));

    // What Bob knows, as topic pages with a timeline: newest first, when it learned it, and how.
    const known = facts();
    $('memory-known').replaceChildren(...byTopic(known).map(([topic, group]) => {
      const page = element('li');
      page.className = 'memory-topic';
      page.append(element('h4', topic + ' (' + group.length + ')'));
      const timeline = element('ul');
      for (const entry of [...group].sort((a, b) => String(b.saved).localeCompare(String(a.saved)))) {
        const item = element('li');
        const when = entry.saved ? new Date(entry.saved).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
        const how = entry.source === 'learned' ? 'Bob picked this up' : entry.source === 'intro' ? 'From getting to know you' : 'You told Bob';
        const text = element('span', entry.text);
        const meta = element('small', [how, when].filter(Boolean).join(' · '));
        meta.className = 'memory-when';
        const move = element('select');
        move.setAttribute('aria-label', 'Topic for: ' + entry.text);
        for (const option of topics) {
          const choice = element('option', option);
          choice.value = option;
          choice.selected = option === topic;
          move.append(choice);
        }
        move.addEventListener('change', () => { updateFact(entry.id, { topic: move.value }); render(); notify('Moved to ' + move.value + '.'); });
        item.append(text, meta, move, action('Change', () => {
          const next = prompt('Change what Bob remembers:', entry.text);
          if (!next?.trim()) return;
          updateFact(entry.id, { text: next.trim() });
          render();
          notify('Updated.');
        }), action('Forget', () => {
          forgetFact(entry.id);
          render();
          notify('Forgotten.');
        }));
        timeline.append(item);
      }
      page.append(timeline);
      return page;
    }));
    if (!known.length) $('memory-known').append(element('li', 'Nothing yet. Just talk to Bob, and it will learn about you as you go.'));
    $('memory-forget-all').hidden = !known.length;

    fetch('/api/checkins').then(response => response.ok ? response.json() : { due: [], upcoming: [] }).then(({ due = [], upcoming = [] }) => {
      const rows = [...due, ...upcoming];
      $('memory-checkins').replaceChildren(...rows.map(row => {
        const item = element('li');
        const when = new Date(row.due).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        const repeat = row.repeat === 'daily' ? ' · every day' : row.repeat === 'weekly' ? ' · every week' : '';
        const post = (path, body) => fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        item.append(element('span', (row.kind === 'reminder' ? '⏰ ' : '💬 ') + row.text + ' · ' + when + repeat + (row.paused ? ' · paused' : '')));
        // What actually happened to the phone notification. "Sent" means the phone's notification service took it.
        const sent = row.delivery;
        if (sent && (sent.accepted || sent.retrying || sent.failed || sent.missed)) {
          const at = sent.acceptedAt ? new Date(sent.acceptedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
          item.append(element('small', sent.accepted ? '📱 Sent to ' + sent.accepted + (sent.accepted === 1 ? ' device' : ' devices') + (at ? ' at ' + at : '') :
            sent.retrying ? '📱 Not sent yet. Bob is trying again.' : sent.missed ? '📱 Not sent: Bob was offline when this was due.' :
            '📱 Not sent: ' + (sent.error || 'the phone didn’t accept it.')));
        }
        if (row.kind === 'reminder') item.append(action(row.paused ? 'Resume' : 'Pause', async () => {
          await post('checkins/pause', { id: row.id, paused: !row.paused });
          render();
          notify(row.paused ? 'Resumed.' : 'Paused. Bob won’t send this until you resume it.');
        }));
        item.append(action('Remove', async () => {
          await post('checkins/remove', { id: row.id });
          render();
          notify('Removed.');
        }));
        return item;
      }));
      if (!rows.length) $('memory-checkins').append(element('li', 'Nothing planned. Try “Remind me to call Mom at 5.”'));
    }).catch(() => {});
    pushPanel.render();

    fetch('/api/agent/stats').then(response => response.ok ? response.json() : { rows: [] }).then(({ rows: stats = [] }) => {
      $('agent-stats').tBodies[0].replaceChildren(...stats.map(row => {
        const line = element('tr');
        for (const value of [row.category, row.tier === 'strong' ? 'Deeper' : 'Quick', String(row.runs), String(row.rated),
          row.rated ? Math.round(row.rate * 100) + '%' : '–']) line.append(element('td', value));
        return line;
      }));
      $('agent-stats').hidden = !stats.length;
      $('agent-stats-empty').hidden = Boolean(stats.length);
    }).catch(() => {});

    const profile = rows.find(row => row.id === active.value);
    $('memory-facts').hidden = !profile;
    $('memory-answers').replaceChildren(...(profile?.answers ?? []).map(entry => {
      const row = element('li');
      const label = element('label', entry.question);
      const input = element('textarea');
      input.rows = 3;
      input.maxLength = 3000;
      input.value = entry.text;
      label.append(input);
      function change(remove) {
        const text = input.value.trim();
        if (!remove && !text) { input.focus(); return; }
        try {
          editOrganization(profile.id, current => ({ ...current, answers: current.answers.flatMap(answer =>
            answer.question !== entry.question ? [answer] : remove ? [] : [{ ...answer, text }]) }));
          render();
          notify(remove ? 'Remembered answer removed.' : 'Remembered answer updated.');
        } catch (error) { notify(error.message); }
      }
      row.append(label, action('Save answer', () => change(false)), action('Forget answer', () => change(true)));
      return row;
    }));
    if (!profile?.answers.length) $('memory-answers').append(element('li', profile ? 'No remembered answers for this organization.' :
      'Select an organization to edit its remembered answers.'));
  }

  active.addEventListener('change', () => {
    localStorage.setItem(contextKey, active.value);
    scope.value = active.value;
    render();
  });
  $('memory-facts').addEventListener('click', () => openFacts(active.value));
  $('memory-forget-all').addEventListener('click', async () => {
    if (!confirm('Forget everything Bob knows about you, and your whole conversation? This can’t be undone.')) return;
    try { await forgetEverything(); render(); notify('Done. Bob has forgotten everything about you.'); }
    catch (error) { notify(error.message); }
  });
  $('memory-fact-form').addEventListener('submit', event => {
    event.preventDefault();
    try {
      if (!rememberFact($('memory-fact').value)) return;
      $('memory-fact-form').reset();
      render();
      notify('Bob will remember that.');
    } catch (error) { notify(error.message); }
  });
  $('memory-phrase-form').addEventListener('submit', event => {
    event.preventDefault();
    const phrase = $('memory-phrase').value.trim();
    const meaning = $('memory-meaning').value.trim();
    if (!validPhrase(phrase, meaning, intentFor)) { notify('Use a request Bob already understands, such as “Open my calendar.”'); return; }
    try {
      savePhrase({ phrase, meaning, organization: scope.value }, editing);
      editing = null;
      $('memory-phrase-form').reset();
      render();
      notify('Phrase saved.');
    } catch (error) { notify(error.message); }
  });
  return render;
}
