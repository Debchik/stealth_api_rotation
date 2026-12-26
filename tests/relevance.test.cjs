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

test('semantic evidence is measured within the current profile, excluding disabled files and notes', async () => {
  const library = corpus();
  library.indexDocument('d', 'unrelated.md', 'Other project', 'other');
  library.indexDocument('e', 'Paused', 'Archived decision', 'work', { memory: true, enabled: false });
  library.indexDocument('hidden', 'old.md', 'Archived policy', 'work', { enabled: false });
  const query = 'Как я получу деньги обратно?';
  const cluster = indexFor(library, { a: 0.85, b: 0.84, c: 0.83, d: 0.1, e: 0.1, hidden: 0.1 });
  assert.deepEqual(await retrieveKnowledge(library, cluster, query, undefined, 'work'), []);
  library.indexDocument('f', 'refunds.md', 'Возврат средств на карту.', 'work');
  const standout = indexFor(library, { a: 0.78, b: 0.79, c: 0.77, d: 0.93, e: 0.96, f: 0.87, hidden: 0.99 });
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
  library.documents.delete('4');
  assert.deepEqual(await retrieveKnowledge(library, index, query, undefined, 'work'), []);
});

test('a single stray word in a short file or note does not outweigh the wrong subject', async () => {
  for (const memory of [true, false]) {
    const library = corpus();
    const name = memory ? 'Дом' : 'Дом.txt';
    library.indexDocument('d', name, 'Собаку зовут Плюш.', 'work', { memory });
    const index = indexFor(library, { a: 0.73, b: 0.75, c: 0.74, d: 0.84 });
    assert.deepEqual(await retrieveKnowledge(library, index, 'Как зовут кота?', undefined, 'work'), []);
    for (const search of [index, null]) {
      const matches = await retrieveKnowledge(library, search, 'Как зовут собаку?', undefined, 'work');
      assert.deepEqual(matches.map(row => row.name), [name]);
    }
  }
});

test('a detailed paraphrase with a clear semantic lead qualifies equally as a file or a note', async () => {
  const query = 'Когда мне вернут деньги?';
  const text = 'После отмены заказа банк перечисляет средства на исходную карту в течение четырнадцати рабочих дней.';
  for (const memory of [false, true]) {
    const library = corpus();
    library.indexDocument('d', memory ? 'Правила' : 'Правила.md', text, 'work', { memory });
    const index = indexFor(library, { a: 0.73, b: 0.75, c: 0.74, d: 0.84 });
    assert.deepEqual(library.rank(query), []);
    const matches = await retrieveKnowledge(library, index, query, undefined, 'work');
    assert.deepEqual(matches.map(row => row.text), [text]);
    assert.equal(!!matches[0].memory, memory);
  }
});

test('word and semantic matches share one ranking and duplicate limit across source types', async () => {
  for (const memory of [true, false]) {
    const library = new KnowledgeBase('/tmp');
    const text = 'Velvet subscriptions cost 42 credits.';
    library.indexDocument('a', 'Rates', 'Velvet subscriptions cost 22 credits.', 'work', { memory: !memory });
    library.indexDocument('b', 'Pricing', text, 'work', { memory });
    library.indexDocument('c', 'Copy', text, 'work', { memory: !memory });
    const index = indexFor(library, { a: 0.72, b: 0.93, c: 0.74 });
    const results = await retrieveKnowledge(library, index, 'Velvet subscriptions', undefined, 'work');
    assert.deepEqual(results.map(row => row.name), ['Pricing', 'Rates']);
  }
});

test('a paraphrase below the document cutoff needs two independent concepts in one passage', async t => {
  const library = new KnowledgeBase('/tmp');
  const relevant = 'При отмене заказа возврат средств на карту занимает две недели.';
  library.indexDocument('a', 'policy.txt', relevant + ' ' + 'Доставка работает ежедневно. '.repeat(17), 'work');
  library.indexDocument('b', 'shipping.txt', 'Почтовые отправления с описью.', 'work');
  library.indexDocument('c', 'hours.txt', 'Часы работы магазина.', 'work');
  library.indexDocument('d', 'support.txt', 'Телефон горячей линии.', 'work');
  const query = 'When is my money back after cancellation?';
  assert.deepEqual(library.rank(query), []);
  const index = indexFor(library, { a: 0.776, b: 0.745, c: 0.73, d: 0.72 });
  let includeCancellation = true;
  index.embed = async (texts, isQuery) => {
    const data = new Float32Array(texts.length * DIMENSIONS);
    texts.forEach((text, i) => {
      const row = data.subarray(i * DIMENSIONS, (i + 1) * DIMENSIONS);
      if (text === query) row[0] = 1;
      else if (isQuery) {
        const agrees = text.includes('money') || (includeCancellation && text.includes('cancellation'));
        row[agrees ? 0 : 2] = 1;
      } else {
        row[0] = text.includes(relevant) ? 0.99 : 0.7;
        row[1] = Math.sqrt(1 - row[0] ** 2);
      }
    });
    return data;
  };
  const refine = t.mock.fn(async () => '["Доставка"]');
  const results = await retrieveKnowledge(library, index, query, refine, 'work');
  assert.equal(refine.mock.callCount(), 0);
  assert.equal(results.length, 1);
  assert.equal(results[0].name, 'policy.txt');
  assert.match(results[0].text, /возврат средств/);
  assert.ok(results[0].text.length < library.documents.get('a').chunks[0].text.length);
  includeCancellation = false;
  assert.deepEqual(await retrieveKnowledge(library, index, query, undefined, 'work'), []);
});

