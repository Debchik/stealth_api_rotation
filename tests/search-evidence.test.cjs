const test = require('node:test');
const assert = require('node:assert/strict');
const { supportsFact } = require('../src/knowledge/evidence.cjs');
const { KnowledgeBase } = require('../src/knowledge/library.cjs');
const { SemanticIndex } = require('../src/knowledge/semantic-index.cjs');
const { DIMENSIONS } = require('../src/knowledge/embedding-model.cjs');
const { retrieveKnowledge } = require('../src/knowledge/retrieval.cjs');

test('price evidence matches the subject, amount and denomination in the same statement', () => {
  const question = 'Сколько стоит подписка на тариф «Север»?';
  for (const amount of ['25 USD', 'USD 12', '1 200,50 ₽', '€20', 'пять евро', 'бесплатно']) {
    assert.ok(supportsFact(question, 'Подписка на тариф «Север» — ' + amount + '.'), amount);
  }
  for (const text of [
    'Тариф «Юг» стоит 20 USD.',
    'Тариф «Север Плюс» стоит 20 USD.',
    'Тариф «Север» пока обсуждается. Тариф «Юг» стоит 20 USD.',
    'Подписка на тариф «Север» стоит дорого. Встреча на 2 этаже. Оплата в рублях.',
    'Подписка на тариф «Север» стоит дорого. Доставка стоит 400 рублей.',
  ]) assert.equal(supportsFact(question, text), false, text);
  assert.equal(supportsFact('Какая цена подписки?', 'Цена подписки обсуждается.'), false);
  assert.ok(supportsFact('Во сколько обходится аренда?', 'Аренда обходится в 500 рублей.'));
  assert.ok(supportsFact('Во сколько начало?', 'Начало в 10:30.'));
  assert.equal(supportsFact('Во сколько начало?', 'Стоимость 500 рублей.'), false);
  assert.equal(supportsFact('Когда закрывается бассейн?', 'Бассейн на улице Сосновой, 4.'), false);
  assert.ok(supportsFact('Когда закрывается бассейн?', 'Бассейн работает до 20:30.'));
  assert.ok(supportsFact('What time does the pool close?', 'The pool closes at 9 PM.'));
  assert.ok(supportsFact('How much does hosting cost?', 'Hosting costs 35 GBP.'));
  assert.equal(supportsFact('How much does hosting cost?', 'Hosting starts on June 4.'), false);
});

test('a requirement alone does not explain the setup procedure', () => {
  const query = 'Как включить шифрование?';
  const policy = 'Шифрование обязательно для всех.';
  assert.equal(supportsFact(query, policy), false);
  assert.ok(supportsFact(query, policy + ' Откройте настройки и выберите защиту данных.'));
  assert.ok(supportsFact('Обязательно ли шифрование?', policy));
});

test('names, spelled-out quantities and durations must refer to the requested fact', () => {
  assert.ok(supportsFact('Как зовут автора статьи?', 'Автор статьи — Лидия Кузнецова.'));
  assert.equal(supportsFact('Как зовут автора статьи?', 'Редактора зовут Сергей.'), false);
  assert.ok(supportsFact('Как зовут кота?', 'Кота зовут Барсик.'));
  assert.equal(supportsFact('Как зовут кота?', 'Собаку зовут Плюш.'), false);
  assert.ok(supportsFact('Сколько человек в команде?', 'В команде одиннадцать человек.'));
  assert.ok(supportsFact('How many seats are available?', 'В зале до пяти свободных мест.'));
  assert.ok(supportsFact('Как долго идёт обработка?', 'Обработка занимает до восьми часов.'));
  assert.equal(supportsFact('Как долго идёт обработка?', 'В обработке пять заказов.'), false);
  assert.equal(supportsFact('Сколько свободных мест?', 'До пятницы мы не работаем.'), false);
  assert.equal(supportsFact('На каком этаже офис?', 'Офис открыт с 10 часов.'), false);
  assert.ok(supportsFact('На каком этаже офис?', 'Офис на третьем этаже.'));
  assert.ok(supportsFact('How long does delivery take?', 'Delivery can take two days.'));
  assert.ok(supportsFact('Сколько времени заняли переговоры?', 'Переговоры заняли двенадцать часов.'));
  assert.equal(supportsFact('Сколько минут длится занятие?', 'Занятие 12. Пауза длится 5 минут.'), false);
  assert.equal(supportsFact('Сколько минут длится занятие?', 'Вопрос 12 про занятие. Минуты посчитаем позже.'), false);
  assert.equal(supportsFact('What is the weight limit?', 'Capacity is 40 litres.'), false);
  assert.ok(supportsFact('What is the weight limit?', 'Rated for 12 kg.'));
  assert.equal(supportsFact('Какая ширина стола?', 'Стол продаётся за 3000 рублей.'), false);
  assert.ok(supportsFact('Какой ширины стол?', 'Ширина стола 90 см.'));
});

