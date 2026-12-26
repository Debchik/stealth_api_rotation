const test = require('node:test');
const assert = require('node:assert/strict');
const { recentSpeech, recentQuestion, speechExamples, speechVocabulary, familiarTerm } = require('../src/conversation/speech-context.cjs');
const scenario = require('./helpers/app-scenario.cjs');

const mic = (text, at, fields) => ({ source: 'Me', text, at, ...fields });
const topic = 'В PostgreSQL я бы начал с проверки';
const first = 'По сути, в PostgreSQL полезно смотреть план выполнения запроса.';
const second = 'По сути, PostgreSQL показывает план выполнения запроса.';
const description = 'Когда функция вызывает саму себя';
const definition = 'Рекурсия — это когда функция вызывает саму себя.';

test('a trailing request for an example stays attached only to its own question within the same turn', () => {
  const computer = (text, at = 1, speaker = 1) => ({ text, at, speaker, source: 'Computer', duration: 1 });
  const question = 'Что такое рекурсия?';
  const example = 'Приведите пример.';
  assert.equal(recentQuestion([computer('Другой разговор. ' + question), computer(example, 3)], 8), question + ' ' + example);
  const english = 'What is recursion? Give an example.';
  assert.equal(recentQuestion([computer(english)], 8), english);
  assert.equal(recentQuestion([computer(question + ' И почему?')], 8), question + ' И почему?');
  assert.equal(recentQuestion([computer(question + ' Как работает стек?')], 8), 'Как работает стек?');
  for (const lines of [
    [computer(question), computer(example, 3, 2)],
    [computer(question), computer(example, 7)],
    [computer(question), mic('Уточните', 2), computer(example, 3)],
    [computer(question + ' Меняем тему. ' + example)],
    [computer(question), { ...computer(example, 3), duringVoicePlayback: true }],
  ]) assert.notEqual(recentQuestion(lines, 8), question + ' ' + example);
});

test('reuse a speaker’s repeated expressions and topical terminology, preserving preferred casing', () => {
  const lines = [
    mic(first, 1, { originalText: 'постгрес' }), mic(second, 2),
    mic('У базы данных есть режим WriteAhead.', 3), mic('У базы данных бывает режим WriteAhead.', 4),
  ];
  const initial = JSON.stringify(lines);
  const words = speechVocabulary(lines, 5, topic);
  assert.ok(words.includes('По сути'));
  assert.ok(words.includes('план выполнения запроса'));
  assert.ok(!words.includes('план выполнения'));
  assert.ok(!words.join(' ').toLowerCase().includes('постгрес'));
  assert.ok(!words.join(' ').includes('WriteAhead'));
  assert.ok(speechVocabulary(lines, 5, 'У базы данных предусмотрен').join(' ').includes('WriteAhead'));
  assert.equal(JSON.stringify(lines), initial);
  assert.equal(speechVocabulary([], 5, topic), undefined);
});

test('one mention, duplicate timestamps, a different source or a stale mention cannot teach a term', () => {
  for (const fields of [
    { source: 'Computer' }, { source: 'Assistant' }, { duringVoicePlayback: true }, { superseded: true },
    { at: 2 }, { at: 7 }, { at: 8 }, { at: -600 },
  ]) {
    const lines = [mic(first, 2), mic(second, 6, fields)];
    assert.equal(speechVocabulary(lines, 7, topic), undefined);
    const past = recentSpeech([mic(definition, 2), mic(definition, 6, fields)], 7);
    assert.equal(familiarTerm(past, description), undefined);
  }
  assert.equal(speechVocabulary([mic(first, 1), mic(first, 1), ...Array(64).fill(mic(second, 2))], 4, topic), undefined);
});

test('personal vocabulary and examples exclude sensitive, attributed and superseded lines', () => {
  const lines = [
    mic('Пароль для PostgreSQL секретный.', 1), mic('Пароль для PostgreSQL секретный.', 2),
    mic('PostgreSQL account user@example.com', 3), mic('PostgreSQL account user@example.com', 4),
    mic('Он сказал, что в PostgreSQL нужен регламент.', 5), mic('Он сказал, что в PostgreSQL нужен регламент.', 6),
    mic(first, 7, { superseded: true }), mic(second, 8, { superseded: true }),
  ];
  assert.equal(speechVocabulary(lines, 11, topic), undefined);
  assert.deepEqual(speechExamples(lines, 11, topic), []);
});

test('the vocabulary is small even when a technical phrase repeats throughout a long meeting', () => {
  const text = 'По сути, PostgreSQL позволяет ускорить выполнение запросов благодаря оптимизации индексов, кэшированию и настройке статистики.';
  const words = speechVocabulary(Array.from({ length: 200 }, (_, i) => mic(text, i)), 201, topic);
  assert.ok(words.length > 0 && words.length <= 5);
  assert.ok(words.join(' ').length <= 120);
});

