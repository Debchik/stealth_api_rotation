const { createHash } = require('node:crypto');

const REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
const DIMENSIONS = 384;
// Keep cache keys tied to both model weights and token window pooling.
const VECTOR_FORMAT = REVISION + ':windows-v2';

function vectorKey(passages) {
  return createHash('sha256').update(VECTOR_FORMAT).update(JSON.stringify(passages)).digest('hex');
}

const NEIGHBORS = 64;
const CANDIDATE_FLOOR = 0.72;

// Keep a bounded, stable shortlist as we scan. In a large library most
// passages never reach the current tail, so they need no allocation or sort.
function offer(rows, similarity, chunk, vectors, offset, memory) {
  if (similarity < CANDIDATE_FLOOR || (rows.length === NEIGHBORS && similarity <= rows.at(-1).similarity)) return;
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (similarity > rows[middle].similarity) high = middle;
    else low = middle + 1;
  }
  rows.splice(low, 0, { chunk, similarity, vectors, offset, memory });
  if (rows.length > NEIGHBORS) rows.pop();
}

module.exports = { REVISION, DIMENSIONS, vectorKey, NEIGHBORS, CANDIDATE_FLOOR, offer };