function localIndex(texts, similarities, scores) {
  const library = new KnowledgeBase('unused');
  const index = new SemanticIndex({ documents: library.documents, directory: 'unused', onChange() {} });
  index.embed = async () => Float32Array.of(1, ...new Float32Array(DIMENSIONS - 1));
  for (const [i, text] of texts.entries()) {
    library.indexDocument(String(i), i + '.md', text, 'test');
    const vector = new Float32Array(DIMENSIONS);
    vector[0] = similarities[i];
    vector[1] = Math.sqrt(1 - vector[0] ** 2);
    index.vectors.set(String(i), vector);
  }
  index.scorePairs = async (_, passages) => passages.map(text => scores[texts.indexOf(text)]);
  return query => retrieveKnowledge(library, index, query, undefined, 'test');
}

test('a topic with a single term gets a pair check without trusting weak scores', async () => {
  const texts = ['Возврат средств на банковскую карту.', 'Календарь занятий.'];
  const find = localIndex(texts, [0.81, 0.79], [4, -1]);
  assert.equal((await find('Refund?'))[0]?.text, texts[0]);
  assert.deepEqual(await localIndex(texts, [0.81, 0.79], [-2, -2])('Refund?'), []);
});

test('a clear pair lead can recover a paraphrase with no shared words in the top three', async () => {
  const texts = ['Время работы магазина.', 'Курьер приедет после обеда.', 'Обмен товара.'];
  const query = 'Когда доставят посылку?';
  const scores = [0.83, 0.82, 0.81];
  assert.equal((await localIndex(texts, scores, [-3, 0.8, -2])(query))[0]?.text, texts[1]);
  assert.deepEqual(await localIndex(texts, scores, [0.7, 0.8, -2])(query), []);
});

test('a shared duration unit cannot break an embedding tie between different subjects', async () => {
  const texts = ['Срок аренды от 7 дней.', 'Проверка займёт до 14 дней.', 'Новые заказы.'];
  const find = localIndex(texts, [0.83, 0.828, 0.73], [-0.3, -3, -4]);
  assert.deepEqual(await find('Сколько дней длится гарантия?'), []);
});

test('filtering out non-answers does not erase the measured lead of the sole eligible passage', async () => {
  const texts = ['Приём с 10:00 до 19:00.', 'Справочная служба.', 'Обеденный перерыв.'];
  const find = localIndex(texts, [0.81, 0.78, 0.74], [-0.5, -4, -5]);
  assert.equal((await find('До скольки работает регистратура?'))[0]?.text, texts[0]);
});

test('a price without a matching subject needs confirmation from the pair model', async () => {
  const query = 'Сколько стоит доставка?';
  const texts = ['Доставка на дом по выходным.', 'Ремонт стоит 45 USD.', 'Монтаж стоит 90 USD.'];
  assert.deepEqual(await localIndex(texts, [0.83, 0.81, 0.8], [-3, 0.5, -4])(query), []);
  texts[1] = 'Courier service costs 45 USD.';
  const find = localIndex(texts, [0.83, 0.81, 0.8], [-3, 4, -4]);
  assert.equal((await find(query))[0]?.text, texts[1]);
});

test('dissimilar documents cannot make a weak personal memory appear more relevant', async () => {
  const library = new KnowledgeBase('unused');
  library.indexDocument('note', 'Note', 'У собаки рыжий хвост.', 'test', { memory: true });
  library.indexDocument('doc', 'Manual', 'Инструкция по установке.', 'test');
  const index = new SemanticIndex({ documents: library.documents, directory: 'unused', onChange() {} });
  const vector = score => Float32Array.of(score, Math.sqrt(1 - score ** 2), ...new Float32Array(DIMENSIONS - 2));
  index.embed = async () => vector(1);
  index.vectors.set('note', vector(0.875));
  index.vectors.set('doc', vector(0.73));
  assert.deepEqual(await index.search('Цвет автомобиля?', undefined, false), []);
  assert.equal((await index.search('хвост', undefined, false))[0].documentId, 'note');
});

test('an invalid embedding does not block later documents, and retry only indexes missing inputs', async () => {
  const library = new KnowledgeBase('unused');
  for (const id of ['first', 'second', 'last']) library.indexDocument(id, id, id, 'test');
  const index = new SemanticIndex({ documents: library.documents, directory: 'unused', onChange() {} });
  const seen = [];
  index.embed = async ([input]) => {
    const id = input.split('\n')[0];
    seen.push(id);
    if (id === 'first') throw Object.assign(new Error('Invalid text'), { inputFailed: true });
    const vector = new Float32Array(DIMENSIONS);
    vector[0] = id === 'second' ? NaN : 1;
    return vector;
  };
  index.refresh();
  await index.indexing;
  assert.equal(index.status, 'partial');
  assert.deepEqual([...index.vectors.keys()], ['last']);
  index.embed = async ([input]) => {
    seen.push(input.split('\n')[0]);
    return index.vectors.get('last');
  };
  index.refresh();
  await index.indexing;
  assert.equal(index.status, 'ready');
  assert.deepEqual(seen, ['first', 'second', 'last', 'first', 'second']);
});