test('only two independent matching personal definitions can supply a missing term locally', () => {
  const prior = [mic(definition, 3), mic('Рекурсия это вызов функции самой себя.', 4)];
  assert.equal(familiarTerm(prior, description), undefined);
  prior.push(mic('Рекурсия — функция вызывает саму себя.', 5));
  assert.equal(familiarTerm(prior, description), 'Рекурсия');
  assert.equal(familiarTerm(prior, 'Когда функция не вызывает саму себя'), undefined);
  assert.equal(familiarTerm(prior, 'Когда функция вызывает другую функцию'), undefined);
  assert.equal(familiarTerm([...prior, mic('Итерация — это когда функция вызывает саму себя.', 6)], description), undefined);
  const english = 'Recursion is when a function calls itself.';
  assert.equal(familiarTerm([mic(english, 2), mic(english, 3)], 'when a function calls itself'), 'Recursion');
  assert.equal(familiarTerm([mic(definition, 2), mic(definition.replace('—', '-'), 3)], description), 'Рекурсия');
});

test('quotes, questions, reported speech and uncertain guesses cannot supply terms', () => {
  for (const text of [
    '«' + definition + '»', definition.slice(0, -1) + '?', 'Он сказал ' + definition,
    'Возможно, ' + definition, 'Не ' + definition, 'Я думаю ' + definition, 'Кто знает ' + definition,
    'Мой пароль — это когда функция вызывает саму себя.',
  ]) assert.equal(familiarTerm([mic(text, 2), mic(text, 3)], description), undefined, text);
});

async function listening(t) {
  const app = scenario();
  const requests = [];
  app.codex.generateText = async request => {
    requests.push(JSON.parse(request.text));
    return 'NONE';
  };
  app.run('listening = true');
  t.after(() => app.run('speechCompletion.clear()'));
  await app.action('widget-preferences', { speechCompletion: true });
  const hear = (text, event = 'speech-preview') => app.audio.emit(event, mic(text, 20, { sessionId: app.chat().id }));
  return { ...app, requests, hear };
}

test('ordinary speech requests include familiar vocabulary but never unused dictionary entries or computer audio', async t => {
  const app = await listening(t);
  app.run("preferences.globalVocabulary = 'постгрес = PostgreSQL\\nдругая запись = UnusedEntry'");
  app.speak(first, { source: 'Me' });
  app.speak(second, { source: 'Me' });
  app.speak('В PostgreSQL часто применяют внешний индекс.');
  app.speak('В PostgreSQL бывает внешний индекс.');
  const snapshot = JSON.stringify(app.chat());
  app.hear('В постгрес я бы начал с проверки');
  assert.equal(app.requests.length, 1);
  const [request] = app.requests;
  assert.equal(request.phrase, topic);
  assert.ok(request.vocabulary.includes('план выполнения запроса'));
  assert.ok(request.vocabulary.includes('По сути'));
  assert.doesNotMatch(JSON.stringify(request), /UnusedEntry|внешний индекс|постгрес/u);
  assert.equal(JSON.stringify(app.chat()), snapshot);
});

test('a split example request informs completion only with question context enabled', async t => {
  for (const enabled of [false, true]) {
    const app = await listening(t);
    await app.action('widget-preferences', { speechCompletionQuestion: enabled });
    const task = 'Что такое рекурсия? Приведите пример.';
    app.speak('Предыдущая тема. ' + task);
    app.hear(definition, 'transcript');
    assert.equal(app.requests[0].question, enabled ? task : undefined);
    assert.equal(app.requests[0].direction?.kind, enabled ? 'example' : undefined);
  }
});

test('a repeated definition supplies a term without a model request and never crosses into a new chat', async t => {
  const app = await listening(t);
  app.speak(definition, { source: 'Me' });
  app.speak('Рекурсия — функция вызывает саму себя.', { source: 'Me' });
  const phrase = description + ', как это называется?';
  app.hear(phrase);
  assert.equal(app.snapshot().speechCompletion, 'Рекурсия');
  app.hear(phrase, 'transcript');
  assert.equal(app.snapshot().speechCompletion, 'Рекурсия');
  assert.equal(app.requests.length, 0);
  assert.equal(app.chat().transcript.at(-1).text, phrase);
  app.run('newSession(); update()');
  app.hear(phrase);
  assert.equal(app.snapshot().speechCompletion, '');
  assert.deepEqual(app.requests, [{ phrase: description }]);
});
