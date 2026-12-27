const { DIMENSIONS } = require('../knowledge/vector-format.cjs');

const bytes = DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;

// A derived, local-only table. Creating it lazily also upgrades existing v1
// histories without rewriting sessions or making their recovery depend on E5.
function createHistoryVectors(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS history_vectors(
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    digest TEXT NOT NULL, vector BLOB, PRIMARY KEY(session_id, digest)
  ) WITHOUT ROWID`);
  const session = db.prepare('SELECT id FROM sessions WHERE chat_id = ?');
  const existing = db.prepare('SELECT digest, length(vector) AS size FROM history_vectors WHERE session_id = ?');
  const remove = db.prepare('DELETE FROM history_vectors WHERE session_id = ? AND digest = ?');
  const insert = db.prepare('INSERT INTO history_vectors(session_id, digest) VALUES (?, ?)');
  const update = db.prepare('UPDATE history_vectors SET vector = ? WHERE session_id = ? AND digest = ?');
  const rows = db.prepare('SELECT digest, vector FROM history_vectors WHERE session_id = ? AND length(vector) = ?');

  function prepare({ id, digests }) {
    const chat = session.get(id);
    if (!chat) return [];
    const added = new Set(digests);
    const missing = new Set(digests);
    for (const { digest, size } of existing.all(chat.id)) {
      if (!added.delete(digest)) remove.run(chat.id, digest);
      else if (size === bytes) missing.delete(digest);
    }
    for (const digest of added) insert.run(chat.id, digest);
    return [...missing];
  }

  function save({ id, digests, vectors }) {
    const chat = session.get(id);
    if (!chat) return;
    if (vectors.length !== DIMENSIONS * digests.length || !vectors.every(Number.isFinite)) {
      throw new Error('Invalid history embeddings.');
    }
    // Never reinsert a passage removed while its embedding was in flight.
    digests.forEach((digest, i) => {
      update.run(vectors.subarray(i * DIMENSIONS, (i + 1) * DIMENSIONS), chat.id, digest);
    });
  }

  // Keep the vector scan on the SQLite worker. Only the best digest per
  // eligible chat crosses back to the main process, never an old snippet.
  function nearest({ ids, vector }) {
    const hits = [];
    for (const id of ids) {
      const chat = session.get(id);
      if (!chat) continue;
      let best;
      for (const { digest, vector: blob } of rows.iterate(chat.id, bytes)) {
        const values = new Float32Array(blob.buffer, blob.byteOffset, DIMENSIONS);
        let similarity = 0;
        for (let i = 0; i < DIMENSIONS; i++) similarity += values[i] * vector[i];
        if (similarity >= 0.8 && (!best || similarity > best.similarity)) best = { id, digest, similarity };
      }
      if (best) hits.push(best);
    }
    return hits;
  }

  return { prepare, save, nearest };
}

module.exports = { createHistoryVectors };
