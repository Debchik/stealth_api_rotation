const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const testDirectory = require('./helpers/test-directory.cjs');
const { KnowledgeBase } = require('../src/knowledge/library.cjs');
const { SemanticIndex } = require('../src/knowledge/semantic-index.cjs');
const { DIMENSIONS } = require('../src/knowledge/embedding-model.cjs');

// Unit vectors with known cosine similarity to the query [1, 0, ...].
function vectors(scores) {
  const data = new Float32Array(scores.length * DIMENSIONS);
  for (const [i, score] of scores.entries()) {
    data[i * DIMENSIONS] = score;
    data[i * DIMENSIONS + 1] = Math.sqrt(1 - score * score);
  }
  return data;
}

test('SQLite preserves full-profile ranking, tied passages and scoped paraphrase evidence', async t => {
  const directory = await testDirectory(t, 'knowledge-ranking');
  const library = new KnowledgeBase(path.join(directory, 'files'));
  const options = { documents: library.documents, directory, onChange() {} };
  const reference = new SemanticIndex(options);
  const sqlite = new SemanticIndex({ ...options, store: library.store });
  try {
    const scores = new Map();
    async function add(name, score, text = 'Reference.', fields, profile = 'project') {
      scores.set(name, score);
      return library.add(name, text, profile, fields);
    }

    // The winner only clears the lift threshold when the weak tail contributes
    // to the mean. More than 64 equally strong runners-up fill the shortlist.
    const winner = await add('winner', 0.848);
    await add('ties', 0.82, 'archive '.repeat(11_000));
    const tail = await add('tail', 0.719, 'archive '.repeat(11_000));
    await add('lexical', 0.821, 'Copper compass bearings.');
    const edge = await add('edge', 0.721);
    const memory = await add('memory', 0.818, 'Copper compass bearings are my specialty.', { memory: true });
    const disabled = await add('disabled', 0.99, 'Off.', { enabled: false });
    await add('foreign', 1, 'Elsewhere.', {}, 'other');

    for (const [id, doc] of library.documents) {
      reference.vectors.set(id, vectors(doc.chunks.map(() => scores.get(doc.name))));
    }
    reference.status = 'ready';
    reference.embed = sqlite.embed = async (texts, query) => vectors(texts.map(text =>
      query ? 1 : scores.get(text.split('\n', 1)[0])));
    await sqlite.indexAll();
    assert.equal((await library.store.vectorKeys()).get(tail).count, library.documents.get(tail).chunks.length);

    async function search(index) {
      const shortlist = {};
      const hits = await index.search('refund process', library.searchableIds('project'), false, shortlist);
      // The exact personal match survives even with 64 higher-scoring references.
      const lexical = await index.search('copper compass bearings', library.searchableIds('project'), false);
      let centroid, evidence;
      index.paraphrases.find = async (_question, _vector, candidates, mean) => {
        centroid = Array.from(mean.slice(0, 2));
        evidence = candidates.filter(row => !row.memory).map(({ chunk, vectors, offset }) =>
          [chunk.name, vectors[offset], vectors[offset + 1]]);
        return [];
      };
      // Narrow the search without re-indexing. Memory is excluded from the
      // centroid, while even below-floor passages still contribute to it.
      await index.search('refund process timeline', new Set([winner, tail, edge, memory, disabled]));
      return {
        names: hits.map(hit => hit.name), lexical: lexical.map(hit => hit.name),
        direct: shortlist.direct.map(c => [c.name, c.number]), centroid, evidence,
      };
    }

    const expected = await search(reference);
    assert.deepEqual(expected.names, ['winner']);
    assert.deepEqual(expected.lexical, ['lexical', 'memory']);
    assert.deepEqual(expected.direct.slice(2), Array.from({ length: 11 }, (_, i) => ['ties', i + 1]));
    assert.deepEqual(expected.evidence.map(([name]) => name), ['winner', 'edge']);
    assert.deepEqual(await search(sqlite), expected);
  } finally {
    reference.close();
    sqlite.close();
    await library.close();
  }
});
