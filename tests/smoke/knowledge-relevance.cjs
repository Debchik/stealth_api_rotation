const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const testDirectory = require('../helpers/test-directory.cjs');
const { KnowledgeBase } = require('../../src/knowledge/library.cjs');
const { SemanticIndex } = require('../../src/knowledge/semantic-index.cjs');
const { REVISION } = require('../../src/knowledge/embedding-model.cjs');
const { retrieveKnowledge } = require('../../src/knowledge/retrieval.cjs');

// Run separately from the offline unit suite. The first run downloads the
// pinned E5 model and starts the optional pair model download unless
// ARTEMIO_TEST_MODEL_CACHE points at a populated cache.
// The documents and their index are synthetic and live in a temporary directory.
const cases = [
  ['Что стоит узнать перед заселением?',
    'До заселения стоит уточнить этаж, ограничения по шуму и время выдачи ключей.'],
  ['Как путешественники ищут ночлег?',
    'В поисках ночлега путешественники проверяют объявления и смотрят на карте, где находится дом.'],
  ['Какие разногласия возникли у постояльцев?',
    'Между постояльцами и соседями снизу произошёл конфликт из-за утреннего шума.'],
  ['Насколько важны тихие номера?',
    'Тишина в номерах важна для семей с маленькими детьми. Из десяти семей восемь поставили её на первое место.'],
  ['Какие факторы влияли на выбор отеля?',
    'Главными критериями при выборе отеля оказались охраняемая парковка, завтрак и лифт.'],
  ['Что постояльцы хотят выяснить до заезда?',
    'До заезда гости хотят уточнить, разрешён ли ранний приезд и есть ли место для коляски.'],
  ['Как жильцы узнали про плохую звукоизоляцию?',
    'О плохой звукоизоляции жильцы догадались, когда услышали сквозь стену разговор соседей.'],
];

test('local E5 retrieves each answer and abstains when only the other documents are available', async t => {
  const directory = await testDirectory(t, 'knowledge-e5');
  const library = new KnowledgeBase(directory);
  const documents = cases.map(([, answer]) => answer).concat([
    'Соблюдайте правила дорожного движения.', 'В городе работают музеи и театры.',
    'Продление подписки выполняется автоматически.', 'Обучение персонала начнётся в четверг.',
    'Сотрудники встречаются в офисе дважды в неделю.',
  ]);
  for (const [i, text] of documents.entries()) library.indexDocument('s' + i, 's' + i + '.txt', text, 'test');
  const index = new SemanticIndex({ documents: library.documents, directory, onChange() {} });
  const cache = process.env.ARTEMIO_TEST_MODEL_CACHE || path.resolve('.build', 'test-models');
  index.model = path.join(cache, REVISION);
  t.after(() => index.close());
  index.refresh();
  await index.indexing;
  assert.equal(index.status, 'ready');
  for (const [i, [query, answer]] of cases.entries()) {
    await t.test(query, async () => {
      const retrieve = () => retrieveKnowledge(library, index, query, undefined, 'test');
      const document = library.documents.get('s' + i);
      assert.deepEqual((await retrieve()).map(hit => hit.text), [answer]);
      document.enabled = false;
      try {
        assert.deepEqual(await retrieve(), []);
      } finally {
        document.enabled = true;
      }
    });
  }
});
