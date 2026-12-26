// Run with a local E5 cache. Only synthetic utterances enter the worker.
const assert = require('node:assert/strict');
const path = require('node:path');
const { SemanticIndex } = require('../../src/knowledge/semantic-index.cjs');
const { warmIntent, analyzeTurn, repeatedQuestion } = require('../../src/conversation/question-intent.cjs');
const { detectQuestion } = require('../../src/conversation/automatic-replies.cjs');

const ignored = [
  'Можно начинать?', 'Все подключились?', 'Сделаем перерыв?', 'Давайте сделаем паузу?', 'У всех работает звук?',
  'У всех работает звук сейчас?', 'А у вас работает микрофон?', 'Всем хорошо слышно?', 'Видно ли мой экран?', 'Вы меня слышите?', 'Давайте пока дождёмся остальных участников встречи',
  'Я сейчас открою презентацию', 'Спасибо', 'Всё работает.', 'Сроки соблюдены.', 'Нет ограничений.', 'Это пример.', 'We finished the migration.',
];
const questions = [
  'Как устроена Kafka? Какие есть ограничения?', 'Как устроен Redis? Какие есть ограничения?',
  'Объясните, как устроена очередь', 'Какие есть ограничения?', 'Хотелось бы понять, как устроен кэш.', 'А сроки.',
  'Мне интересно ваше мнение.', 'A walkthrough of the changes would help.', 'It would be great to hear an example.',
  'I would appreciate a concrete example.', 'Можете показать, как это устроено?', 'Мне было бы полезно услышать пример.',
];
async function main() {
  const directory = process.env.ARTEMIO_TEST_MODEL_CACHE || path.resolve('.build', 'test-models');
  const index = new SemanticIndex({ documents: new Map(), directory, onChange() {} });
  try {
    await warmIntent(index);
    assert.ok(index.worker, 'Set ARTEMIO_TEST_MODEL_CACHE to a cache with the installed E5 model.');
    async function detect(text) {
      const semantic = new Map((await analyzeTurn(index, text)).map(row => [row.text, row]));
      return detectQuestion(text, {}, 'Как работает Redis?', semantic);
    }
    const signatures = [];
    for (const text of [...ignored, ...questions]) {
      const result = await detect(text);
      assert.equal(!!result, questions.includes(text), text);
      if (result) signatures.push(result.signature);
    }
    assert.notEqual(signatures[0], signatures[1]);
    const request = 'Мне было бы полезно услышать пример.';
    for (const prefix of ['Понятно. ', 'Спасибо. ']) assert.equal((await detect(prefix + request)).question, request);
    assert.ok(repeatedQuestion(await detect('How does Kafka work?'), await detect('Explain how Kafka really works.')));
    assert.ok(!repeatedQuestion(await detect('Как перенести данные из Redis в PostgreSQL?'),
      await detect('Как перенести данные из PostgreSQL в Redis?')));
    assert.ok(!repeatedQuestion(await detect('Как перенести данные из Redis в PostgreSQL?'),
      await detect('Как перенести данные в Redis из PostgreSQL?')));
    assert.ok(!repeatedQuestion(await detect('Какие преимущества Kafka и недостатки Redis?'),
      await detect('Какие недостатки Kafka и преимущества Redis?')));
    console.log('Passed', ignored.length + questions.length + 6, 'intent checks with the cached local model');
  } finally { index.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