test('a follow-up about the assistant’s own context does not inject new reference material', async () => {
  const library = corpus();
  library.indexDocument('d', 'glossary.md', 'Контекст проекта включает роли и цели.', 'work');
  const index = indexFor(library, { a: 0.79, b: 0.8, c: 0.81, d: 0.86 });
  assert.deepEqual(await retrieveKnowledge(library, index, 'Какой у тебя контекст?', undefined, 'work'), []);
  assert.equal((await retrieveKnowledge(library, index, 'Контекст проекта', undefined, 'work'))[0].name, 'glossary.md');
});

test('the wider paraphrase search excludes disabled files, personal notes, other profiles and stale excerpts', async () => {
  const library = corpus();
  library.indexDocument('note', 'Home', 'Private text.', 'work', { memory: true });
  library.indexDocument('other', 'Other', 'Other profile.', 'elsewhere');
  library.indexDocument('off', 'Paused', 'Disabled file.', 'work', { enabled: false });
  const index = indexFor(library, { a: 0.776, b: 0.73, c: 0.72, note: 0.76, other: 0.79, off: 0.78 });
  const embedded = [];
  const original = index.embed;
  index.embed = async (texts, query) => {
    if (!query) embedded.push(...texts);
    if (texts.length === 1) return original();
    return new Float32Array(texts.length * DIMENSIONS);
  };
  await retrieveKnowledge(library, index, 'What are the delivery rates?', undefined, 'work');
  assert.ok(embedded.length > 0);
  assert.doesNotMatch(embedded.join(' '), /Private text|Other profile|Disabled file/);
  const stale = library.documents.get('a').chunks[0];
  const delayed = { search: async () => {
    library.documents.get('b').enabled = false;
    library.documents.delete('a');
    return [
      { sourceChunk: stale, text: 'Outdated' },
      { sourceChunk: library.documents.get('b').chunks[0], text: 'Disabled while searching' },
    ];
  } };
  assert.deepEqual(await retrieveKnowledge(library, delayed, 'What are the delivery rates?', undefined, 'work'), []);
});

test('inflected short nouns can support a semantic match but a different topic cannot', async () => {
  const library = corpus();
  const index = indexFor(library, { a: 0.77, b: 0.75, c: 0.812 });
  const results = await retrieveKnowledge(library, index, 'Какие есть ограничения по шуму?', undefined, 'work');
  assert.deepEqual(results.map(item => item.name), ['interviews.md']);
  assert.deepEqual(await retrieveKnowledge(library, index, 'Какие есть ограничения по весу?', undefined, 'work'), []);
});

test('a partial phrase about a different subject is insufficient on its own', async () => {
  const library = corpus();
  library.indexDocument('d', 'notes.txt', 'Правила тишины для гостей отеля. База знаний проекта.', 'work');
  for (const q of ['Правила тишины в библиотеке университета', 'Где хранится база знаний Artёmio?']) {
    assert.deepEqual(await retrieveKnowledge(library, null, q, undefined, 'work'), []);
  }
});

