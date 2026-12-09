// The companion side of Bob: one ongoing conversation it never forgets, and what it has learned
// about the person, organized by topic like a personal wiki. Stored in that person's own database.

import { randomUUID } from 'node:crypto';

import { topicFor, topics } from './public/topics.js';

const maxTurns = 2000;
const maxMemories = 400;
const normalize = value => String(value).trim().toLowerCase().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');

export { topicFor, topics };
export function companionStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_turns (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY, topic TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
  `);
  const list = () => db.prepare('SELECT id, topic, text, source, created, updated FROM memories ORDER BY created').all();
  return {
    turns: (limit = 40) => db.prepare('SELECT role, text, created FROM chat_turns ORDER BY id DESC LIMIT ?').all(limit).reverse(),
    addTurn(role, text) {
      if (!['user', 'assistant'].includes(role)) return;
      const value = String(text ?? '').trim().slice(0, 2000);
      if (!value) return;
      db.prepare('INSERT INTO chat_turns (role, text, created) VALUES (?, ?, ?)').run(role, value, Date.now());
      db.prepare('DELETE FROM chat_turns WHERE id <= (SELECT id FROM chat_turns ORDER BY id DESC LIMIT 1 OFFSET ?)').run(maxTurns);
    },
    clearTurns: () => db.prepare('DELETE FROM chat_turns').run(),
    memories: list,
    remember(text, { topic, source = 'told', id } = {}) {
      const value = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!value) return null;
      const chosen = topics.includes(topic) ? topic : topicFor(value);
      const same = list().find(row => normalize(row.text) === normalize(value));
      if (same) return same;
      const entry = { id: id && /^[\w-]{8,64}$/.test(id) ? id : randomUUID(), topic: chosen, text: value, source: ['told', 'learned', 'intro', 'feedback'].includes(source) ? source : 'told', created: Date.now(), updated: Date.now() };
      db.prepare('INSERT OR IGNORE INTO memories VALUES (?, ?, ?, ?, ?, ?)').run(entry.id, entry.topic, entry.text, entry.source, entry.created, entry.updated);
      db.prepare('DELETE FROM memories WHERE id IN (SELECT id FROM memories ORDER BY created DESC LIMIT -1 OFFSET ?)').run(maxMemories);
      return entry;
    },
    update(id, { text, topic }) {
      const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
      if (!row) return null;
      const value = String(text ?? row.text).replace(/\s+/g, ' ').trim().slice(0, 300) || row.text;
      const chosen = topics.includes(topic) ? topic : row.topic;
      db.prepare('UPDATE memories SET text = ?, topic = ?, updated = ? WHERE id = ?').run(value, chosen, Date.now(), id);
      return { ...row, text: value, topic: chosen, updated: Date.now() };
    },
    forget: id => db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes > 0,
    forgetAll() {
      db.prepare('DELETE FROM memories').run();
      db.prepare('DELETE FROM chat_turns').run();
    },
  };
}
