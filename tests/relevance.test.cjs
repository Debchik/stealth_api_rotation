const test = require('node:test');
const assert = require('node:assert/strict');
const { KnowledgeBase } = require('../src/knowledge/library.cjs');
const { SemanticIndex } = require('../src/knowledge/semantic-index.cjs');
const { DIMENSIONS } = require('../src/knowledge/embedding-model.cjs');
const { retrieveKnowledge } = require('../src/knowledge/retrieval.cjs');
const scenario = require('./helpers/app-scenario.cjs');

function corpus() {
  const library = new KnowledgeBase('/tmp');
  library.indexDocument('a', 'research.md', 'JTBD. Как гости оценивают качество жилья при бронировании?', 'work');
  library.indexDocument('b', 'booking.md', 'Пользователи бронируют жильё в приложении.', 'work');
  library.indexDocument('c', 'interviews.md', 'Конфликт с соседями из-за шума.', 'work');
  return library;
}

function indexFor(library, scores) {
  const index = new SemanticIndex({ documents: library.documents, directory: '/tmp', onChange() {} });
  index.embed = async () => Float32Array.of(1, ...new Float32Array(DIMENSIONS - 1));
  for (const [id, score] of Object.entries(scores)) {
    const vector = new Float32Array(DIMENSIONS);
    vector[0] = score;
    vector[1] = Math.sqrt(1 - score ** 2);
    index.vectors.set(id, vector);
  }
  return index;
}

test('a weak semantic cluster and a stray word are insufficient evidence, even in a small profile', async () => {
  const library = corpus();
  const index = indexFor(library, { a: 0.852, b: 0.849, c: 0.842 });
  for (const query of ['Как ты оцениваешь архитектуру и качество Artёmio?', '2 плюс 2.', 'Спасибо!', 'How does compaction work?']) {
    assert.deepEqual(await retrieveKnowledge(library, index, query, undefined, 'work'), [], query);
    assert.deepEqual(await retrieveKnowledge(library, null, query, undefined, 'work'), [], query);
  }
});

test('one real source wins over the nearest unrelated passages, including on keyword-only requests', async () => {
  const library = corpus();
  library.indexDocument('duplicate', 'copy.md', 'Конфликт с соседями из-за шума.', 'work');
  const index = indexFor(library, { a: 0.852, b: 0.849, c: 0.842 });
  for (const search of [index, null]) {
    const result = await retrieveKnowledge(library, search, 'Расскажи про конфликт с соседями', undefined, 'work');
    assert.equal(result.length, 1);
    assert.match(result[0].text, /соседями/);
    const acronym = await retrieveKnowledge(library, search, 'Что такое JTBD?', undefined, 'work');
    assert.deepEqual(acronym.map(row => row.name), ['research.md']);
  }
});

test('the current question takes precedence over unrelated speech and a stale screenshot', async () => {
  const h = scenario();
  h.run("knowledgeBase.indexDocument('b', 'booking.md', 'Velvet subscriptions cost 42 credits.', 'global')");
  h.speak('How much do Velvet subscriptions cost?', { id: 'speech', source: 'Computer' });
  const result = await h.send({ text: 'How does a compiler work?', screenText: 'Velvet subscriptions' });
  assert.doesNotMatch(result.text, /42 credits|quoted reference material/);
  assert.match(result.text, /How much do Velvet subscriptions cost/);
  assert.equal(h.chat().messages[0].context.knowledgeSources, undefined);
});

test('an unrelated retry does not keep a stale source list after search is switched off', async () => {
  const h = scenario();
  h.run("knowledgeBase.indexDocument('a', 'price.md', 'Velvet subscriptions cost 42 credits.', 'global')");
  await h.send('What do Velvet subscriptions cost?');
  h.complete({ text: '42' });
  assert.equal(h.chat().messages[0].context.knowledgeSources.length, 1);
  await h.action('widget-preferences', { knowledgeSearch: false });
  await h.action('retry');
  assert.equal(h.chat().messages[0].context.knowledgeSources, undefined);
  assert.doesNotMatch(h.calls.at(-1).text, /42 credits/);
});

test('a short acknowledgement does not revive unrelated speech or OCR', async () => {
  const h = scenario();
  h.run("knowledgeBase.indexDocument('b', 'booking.md', 'Velvet subscriptions cost 42 credits.', 'global')");
  h.speak('How much do Velvet subscriptions cost?', { id: 'speech', source: 'Computer' });
  const result = await h.send({ text: 'Спасибо!', screenText: 'Velvet subscriptions' });
  assert.doesNotMatch(result.text, /42 credits|quoted reference material/);
});

test('semantic evidence is measured within the current profile, excluding disabled memories', async () => {
  const library = corpus();
  library.indexDocument('d', 'unrelated.md', 'Other project', 'other');
  library.indexDocument('e', 'Paused', 'Archived decision', 'work', { memory: true, enabled: false });
  const query = 'Как я получу деньги обратно?';
  const cluster = indexFor(library, { a: 0.85, b: 0.84, c: 0.83, d: 0.1, e: 0.1 });
  assert.deepEqual(await retrieveKnowledge(library, cluster, query, undefined, 'work'), []);
  library.indexDocument('f', 'refunds.md', 'Возврат средств на карту.', 'work');
  const standout = indexFor(library, { a: 0.78, b: 0.79, c: 0.77, d: 0.93, e: 0.96, f: 0.87 });
  const results = await retrieveKnowledge(library, standout, query, undefined, 'work');
  assert.deepEqual(results.map(row => row.name), ['refunds.md']);
});

test('a partial keyword match needs a semantic lead and support from nearby passages', async () => {
  const library = new KnowledgeBase('/tmp');
  const scores = {};
  for (let i = 0; i < 16; ++i) {
    library.indexDocument(String(i), i + '.md', i < 5 ? 'Apartment advice ' + i : 'Other notes ' + i, 'work');
    scores[i] = i === 0 ? 0.86 : i < 8 ? 0.84 : 0.79;
  }
  const index = indexFor(library, scores);
  const query = 'What matters when choosing an apartment?';
  const results = await retrieveKnowledge(library, index, query, undefined, 'work');
  assert.deepEqual(results.map(row => row.name), ['0.md']);
  await library.remove('4');
  assert.deepEqual(await retrieveKnowledge(library, index, query, undefined, 'work'), []);
});

test('a short memory does not win by standing out from unrelated documents alone', async () => {
  const library = corpus();
  library.indexDocument('d', 'Дом', 'Собаку зовут Плюш.', 'work', { memory: true });
  const index = indexFor(library, { a: 0.73, b: 0.75, c: 0.74, d: 0.84 });
  assert.deepEqual(await retrieveKnowledge(library, index, 'Как зовут кота?', undefined, 'work'), []);
  const matches = await retrieveKnowledge(library, index, 'Как зовут собаку?', undefined, 'work');
  assert.equal(matches[0].memory, true);
});