test('weak passage scores need distinct supporting words in a top-ranked statement', async () => {
  const library = new KnowledgeBase('/tmp');
  const answer = 'Курьер доставит посылку в пятницу.';
  library.indexDocument('a', 'schedule.md', answer, 'work');
  library.indexDocument('b', 'other.md', 'Условия оплаты за заказ.', 'work');
  library.indexDocument('c', 'unrelated.md', 'Бухгалтерия закрывается в шесть.', 'work');
  const index = indexFor(library, { a: 0.77, b: 0.73, c: 0.72 });
  const query = 'Когда привезут отправление?';
  let duplicate = false;
  index.embed = async (texts, isQuery) => {
    const data = new Float32Array(texts.length * DIMENSIONS);
    texts.forEach((text, i) => {
      const row = data.subarray(i * DIMENSIONS, (i + 1) * DIMENSIONS);
      if (text === query) row[0] = 1;
      else if (isQuery) {
        if (/привезут|доставит/u.test(text)) row[2] = 1;
        if (/отправление/u.test(text)) row[duplicate ? 2 : 3] = 1;
        if (/посылку/u.test(text)) row[3] = 1;
      } else {
        row[0] = text === answer ? 0.79 : 0.72;
        row[1] = 0.59;
        row[4] = Math.sqrt(1 - row[0] ** 2 - row[1] ** 2);
      }
    });
    return data;
  };
  assert.deepEqual(library.rank(query), []);
  const hits = await retrieveKnowledge(library, index, query, undefined, 'work');
  assert.deepEqual(hits.map(item => item.text), [answer]);
  duplicate = true;
  assert.deepEqual(await retrieveKnowledge(library, index, query, undefined, 'work'), []);
});

test('a questionnaire alone is not evidence but an answered question can be a source', async () => {
  const library = new KnowledgeBase('/tmp');
  const question = 'Что постояльцы хотят выяснить до заезда?';
  library.indexDocument('a', 'questions.md', question, 'work');
  const index = indexFor(library, { a: 0.97 });
  for (const search of [index, null]) {
    assert.deepEqual(await retrieveKnowledge(library, search, question, undefined, 'work'), []);
  }
  library.indexDocument('b', 'answers.md', question + ' Ответы гостей упоминают парковку и время выдачи ключей.', 'work');
  const sources = await retrieveKnowledge(library, index, question, undefined, 'work');
  assert.deepEqual(sources.map(source => source.name), ['answers.md']);
});

test('a prominent passage mentioning one common subject still needs support for the rest of the question', async () => {
  const library = new KnowledgeBase('/tmp');
  const scores = {};
  for (let i = 0; i < 16; ++i) {
    library.indexDocument(String(i), i + '.md', i < 5 ? 'Ограничения по времени' : 'Другие сведения', 'work');
    scores[i] = i === 0 ? 0.83 : i < 8 ? 0.8 : 0.74;
  }
  const index = indexFor(library, scores);
  assert.deepEqual(await retrieveKnowledge(library, index, 'Какие ограничения по весу багажа?', undefined, 'work'), []);
  assert.ok((await retrieveKnowledge(library, index, 'Ограничения по времени', undefined, 'work')).length);
});

test('exact values need the requested kind of evidence, even when keywords match', async () => {
  for (const [question, related, answer] of [
    ['Сколько человек в группе?', 'Группа номер 2 занимается по вторникам.', 'В группе 12 человек.'],
    ['Сколько ждали решения комиссии?', 'Решения комиссии ждали в кабинете 12.', 'Решения комиссии ждали 3 недели.'],
    ['Сколько стоил вход в музей?', 'Вход в музей со двора, дверь 3.', 'Вход в музей был бесплатным.'],
    ['Сколько стоил стол для переезда?', 'Стол для переезда выбрали за 3 дня.', 'Стол для переезда стоил 4500 рублей.'],
    ['Как звали местного блогера?', 'Фотографии местного блогера понравились паре.', 'Местного блогера звали Олег.'],
    ['Как называлось кафе у офиса?', 'У офиса было кафе рядом с парковкой.', 'У офиса было кафе «Волна».'],
    ['Сколько минут заняла сверка адреса?', 'Сверка адреса заняла часть дня.', 'Сверка адреса заняла 15 минут.'],
  ]) {
    const library = new KnowledgeBase('/tmp');
    library.indexDocument('a', 'story.md', related, 'work');
    library.indexDocument('b', 'answer.md', answer, 'work');
    const index = indexFor(library, { a: 0.94, b: 0.93 });
    for (const engine of [index, null]) {
      const hits = await retrieveKnowledge(library, engine, question, undefined, 'work');
      assert.deepEqual(hits.map(item => item.text), [answer], question);
    }
  }
});

