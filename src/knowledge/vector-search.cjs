const { DIMENSIONS, NEIGHBORS, CANDIDATE_FLOOR, offer } = require('./vector-format.cjs');

function dot(a, b) {
  let total = 0;
  for (let i = 0; i < DIMENSIONS; i++) total += a[i] * b[i];
  return total;
}

function floatView(Type, bytes) {
  return bytes.byteOffset % Type.BYTES_PER_ELEMENT
    ? new Type(bytes.slice().buffer)
    : new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
}

// Use ordinary BLOB columns so exactly the same database also opens on a
// platform without the extension. Scope the scan before evaluating distance.
function databaseScan(db, native) {
  const summary = db.prepare(`SELECT count, sums, max_norm2 FROM vector_sets s
    JOIN documents d ON d.id = s.document_id
    WHERE document_id = ? AND signature = ? AND revision = ?`);
  const select = db.prepare(`SELECT position, embedding FROM chunk_vectors WHERE document_id = ?
    ${native ? 'AND vec_distance_L2(embedding, ?) <= ?' : ''} ORDER BY position`);
  return {
    summary({ id, key, revision }) { return summary.get(id, key, revision); },
    rows(id, query, maxNorm2, floor) {
      if (!native) return select.iterate(id);
      // ||x-q||² = ||x||² + ||q||² - 2<x,q>. Use an upper bound on
      // ||x||² plus headroom for float32 rounding, then rescore survivors
      // with the original JS dot product to preserve thresholds and ties.
      const distance = Math.sqrt(Math.max(0, maxNorm2 + dot(query, query) - 2 * floor));
      return select.iterate(id, query, distance + 0.001);
    },
  };
}

function searchVectors(query, scope, scan) {
  const references = [], memories = [], profileMean = new Float64Array(DIMENSIONS);
  let total = 0, passages = 0, noteTotal = 0, notes = 0;
  for (const record of scope) {
    const { id, memory, vectors } = record;
    const rows = memory ? memories : references;
    const stats = vectors ? null : scan.summary(record);
    if (!vectors && !stats) continue;
    const sums = stats ? floatView(Float64Array, stats.sums) : new Float64Array(DIMENSIONS);
    const count = stats ? stats.count : vectors.length / DIMENSIONS;
    if (vectors) {
      // Unpersisted batches remain usable while a full disk is being cleared.
      for (let position = 0; position < count; position++) {
        const offset = position * DIMENSIONS;
        const value = vectors.subarray(offset, offset + DIMENSIONS);
        for (let i = 0; i < DIMENSIONS; i++) sums[i] += value[i];
        offer(rows, dot(value, query), { id, position }, value, 0, memory);
      }
    } else {
      const floor = rows.length === NEIGHBORS ? rows.at(-1).similarity : CANDIDATE_FLOOR;
      for (const { position, embedding } of scan.rows(id, query, stats.max_norm2, floor)) {
        const value = floatView(Float32Array, embedding);
        offer(rows, dot(value, query), { id, position }, value, 0, memory);
      }
    }
    // Weak passages contribute to the baseline even when no candidate survived.
    if (memory) {
      notes += count;
      noteTotal += dot(sums, query);
    } else {
      passages += count;
      total += dot(sums, query);
      for (let i = 0; i < DIMENSIONS; i++) profileMean[i] += sums[i];
    }
  }
  return { references, memories, profileMean, total, passages, noteTotal, notes };
}

module.exports = { databaseScan, searchVectors };
