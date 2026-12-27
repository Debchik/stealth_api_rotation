const { createHash } = require('node:crypto');
const { selectedAnswer, finishAnswer } = require('../conversation/answer-versions.cjs');
const { fold, visibleNotes, visibleAnswer } = require('../conversation/meeting-search.cjs');
const { chatMessageText, interfaceLocales, translator } = require('../shared/i18n.js');

// Keep only trigram membership. The original entries supply snippets and the
// final substring check, including matches spread across several entries.
const searchSchema = `
  CREATE TABLE search_catalog(id INTEGER PRIMARY KEY, digest TEXT NOT NULL);
  CREATE VIRTUAL TABLE history_fts USING fts5(
    text, tokenize='trigram case_sensitive 1', content='', contentless_delete=1, detail=none
  );
  CREATE TRIGGER history_fts_delete AFTER DELETE ON entries BEGIN
    DELETE FROM history_fts WHERE rowid = old.id;
  END;
  CREATE TRIGGER history_fts_update AFTER UPDATE OF payload ON entries BEGIN
    DELETE FROM history_fts WHERE rowid = old.id;
  END;
`;

const translations = interfaceLocales.map(({ id }) => translator(id));
let catalogDigest;

function messageText(message) {
  const answer = selectedAnswer(message);
  if (message.role === 'assistant' && typeof answer.text === 'string') return visibleAnswer(answer, answer.text);
  if (!answer.labelKey && !answer.transcriptLabel) return answer.text;
  // Changing the UI locale also changes historical chat labels.
  return translations.map(ui => chatMessageText(ui, answer)).join('\n');
}

function searchableText(kind, value) {
  if (kind === 'transcript') return value.text;
  if (kind === 'noteFiles') return value.name + '.' + value.format + '\n' + value.text;
  if (kind === 'notes' && typeof value === 'string') {
    const visible = visibleNotes(value);
    return visible === value ? value : visible + '\n' + value;
  }
  if (kind !== 'messages') return;
  const text = messageText(value);
  if (value.state !== 'working' || !value.answerVersions?.length) return text;
  // A restart can restore the prior version before the next autosave.
  const interrupted = [{ ...value }];
  finishAnswer(interrupted, 0, 'interrupted');
  return [text, messageText(interrupted[0])].join('\n');
}

function searchTerm(query) {
  let longest = '';
  let length = 2;
  for (const word of fold(query).split(/\s+/u)) {
    if (word.length <= length || word.includes('\0') || !word.isWellFormed()) continue;
    const size = [...word].length;
    if (size > length) {
      longest = word;
      length = size;
    }
  }
  return longest;
}

function createHistorySearch(db) {
  catalogDigest ??= createHash('sha256').update(JSON.stringify(require('../shared/locales.js'))).digest('hex');
  const catalog = db.prepare('SELECT digest FROM search_catalog WHERE id = 1');
  const current = () => catalog.get()?.digest === catalogDigest;
  const add = db.prepare('INSERT INTO history_fts(rowid, text) VALUES (?, ?)');
  const find = db.prepare(`
    SELECT DISTINCT sessions.chat_id FROM history_fts
    JOIN entries ON entries.id = history_fts.rowid
    JOIN sessions ON sessions.id = entries.session_id WHERE history_fts MATCH ?
  `);

  function index(id, kind, value) {
    const text = searchableText(kind, value);
    if (typeof text !== 'string') return;
    const folded = fold(text);
    if (folded.length >= 3) add.run(id, folded);
  }

  // A new release may translate old labels differently. Only rebuild those
  // messages, in the same transaction as the first save after the upgrade.
  function refreshLabels() {
    if (current()) return;
    const remove = db.prepare('DELETE FROM history_fts WHERE rowid = ?');
    const labels = db.prepare(`SELECT id, payload FROM entries WHERE kind = 'messages'
      AND (instr(payload, '"labelKey":') OR instr(payload, '"transcriptLabel":') OR instr(payload, '"suggestions":') OR instr(payload, '<choice'))`);
    for (const { id, payload } of labels.iterate()) {
      remove.run(id);
      index(id, 'messages', JSON.parse(payload));
    }
    db.prepare('INSERT OR REPLACE INTO search_catalog(id, digest) VALUES (1, ?)').run(catalogDigest);
  }

  function candidates(query) {
    const term = searchTerm(query);
    if (!term || !current()) return null;
    // detail=none only accepts individual trigrams. Bound the work even for
    // pasted text, and quote every literal independently of FTS syntax.
    const chars = [...term];
    const last = chars.length - 3;
    const starts = new Set([0, Math.floor(last / 2), last]);
    const match = [...starts].map(i => '"' + chars.slice(i, i + 3).join('').replaceAll('"', '""') + '"');
    return find.all(match.join(' AND ')).map(row => row.chat_id);
  }

  return { index, candidates, refreshLabels };
}

module.exports = { searchSchema, createHistorySearch, searchTerm };