test('reranking can recover a paraphrase and rejects weaker keyword matches instead of appending them', async () => {
  const library = new KnowledgeBase('/tmp');
  library.indexDocument('a', 'research.md', 'Удержание покупателей измерялось в рублях.', 'work');
  library.indexDocument('b', 'calls.md', 'Повторные звонки клиентов сократились на 15 процентов.', 'work');
  library.indexDocument('c', 'noise.md', 'Покупатели получили меньше уведомлений.', 'work');
  library.indexDocument('d', 'personal', 'Покупатели звонили на мой телефон.', 'work', { memory: true });
  library.indexDocument('e', 'other.md', 'Private text.', 'other');
  library.indexDocument('off', 'old.md', 'Disabled file.', 'work', { enabled: false });
  const index = indexFor(library, { a: 0.83, b: 0.82, c: 0.81, d: 0.8, e: 0.95, off: 0.98 });
  index.scorePairs = async (query, texts) => {
    assert.doesNotMatch(texts.join(' '), /мой телефон|Private text|Disabled file/u);
    return texts.map(text => text.includes('15 процентов') ? 4 : -6);
  };
  const lookup = query => retrieveKnowledge(library, index, query, undefined, 'work');
  for (const query of ['Стали ли клиенты реже перезванивать?', 'Почему покупатели получили меньше повторных звонков?']) {
    assert.deepEqual((await lookup(query)).map(row => row.name), ['calls.md']);
  }
  index.scorePairs = async (query, texts) => texts.map(() => -7);
  assert.deepEqual(await lookup('Стали ли клиенты реже перезванивать?'), []);
  index.scorePairs = async () => null;
  assert.equal((await lookup('Удержание покупателей'))[0].name, 'research.md');
});

test('disabling a file while reranking prevents the excerpt from reaching the answer', async () => {
  const library = new KnowledgeBase('/tmp');
  library.indexDocument('a', 'prices.txt', 'Velvet subscriptions cost 42 credits.', 'work');
  const index = indexFor(library, { a: 0.93 });
  let calls = 0;
  index.scorePairs = async (query, texts) => {
    calls++;
    library.documents.get('a').enabled = false;
    return texts.map(() => 4);
  };
  assert.deepEqual(await retrieveKnowledge(library, index, 'Velvet subscriptions', undefined, 'work'), []);
  assert.ok(calls > 0);
});

test('a topic, one side of a comparison or an excluded example cannot answer the question alone', async () => {
  for (const [question, related, answer, modelScore] of [
    ['Чем отличаются REST и SOAP?', 'Описание REST и примеры запросов.', 'REST использует ресурсы. SOAP обменивается XML-сообщениями.', 3],
    ['Как в Atlas отбирают идеи для развития?', 'Atlas используется в проекте.', 'В Atlas идеи для развития ранжируют по охвату.', 0.1],
    ['Как искать клиентов для CRM помимо выставок?', 'Подготовка к выставкам в CRM.', 'Клиентов для CRM ищут через рекомендации и на конференциях.', 2.5],
  ]) {
    const library = new KnowledgeBase('/tmp');
    library.indexDocument('a', 'mention.md', related, 'work');
    library.indexDocument('b', 'answer.md', answer, 'work');
    const index = indexFor(library, { a: 0.95, b: 0.94 });
    index.scorePairs = async (q, texts) => texts.map(text => text === answer ? 6 : modelScore);
    const lookup = () => retrieveKnowledge(library, index, question, undefined, 'work');
    assert.deepEqual((await lookup()).map(item => item.text), [answer], question);
    library.documents.get('b').enabled = false;
    assert.deepEqual(await lookup(), [], question);
  }
});

test('reranking returns a shorter excerpt only when it scores at least as well as the full passage', async () => {
  const library = new KnowledgeBase('/tmp');
  const answer = 'Velvet subscriptions cost 42 credits.';
  const text = 'Background: ' + 'unrelated material, '.repeat(26) + 'and other topics. ' + answer;
  library.indexDocument('a', 'prices.txt', text, 'work');
  const index = indexFor(library, { a: 0.94 });
  for (const [local, expected] of [[5, answer], [3, text], [NaN, text]]) {
    index.scorePairs = async (query, texts) => texts.map(part => part === text ? 4 : part === answer ? local : -5);
    const hits = await retrieveKnowledge(library, index, 'Velvet subscriptions', undefined, 'work');
    assert.deepEqual(hits, [{ name: 'prices.txt', number: 1, text: expected }]);
  }
});

test('failure to find additional candidates leaves direct semantic results available', async () => {
  const library = corpus();
  const index = indexFor(library, { a: 0.74, b: 0.94, c: 0.73 });
  index.worker = {};
  index.paraphrases.neighbors = async () => { throw new Error('No extra candidates'); };
  const shortlist = { direct: [], centered: [] };
  const hits = await index.search('Как бронируют жильё?', library.searchableIds('work'), true, shortlist);
  assert.deepEqual(hits.map(hit => hit.documentId), ['b']);
  assert.deepEqual(shortlist.centered, []);
  assert.notEqual(index.status, 'unavailable');
});

