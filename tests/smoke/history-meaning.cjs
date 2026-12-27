// Uses the same pinned multilingual E5 weights and cache as knowledge-relevance.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const scenario = require('../helpers/app-scenario.cjs');
const { SemanticIndex } = require('../../src/knowledge/semantic-index.cjs');

test('local history search finds paraphrases across languages without a literal match', async t => {
  const app = scenario();
  const index = new SemanticIndex({ documents: new Map(), directory: process.env.ARTEMIO_TEST_MODEL_CACHE ||
    path.resolve('.build', 'test-models'), onChange() {} });
  app.application.materials.state.semanticIndex = index;
  t.after(() => index.close());
  await index.embed(['warm-up'], true);
  const target = app.chat().id;
  app.speak('При отмене заказа возврат средств на карту занимает две недели.');
  for (const text of ['Мы согласовали график отпусков до сентября.', 'Скорость загрузки выросла в три раза.',
    'Встречаемся в офисе у входа.', 'The hotel has two double bedrooms.']) {
    app.application.sessions.newSession().messages.push({ role: 'user', text });
  }
  await app.application.persistence.flush();
  await app.application.sessions.historyMeaning.start();
  const query = 'When will I get my money back after cancellation?';
  const { hits, unavailable } = await app.action('search-history', { query, semantic: true });
  assert.equal(unavailable, false);
  assert.equal(hits[0]?.id, target, JSON.stringify(hits));
  assert.equal(hits[0].source, 'speech');
  assert.ok(hits[0].similarity > 0);
});
