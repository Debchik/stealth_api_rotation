const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const testDirectory = require('../helpers/test-directory.cjs');
const { KnowledgeBase } = require('../../src/knowledge/library.cjs');
const { SemanticIndex } = require('../../src/knowledge/semantic-index.cjs');
const { REVISION } = require('../../src/knowledge/embedding-model.cjs');
const { retrieveKnowledge } = require('../../src/knowledge/retrieval.cjs');

// Run with node --test tests/smoke/knowledge-relevance.cjs. The first run
// downloads both pinned models unless ARTEMIO_TEST_MODEL_CACHE is populated.
const accommodation = [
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

const operations = [
  ['When will I get my money back after cancellation?',
    'При отмене заказа возврат средств на карту занимает две недели.'],
  ['What are the support hours?',
    'Служба поддержки отвечает ежедневно с 9:00 до 21:00.'],
  ['Нужен ли второй фактор при входе?',
    'Двухфакторная аутентификация обязательна для всех сотрудников.'],
  ['Насколько ускорился API?',
    'После оптимизации API время ответа сократилось с 900 до 150 мс.'],
  ['Как вернуть деньги за поездку на такси?',
    'Расходы на такси возмещаются при предъявлении чека.'],
  ['Сколько стоит подписка на тариф «Команда»?',
    'Подписка на тариф «Команда» стоит 20 USD в месяц.'],
];

async function addCorpus(library, profile, cases, distractors) {
  const documents = cases.map(([, answer]) => answer).concat(distractors);
  for (const [i, text] of documents.entries()) {
    const id = profile + i;
    await library.add(id + '.txt', text, profile);
  }
}

async function prepareModels(t, library, directory) {
  const index = new SemanticIndex({ documents: library.documents, store: library.store, directory, onChange() {} });
  const cache = process.env.ARTEMIO_TEST_MODEL_CACHE || path.resolve('.build', 'test-models');
  index.model = path.join(cache, REVISION);
  t.after(() => index.close());
  // Surface E5 download and runtime errors before refresh can convert them
  // into a generic index status.
  await index.embed(['Search warm-up'], true);
  index.refresh();
  await index.indexing;
  assert.equal(index.status, 'ready', 'E5 failed to index the synthetic documents');

  // A cold MiniLM download runs in the background. Never evaluate quality in
  // the fallback mode, even when the first scoring request times out.
  const probe = () => index.scorePairs('Which day?', ['The meeting is on Friday.']);
  const scores = await probe();
  const deadline = Date.now() + 300_000;
  while (index.rerankerStatus !== 'ready') {
    if (index.rerankerStatus === 'unavailable' || !index.worker) {
      assert.fail('MiniLM failed to download or initialize. Check network access, the model cache and ONNX Runtime.');
    }
    if (Date.now() >= deadline) assert.fail('MiniLM did not become ready within five minutes.');
    await delay(100);
  }
  assert.ok(Number.isFinite((scores ?? await probe())?.[0]), 'MiniLM failed to score a test pair after initialization');
  return {
    async search(...args) {
      const results = await index.search(...args);
      assert.equal(index.status, 'ready', 'E5 stopped during retrieval');
      return results;
    },
    async scorePairs(question, texts) {
      const values = await index.scorePairs(question, texts);
      assert.ok(values?.length === texts.length && values.every(Number.isFinite),
        'MiniLM failed or timed out while scoring candidates for ' + question);
      return values;
    },
  };
}

async function checkCorpus(t, library, semantic, profile, cases, allowedMisses = 0) {
  const misses = [];
  for (const [i, [query, answer]] of cases.entries()) {
    await t.test(query, async () => {
      const retrieve = () => retrieveKnowledge(library, semantic, query, undefined, profile);
      const document = [...library.documents.values()].find(doc => doc.name === profile + i + '.txt');
      const hits = await retrieve();
      if (allowedMisses && !hits.length) misses.push(query);
      else assert.deepEqual(hits.map(hit => hit.text), [answer]);
      document.enabled = false;
      try {
        assert.deepEqual(await retrieve(), []);
      } finally {
        document.enabled = true;
      }
    });
  }
  t.diagnostic('Unanswered questions: ' + JSON.stringify(misses));
  assert.ok(misses.length <= allowedMisses, 'Too many unanswered questions: ' + misses.join(' / '));
}

test('local semantic search with multilingual E5 and MiniLM', { timeout: 600_000 }, async t => {
  const directory = await testDirectory(t, 'knowledge-e5');
  const library = new KnowledgeBase(directory);
  t.after(() => library.close());
  await library.load();
  t.diagnostic('Knowledge database backend ' + (library.vectorExtension || 'JavaScript'));
  await addCorpus(library, 's', accommodation, [
    'Соблюдайте правила дорожного движения.', 'В городе работают музеи и театры.',
    'Продление подписки выполняется автоматически.', 'Обучение персонала начнётся в четверг.',
    'Сотрудники встречаются в офисе дважды в неделю.',
  ]);
  await addCorpus(library, 'p', operations, [
    'Для восстановления доступа к учётной записи перейдите по ссылке из письма.',
    'Курьер привезёт посылку в пятницу после полудня.',
    'Для посетителей предусмотрена бесплатная парковка у входа.',
    'Ежегодный оплачиваемый отпуск составляет 28 календарных дней.',
  ]);
  const semantic = await prepareModels(t, library, directory);
  assert.equal((await library.store.vectorKeys()).size, library.documents.size);
  await t.test('accommodation questions require the exact passage', t =>
    checkCorpus(t, library, semantic, 's', accommodation));
  await t.test('paraphrases and cross-language questions reject nearby but incorrect answers', async t => {
    // Allow one abstention on a positive query, never a wrong source.
    await checkCorpus(t, library, semantic, 'p', operations, 1);
    assert.deepEqual(await retrieveKnowledge(library, semantic,
      'Сколько стоит подписка на тариф «Бизнес»?', undefined, 'p'), []);
  });
});
