const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { parentPort, workerData } = require('node:worker_threads');
const { GLOBAL_MATERIAL_PROFILE, MEMORY_LIMIT, searchTitle, documentFields, excerpts } = require('./library.cjs');
const { databaseScan, searchVectors } = require('./vector-search.cjs');
const { DIMENSIONS, vectorKey } = require('./vector-format.cjs');

const { directory, file, native } = workerData;
const VERSION = 1;
const BYTES = DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;
const schema = `
  CREATE TABLE documents(
    id TEXT PRIMARY KEY NOT NULL, profile_id TEXT NOT NULL, name TEXT NOT NULL,
    body TEXT NOT NULL, metadata TEXT NOT NULL, revision TEXT NOT NULL
  );
  CREATE TABLE sources(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);
  CREATE TABLE pending_import(id TEXT PRIMARY KEY NOT NULL);
  CREATE TABLE vector_sets(
    document_id TEXT PRIMARY KEY NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    signature TEXT NOT NULL, count INTEGER NOT NULL, max_norm2 REAL NOT NULL,
    sums BLOB NOT NULL CHECK(length(sums) = ${DIMENSIONS * 8})
  );
  CREATE TABLE chunk_vectors(
    document_id TEXT NOT NULL REFERENCES vector_sets(document_id) ON DELETE CASCADE,
    position INTEGER NOT NULL, embedding BLOB NOT NULL CHECK(length(embedding) = ${BYTES}),
    PRIMARY KEY(document_id, position)
  ) WITHOUT ROWID;
  PRAGMA user_version = ${VERSION};
`;

let db, extension, scan;
function transaction(action, begin = 'BEGIN IMMEDIATE') {
  db.exec(begin);
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* An I/O failure may have rolled back already. */ }
    throw error;
  }
}

function open() {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  db = new DatabaseSync(file, { allowExtension: native });
  try {
    if (native) {
      try {
        require('sqlite-vec').load(db);
        extension = db.prepare('SELECT vec_version() AS version').get().version;
      } catch {
        // Windows ARM64 and builds without the native module use the same BLOBs.
        extension = undefined;
      } finally { db.enableLoadExtension(false); }
    }
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version !== VERSION && (version || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())) {
      throw new Error('Unsupported knowledge database version.');
    }
    if (!version) db.exec('PRAGMA page_size = 8192');
    if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal') throw new Error('WAL mode is unavailable.');
    db.exec('PRAGMA synchronous = FULL; PRAGMA journal_size_limit = 4194304; PRAGMA mmap_size = 268435456');
    transaction(() => {
      if (!db.prepare('PRAGMA user_version').get().user_version) {
        db.exec(schema);
        migrate();
      } else {
        for (const { id } of db.prepare('SELECT id FROM pending_import').all()) importDocument(id);
      }
    });
  } catch (error) {
    db.close();
    db = undefined;
    throw error;
  }
}

function validate(data) {
  if (typeof data?.name !== 'string' || typeof data.text !== 'string' || !data.text.trim() ||
      (data.memory === true && data.text.length > MEMORY_LIMIT) ||
      (data.profileId !== undefined && typeof data.profileId !== 'string')) throw new Error('Invalid document');
  documentFields(data);
}

function migrate() {
  if (!fs.statSync(directory, { throwIfNoEntry: false })) return;
  for (const name of fs.readdirSync(directory)) {
    if (/^[0-9a-f-]{36}\.json$/.test(name)) importDocument(name.slice(0, -5));
    if (name === 'sources.json') setSources(JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')));
  }
}

function importDocument(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid document ID.');
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(directory, id + '.json'), 'utf8'));
    validate(data);
  } catch {
    // Retry unreadable originals on the next launch, never re-import a deleted document.
    db.prepare('INSERT OR IGNORE INTO pending_import VALUES (?)').run(id);
    return;
  }
  const revision = put(id, data);
  db.prepare('DELETE FROM pending_import WHERE id = ?').run(id);
  const target = path.join(directory, 'semantic', 'vectors', id + '.bin');
  // The cache is optional. A missing, inaccessible or broken cache should
  // never prevent recovery of a readable source document.
  let bytes, passages;
  try {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat?.isFile()) return;
    passages = Array.from(excerpts(data.text), text => searchTitle(data) + '\n' + text);
    if (stat.size !== 32 + passages.length * BYTES) return;
    bytes = fs.readFileSync(target);
  } catch { return; }
  const key = vectorKey(passages);
  if (bytes.length !== 32 + passages.length * BYTES || bytes.subarray(0, 32).toString('hex') !== key) return;
  const vectors = new Float32Array(bytes.buffer, bytes.byteOffset + 32, passages.length * DIMENSIONS);
  if (vectors.every(Number.isFinite)) putVectors(id, revision, key, vectors);
}

