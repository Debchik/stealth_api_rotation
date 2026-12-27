const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { searchSchema, createHistorySearch } = require('./history-search.cjs');
const { createHistoryVectors } = require('./history-vectors.cjs');

const DATABASE = 'history.sqlite';
const VERSION = 1;
const PROFILE_LISTS = ['modes', 'materialProfiles', 'contextItems', 'quickReplyAttachments'];
const CHAT_LISTS = ['messages', 'transcript', 'transcriptReplies', 'attachments', 'noteFiles'];
const CHAT_FIELDS = ['notes', 'lastPreparedRequest', 'teleprompter'];

const schema = `
  CREATE TABLE settings(name TEXT PRIMARY KEY, payload TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE profile_items(
    kind TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY(kind, position)
  ) WITHOUT ROWID;
  CREATE TABLE sessions(id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
  CREATE TABLE entries(
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL,
    UNIQUE(session_id, kind, position)
  );
  ${searchSchema}
  PRAGMA user_version = ${VERSION};
`;

function transaction(db, begin, action) {
  db.exec(begin);
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // SQLITE_FULL and some I/O errors can roll back the transaction themselves.
    try { db.exec('ROLLBACK'); } catch { /* Keep the original error. */ }
    throw error;
  }
}

function initialized(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version === VERSION) return true;
  if (!version && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) return false;
  throw new Error('Unsupported history database version.');
}

// Each list has a stored length so a missing row cannot silently turn into
// a shorter conversation and then be committed by the next autosave.
function restoreLists(owner, kinds, statement, ...params) {
  for (const kind of kinds) {
    if (!Object.hasOwn(owner, kind)) continue;
    const length = owner[kind];
    const items = [];
    for (const { position, payload } of statement.iterate(...params, kind)) {
      if (position !== items.length) throw new Error('Invalid saved history order.');
      items.push(JSON.parse(payload));
    }
    if (items.length !== length) throw new Error('Incomplete saved history.');
    owner[kind] = items;
  }
}

function snapshot(db) {
  if (!initialized(db)) return;
  const state = Object.fromEntries(db.prepare('SELECT name, payload FROM settings').all()
    .map(({ name, payload }) => [name, JSON.parse(payload)]));
  restoreLists(state, PROFILE_LISTS, db.prepare('SELECT position, payload FROM profile_items WHERE kind = ? ORDER BY position'));

  // Order is stored separately so prepending a chat never rewrites older chats.
  const order = state.sessions;
  if (!Array.isArray(order) || new Set(order).size !== order.length ||
      db.prepare('SELECT count(*) AS count FROM sessions').get().count !== order.length) {
    throw new Error('Invalid saved chat list.');
  }
  const header = db.prepare('SELECT id, payload FROM sessions WHERE chat_id = ?');
  const rows = db.prepare('SELECT position, payload FROM entries WHERE session_id = ? AND kind = ? ORDER BY position');
  state.sessions = order.map(chatId => {
    const { id, payload } = header.get(chatId);
    const chat = JSON.parse(payload);
    if (chat.id !== chatId) throw new Error('Invalid saved chat.');
    restoreLists(chat, CHAT_LISTS, rows, id);
    for (const kind of CHAT_FIELDS) {
      if (Object.hasOwn(chat, kind)) chat[kind] = JSON.parse(rows.get(id, kind).payload);
    }
    return chat;
  });
  return state;
}

// A separate reader sees one complete commit, including uncheckpointed WAL pages.
function readHistory(directory) {
  const file = path.join(directory, DATABASE);
  if (!fs.statSync(file, { throwIfNoEntry: false })) return;
  const db = new DatabaseSync(file, { readOnly: true });
  try { return transaction(db, 'BEGIN', () => snapshot(db)); }
  finally { db.close(); }
}