test('shortening a comparison retains both subjects even if the scorer prefers a single one', async () => {
  const library = new KnowledgeBase('/tmp');
  const first = 'REST uses resources. ' + 'Resource addresses and representations. '.repeat(15);
  const text = first + 'SOAP exchanges XML messages.';
  library.indexDocument('a', 'protocols.txt', text, 'work');
  const index = indexFor(library, { a: 0.94 });
  index.scorePairs = async (q, texts) => texts.map(part => part === text ? 4 : part.includes('REST') ? 6 : 1);
  const hits = await retrieveKnowledge(library, index, 'Compare REST and SOAP', undefined, 'work');
  assert.deepEqual(hits.map(hit => hit.text), [text]);
});

test('cold model initialization gets extra time without extending warm search deadlines', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const index = indexFor(corpus(), { a: 0.97 });
  const vector = await index.embed();
  index.embed = () => new Promise(resolve => setTimeout(() => resolve(vector), 3500));
  const search = () => index.search('Оценка жилья', new Set(['a']), false);
  const cold = search();
  t.mock.timers.tick(3500);
  assert.equal((await cold).length, 1);
  index.worker = {};
  const warm = search();
  t.mock.timers.tick(3500);
  assert.deepEqual(await warm, []);
});

test('weak excerpt scores preserve a full passage supported by both local rankings', async () => {
  const library = new KnowledgeBase('/tmp');
  const cause = 'Снова выбрали зал около вокзала из-за удачной прошлой встречи.';
  const mention = 'Гости увидели зал около вокзала.';
  const filler = 'Подробности события. '.repeat(28);
  library.indexDocument('a', 'decision.md', cause + ' ' + filler, 'work');
  library.indexDocument('b', 'mention.md', mention + ' ' + filler, 'work');
  const [a, b] = Array.from(library.documents.values(), doc => doc.chunks[0]);
  const index = indexFor(library, {});
  index.search = async (q, ids, allow, shortlist) => {
    shortlist.direct = [b, a];
    shortlist.centered = [a];
    return [a, b];
  };
  index.scorePairs = async (q, texts) => texts.map(text => {
    if (text.startsWith(cause)) return text.length > 550 ? -2.7 : -3.2;
    if (text.startsWith(mention)) return text.length > 550 ? -3.0 : -2.6;
    return -6;
  });
  const question = 'Почему гости повторно выбрали зал около вокзала?';
  library.rank = () => [a, b];
  const result = await retrieveKnowledge(library, index, question, undefined, 'work');
  assert.deepEqual(result.map(hit => hit.name), ['decision.md']);
});

test('a sole quantity match outside the first three neighbours still needs a subject in its sentence', async () => {
  for (const [text, expected] of [
    ['Зал сняли восемь человек.', ['event.md']],
    ['Офис сняли восемь человек. Зал на ремонте.', []],
  ]) {
    const library = corpus();
    library.indexDocument('d', 'event.md', text, 'work');
    const index = indexFor(library, {});
    index.search = async (q, ids, allow, shortlist) => {
      shortlist.centered = Array.from(library.documents.values(), doc => doc.chunks[0]);
      shortlist.direct = shortlist.centered.slice(0, 3);
      return [];
    };
    index.scorePairs = async (q, texts) => texts.map(() => -7);
    const hits = await retrieveKnowledge(library, index, 'Сколько человек арендовали зал для торжества?', undefined, 'work');
    assert.deepEqual(hits.map(item => item.name), expected);
  }
});

test('a slower first scoring pass can borrow time from excerpt verification without extending the total budget', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const library = new KnowledgeBase('/tmp');
  // Long passages need a second scoring pass. Short ones reuse their score.
  library.indexDocument('a', 'schedule.md', 'Утренняя электричка отправляется в восемь. ' + 'Станция на ремонте. '.repeat(28), 'work');
  const index = indexFor(library, {});
  const chunk = library.documents.get('a').chunks[0];
  index.worker = {};
  index.search = async (q, ids, allow, shortlist) => {
    shortlist.direct = [chunk];
    return [];
  };
  const deadlines = [];
  index.request = async ({ texts, until }) => {
    deadlines.push(until);
    if (deadlines.length === 1) t.mock.timers.tick(2300);
    return Date.now() >= until ? null : texts.map(() => 4);
  };
  const hits = await retrieveKnowledge(library, index, 'Когда выезжает поезд?', undefined, 'work');
  assert.deepEqual(hits.map(item => item.name), ['schedule.md']);
  assert.equal(deadlines.length, 2);
  assert.ok(deadlines[1] > Date.now() && deadlines[1] <= 14000);
});