function setSources(sources) {
  if (!Array.isArray(sources)) throw new Error('Invalid knowledge sources.');
  db.prepare('INSERT OR REPLACE INTO sources VALUES (1, ?)').run(JSON.stringify(sources));
}

function unpack(row) {
  // JSON strings preserve embedded NULs and unpaired surrogates in extracted text.
  return { ...JSON.parse(row.metadata), profileId: row.profile_id, name: JSON.parse(row.name), text: JSON.parse(row.body) };
}

function put(id, data) {
  validate(data);
  const { profileId = GLOBAL_MATERIAL_PROFILE, name, text, ...metadata } = data;
  const revision = randomUUID();
  // REPLACE cascades to vectors in the same commit. A late embedding batch must
  // match this exact revision before it can populate the replacement document.
  db.prepare('INSERT OR REPLACE INTO documents VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, profileId, JSON.stringify(name), JSON.stringify(text), JSON.stringify(metadata), revision);
  return revision;
}

function patch(id, fields) {
  const row = db.prepare('SELECT metadata FROM documents WHERE id = ?').get(id);
  if (!row) return false;
  const metadata = { ...JSON.parse(row.metadata), ...fields };
  documentFields(metadata);
  db.prepare('UPDATE documents SET metadata = ? WHERE id = ?').run(JSON.stringify(metadata), id);
  return true;
}

function putVectors(id, revision, key, vectors) {
  if (db.prepare('SELECT revision FROM documents WHERE id = ?').get(id)?.revision !== revision) return false;
  if (!(vectors instanceof Float32Array) || !vectors.length || vectors.length % DIMENSIONS) throw new Error('Invalid embedding batch.');
  const count = vectors.length / DIMENSIONS;
  const sums = new Float64Array(DIMENSIONS);
  let maxNorm2 = 0;
  for (let i = 0; i < count; i++) {
    let squared = 0;
    for (let j = 0; j < DIMENSIONS; j++) {
      const value = vectors[i * DIMENSIONS + j];
      sums[j] += value;
      squared += value * value;
    }
    maxNorm2 = Math.max(maxNorm2, squared);
  }
  if (!Number.isFinite(maxNorm2)) throw new Error('Invalid embedding.');
  db.prepare('INSERT OR REPLACE INTO vector_sets VALUES (?, ?, ?, ?, ?)').run(id, key, count, maxNorm2, sums);
  const insert = db.prepare('INSERT INTO chunk_vectors VALUES (?, ?, ?)');
  for (let i = 0; i < count; i++) insert.run(id, i, vectors.subarray(i * DIMENSIONS, (i + 1) * DIMENSIONS));
  return true;
}

const operations = {
  load() {
    return transaction(() => ({
      records: db.prepare('SELECT * FROM documents ORDER BY rowid').all().map(row =>
        ({ id: row.id, revision: row.revision, data: unpack(row) })),
      unreadable: db.prepare('SELECT count(*) AS n FROM pending_import').get().n,
      extension,
    }), 'BEGIN');
  },
  read(id) {
    const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
    return row && unpack(row);
  },
  put,
  patch: (id, fields) => transaction(() => patch(id, fields)),
  remove(id) {
    transaction(() => {
      db.prepare('DELETE FROM documents WHERE id = ?').run(id);
      db.prepare('DELETE FROM pending_import WHERE id = ?').run(id);
    });
  },
  getSources() {
    const row = db.prepare('SELECT payload FROM sources').get();
    return row && JSON.parse(row.payload);
  },
  setSources,
  vectorKeys() {
    const keys = db.prepare(`SELECT document_id, signature, count FROM vector_sets s WHERE count =
      (SELECT count(*) FROM chunk_vectors c WHERE c.document_id = s.document_id)`).all();
    return new Map(keys.map(row => [row.document_id, row]));
  },
  putVectors: (...args) => transaction(() => putVectors(...args)),
  search(query, scope) {
    scan ??= databaseScan(db, extension);
    return transaction(() => searchVectors(query, scope, scan), 'BEGIN');
  },
  close() { db?.close(); },
};

parentPort.on('message', ({ method, args }) => {
  try {
    if (!db && method !== 'close') open();
    parentPort.postMessage({ result: operations[method](...args) });
  } catch (error) {
    const { message, code, errcode } = error;
    parentPort.postMessage({ error: { message, code, errcode } });
  }
  if (method === 'close') parentPort.close();
});