function createWriter(db, search) {
  const set = db.prepare(`INSERT INTO settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE
    SET payload = excluded.payload WHERE payload != excluded.payload`);
  const unset = db.prepare('DELETE FROM settings WHERE name = ?');
  const keys = db.prepare("SELECT name FROM settings WHERE name != 'sessions'");
  const putItem = db.prepare(`INSERT INTO profile_items VALUES (?, ?, ?) ON CONFLICT(kind, position) DO UPDATE
    SET payload = excluded.payload WHERE payload != excluded.payload`);
  const trimItems = db.prepare('DELETE FROM profile_items WHERE kind = ? AND position >= ?');
  const sessionId = db.prepare('SELECT id FROM sessions WHERE chat_id = ?');
  const remove = db.prepare('DELETE FROM sessions WHERE chat_id NOT IN (SELECT value FROM json_each(?))');
  const putSession = db.prepare(`INSERT INTO sessions(chat_id, payload) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE
    SET payload = excluded.payload WHERE payload != excluded.payload RETURNING id`);
  const putEntry = db.prepare(`INSERT INTO entries(session_id, kind, position, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id, kind, position) DO UPDATE SET payload = excluded.payload
    WHERE payload != excluded.payload RETURNING id`);
  const trimEntries = db.prepare('DELETE FROM entries WHERE session_id = ? AND kind = ? AND position >= ?');

  function saveEntries(id, kind, items) {
    let modified = trimEntries.run(id, kind, items.length).changes > 0;
    for (const [position, item] of items.entries()) {
      const changed = putEntry.get(id, kind, position, JSON.stringify(item));
      if (changed) {
        modified = true;
        search.index(changed.id, kind, item);
      }
    }
    return modified;
  }

  function saveSession(session) {
    const header = { ...session };
    for (const kind of CHAT_LISTS) header[kind] = session[kind]?.length;
    for (const kind of CHAT_FIELDS) header[kind] = session[kind] === undefined ? undefined : true;
    const updated = putSession.get(session.id, JSON.stringify(header));
    const id = (updated ?? sessionId.get(session.id)).id;
    let modified = !!updated;
    for (const kind of CHAT_LISTS) {
      if (saveEntries(id, kind, session[kind] ?? []) && kind !== 'attachments') modified = true;
    }
    for (const kind of CHAT_FIELDS) {
      if (saveEntries(id, kind, session[kind] === undefined ? [] : [session[kind]]) && kind === 'notes') modified = true;
    }
    return modified;
  }

  return ({ settings, order, changed }) => {
    if (new Set(order).size !== order.length) throw new Error('Duplicate chat IDs.');
    if (order.some(id => typeof id !== 'string' || !id || id.includes('\0') || !id.isWellFormed())) {
      throw new Error('Invalid chat ID.');
    }
    const sequence = JSON.stringify(order);
    if (set.run('sessions', sequence).changes) remove.run(sequence);
    const modified = [];
    for (const session of changed) {
      if (saveSession(session)) modified.push(session.id);
    }

    const data = { ...settings };
    for (const kind of PROFILE_LISTS) {
      const items = data[kind] || [];
      trimItems.run(kind, items.length);
      for (const [position, item] of items.entries()) putItem.run(kind, position, JSON.stringify(item));
      data[kind] = items.length;
    }
    for (const { name } of keys.all()) if (data[name] === undefined) unset.run(name);
    for (const [name, value] of Object.entries(data)) {
      if (value !== undefined) set.run(name, JSON.stringify(value));
    }
    return modified;
  };
}

class HistoryDatabase {
  constructor(directory) {
    this.directory = directory;
    this.file = directory === ':memory:' ? directory : path.join(directory, DATABASE);
    this.legacy = directory === ':memory:' ? undefined : path.join(directory, 'history.json');
  }

  open() {
    if (this.db) return this.db;
    if (this.file !== ':memory:') {
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      // SQLite derives the WAL and shared-memory file permissions from the database.
      try { fs.closeSync(fs.openSync(this.file, 'wx', 0o600)); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const db = new DatabaseSync(this.file);
    try {
      db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON');
      initialized(db); // Reject unfamiliar files before changing journal settings.
      const { journal_mode: mode } = db.prepare('PRAGMA journal_mode = WAL').get();
      if (mode !== 'wal' && this.file !== ':memory:') throw new Error('WAL mode is unavailable.');
      db.exec('PRAGMA synchronous = FULL; PRAGMA journal_size_limit = 4194304');
      this.db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  load() {
    let saved;
    if (this.db || (this.legacy && fs.statSync(this.file, { throwIfNoEntry: false }))) {
      const db = this.open();
      saved = transaction(db, 'BEGIN', () => snapshot(db));
    }
    this.initialized = !!saved;
    if (!saved && this.legacy && fs.statSync(this.legacy, { throwIfNoEntry: false })) {
      const data = JSON.parse(fs.readFileSync(this.legacy, 'utf8'));
      this.importing = true;
      return { saved: data, legacy: true };
    }
    return { saved: saved ?? {} };
  }

  write(change) {
    if (!this.initialized && !this.importing && this.legacy && fs.statSync(this.legacy, { throwIfNoEntry: false })) {
      throw new Error('Load existing history before writing.');
    }
    const db = this.open();
    const modified = transaction(db, 'BEGIN IMMEDIATE', () => {
      if (initialized(db) !== !!this.initialized) throw new Error('History changed. Reload before writing.');
      if (!this.initialized) {
        db.exec(schema);
        this.search = this.writer = undefined;
      }
      this.search ??= createHistorySearch(db);
      this.search.refreshLabels();
      this.writer ??= createWriter(db, this.search);
      return this.writer(change);
    });
    this.initialized = true;
    this.importing = false;
    return modified;
  }

  candidates(query) {
    if (!this.initialized) return null;
    this.search ??= createHistorySearch(this.db);
    return this.search.candidates(query);
  }

  prepareVectors(input) {
    if (!this.initialized) return [];
    this.vectors ??= createHistoryVectors(this.db);
    return transaction(this.db, 'BEGIN IMMEDIATE', () => this.vectors.prepare(input));
  }

  saveVectors(input) {
    if (!this.initialized) return;
    this.vectors ??= createHistoryVectors(this.db);
    return transaction(this.db, 'BEGIN IMMEDIATE', () => this.vectors.save(input));
  }

  nearestVectors(input) {
    if (!this.initialized) return [];
    this.vectors ??= createHistoryVectors(this.db);
    return this.vectors.nearest(input);
  }

  close() {
    this.db?.close();
    this.db = undefined;
    this.vectors = undefined;
  }
}

module.exports = { DATABASE, HistoryDatabase, readHistory };
