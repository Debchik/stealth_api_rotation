const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const { Marked } = require('marked');
const { setImmediate: settle } = require('node:timers/promises');
const { signature, classify } = require('../src/conversation/question-intent.cjs');
const { detectQuestion, planAutomaticReply } = require('../src/conversation/automatic-replies.cjs');
const scenario = require('./helpers/app-scenario.cjs');

const questions = { questionFilter: 'questions' };

test('Russian and English paraphrases preserve intent, arguments and numeric qualifiers', () => {
  const paraphrases = [
    ['Как работает Redis?', 'Объясните, как устроен Redis.', 'How does Redis work?', 'Can you explain how Redis works?'],
    ['Какие ограничения Redis?', 'What are the limits of Redis?', 'Describe the constraints of Redis.'],
    ['Сравните Redis и Kafka.', 'Чем отличается Kafka от Redis?', 'Compare Redis and Kafka.'],
    ['Какие преимущества Kafka?', 'Какие плюсы Kafka?', 'What are the benefits of Kafka?'],
    ['Какие риски Kafka?', 'What are the risks of Kafka?'],
    ['Сколько стоит Redis?', 'Какая цена Redis?', 'How much does Redis cost?', 'What is the price of Redis?'],
  ];
  for (const [first, ...others] of paraphrases) {
    for (const other of others) assert.equal(signature(other), signature(first), other);
  }
  for (const [a, b] of [
    ['How does Kafka work?', 'How does Redis work?'],
    ['What are the benefits of Kafka?', 'What are the risks of Kafka?'],
    ['Какие ограничения Redis 6?', 'Какие ограничения Redis 7?'],
    ['Какие ограничения Redis 7.2?', 'Какие ограничения Redis 2.7?'],
    ['Какие преимущества C++?', 'Какие преимущества C#?'],
    ['Знакомы ли вы с C++?', 'Знакомы ли вы с C#?'],
    ['Have you used C++?', 'Have you used C#?'],
    ['Compare C and C++.', 'Compare C# and C++.'],
    ['Compare Redis and Kafka.', 'Compare Redis and NATS.'],
    ['Как перенести данные из Redis в PostgreSQL?', 'Как перенести данные в Redis из PostgreSQL?'],
    ['Какие преимущества Kafka и недостатки Redis?', 'Какие недостатки Kafka и преимущества Redis?'],
  ]) assert.notEqual(signature(a), signature(b), b);
});

test('sensitivity gates uncertain and indirect questions without enabling ordinary statements', () => {
  const strict = { questionSensitivity: 0 };
  const sensitive = { questionSensitivity: 100 };
  for (const text of ['Хотелось бы понять, как устроен кэш.', 'I would like to know the timeline.']) {
    const inferred = detectQuestion(text);
    assert.equal(inferred.question, text);
    assert.ok(inferred.confidence > 50 && inferred.confidence < 90);
    assert.equal(detectQuestion(text, strict), undefined);
  }
  assert.equal(detectQuestion('Мне интересно ваше мнение.'), undefined);
  assert.ok(detectQuestion('Мне интересно ваше мнение.', sensitive));
  assert.equal(detectQuestion('We have finished the deployment.', sensitive), undefined);
  assert.equal(detectQuestion('А это уже сделано.', sensitive, 'Как устроен кэш?'), undefined);
  const direct = detectQuestion('How does Kafka work?', strict);
  assert.ok(direct.confidence >= 90 && direct.confidence <= 100);
  assert.ok(detectQuestion('Explain the retry strategy.', strict));
});

test('logistics filters microphone and screen checks while preserving substantive questions', () => {
  for (const text of [
    'Меня слышно?', 'Всем ли слышно?', 'Звук есть?', 'Видно ли презентацию?',
    'Вы видите мой экран?', 'Сейчас видно демонстрацию экрана?',
    'Can everyone hear me now?', 'Can you see my slides?', 'Is my screen visible?',
  ]) {
    assert.equal(detectQuestion(text, { questionSensitivity: 100 }), undefined, text);
    assert.equal(detectQuestion(text, { ignoreLogistics: false })?.question, text, text);
  }
  for (const text of ['Что видно на экране?', 'Почему я не слышу уведомления?', 'Can you see why replication failed?']) {
    assert.equal(detectQuestion(text)?.question, text, text);
  }
});

test('compound turns keep related clauses, omit sound checks and preserve the strongest score', () => {
  const first = 'Что такое Redis?';
  const second = 'Какие ограничения Redis?';
  const result = detectQuestion('Меня слышно? Уже начали. ' + first + '\n' + second + ' Can you see my screen?');
  assert.equal(result.question, first + ' ' + second);
  assert.equal(result.confidence, Math.max(detectQuestion(first).confidence, detectQuestion(second).confidence));
  assert.equal(detectQuestion(second + ' Спасибо.').signature, detectQuestion(second).signature);
  assert.equal(detectQuestion('Можете сравнить? Redis и Kafka.').question, 'Можете сравнить? Redis и Kafka.');
  assert.equal(detectQuestion('Поясните этот выбор. Сервис работает под нагрузкой.').question, 'Поясните этот выбор.');
});

function plan(transcript, pending, preferences) {
  const session = { transcript, modeId: 'interview', messages: [] };
  return planAutomaticReply(session, new Set(pending), { ...questions, ...preferences });
}

test('follow-up context is recent, optional, topic-sensitive and excludes playback', () => {
  const earlier = { id: 'one', at: 1, source: 'Computer', text: 'Как работает Redis?' };
  const playback = { id: 'voice', at: 5, source: 'Me', text: 'Как работает Kafka?', duringVoicePlayback: true };
  const followup = { id: 'two', at: 10, source: 'Computer', text: 'А сроки.' };
  const history = [earlier, playback, followup];
  const result = plan(history, ['two']);
  assert.equal(result.question, followup.text);
  assert.equal(result.signature, signature('Какие сроки Redis?'));
  assert.notEqual(result.signature, signature('Какие сроки Kafka?'));
  assert.equal(plan(history, ['two'], { questionContext: false }), undefined);
  assert.equal(plan([playback, followup], ['two']), undefined);
  assert.equal(plan([earlier, { ...followup, at: 22 }], ['two']), undefined);
});

test('only questions from the same speaker within a turn are composed into a single request', () => {
  const q1 = { id: 'q1', at: 1, speaker: 1, source: 'Computer', text: 'How does Redis work?' };
  const q2 = { id: 'q2', at: 8, speaker: 1, source: 'Computer', text: 'What are the limits?' };
  const result = plan([q1, q2], ['q1', 'q2']);
  assert.equal(result.question, q1.text + ' ' + q2.text);
  assert.equal(result.end, q2.id);
  for (const changed of [{ speaker: 2 }, { at: 24 }, { source: 'Me' }]) {
    const separate = plan([q1, { ...q2, ...changed }], ['q1', 'q2'], { micQuestions: true });
    assert.equal(separate.question, q2.text);
  }
  assert.equal(plan([q1, { ...q2, source: 'Me' }], ['q1', 'q2']).question, q1.text);
});

// Give one example in each intent an independent axis. This exercises the
// similarity and confidence cutoffs without loading or downloading a model.
function localIndex(vector) {
  const calls = [];
  const anchors = [/детали реализации/, /решили эту задачу/, /Вы меня слышите/, /открою презентацию/];
  return {
    worker: {}, status: 'ready', calls,
    async embed(texts, query) {
      calls.push({ texts, query });
      if (texts.length === 1) return Float32Array.from(await vector(texts[0]));
      return Float32Array.from(texts.flatMap(text => anchors.map(pattern => Number(pattern.test(text)))));
    },
  };
}

test('the local intent classifier abstains on uncertain cases and caches examples only for a ready worker', async () => {
  const samples = {
    request: [1, 0, 0, 0], question: [0, 1, 0, 0], logistics: [0, 0, 1, 0], statement: [0, 0, 0, 1],
    ambiguous: [0.87, 0.86, 0, 0], weak: [0, 0.76, 0, 0], moderate: [0.88, 0.84, 0, 0],
  };
  const index = localIndex(text => samples[text]);
  assert.equal(await classify({ ...index, worker: undefined }, 'request'), undefined);
  assert.equal(await classify({ ...index, status: 'loading' }, 'request'), undefined);
  assert.equal(index.calls.length, 0);
  for (const name of ['request', 'question', 'logistics', 'statement']) {
    const result = await classify(index, name);
    assert.equal(result.intent, name);
    assert.ok(result.confidence >= 90 && result.confidence <= 100);
  }
  assert.equal(await classify(index, 'ambiguous'), undefined);
  assert.equal(await classify(index, 'weak'), undefined);
  const moderate = await classify(index, 'moderate');
  assert.equal(moderate.intent, 'request');
  assert.ok(moderate.confidence < (await classify(index, 'request')).confidence);
  assert.equal(index.calls.filter(call => call.texts.length > 1).length, 1);
  assert.ok(index.calls.every(call => call.query));
});

async function listening(t, preferences = {}, index) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = scenario();
  const configure = settings => app.action('widget-preferences', settings);
  await app.action('mode', 'interview');
  await configure({ autoReply: true, ...preferences });
  if (index) Object.assign(app.run('semanticIndex = {}'), index);
  app.run('listening = true; sessionRunning = true');
  const speech = speaking => app.audio.emit('speech', speaking, 'Computer');
  const emit = (text, at, source = 'Computer') => app.audio.emit('transcript', {
    sessionId: app.chat().id, text, at, source, duration: 1,
  });
  const pause = async () => {
    speech(false);
    await settle();
    t.mock.timers.tick(2);
    await settle();
  };
  async function turn(text, at) {
    speech(true);
    emit(text, at);
    await pause();
  }
  const answer = () => app.snapshot().session.messages.at(-1);
  return { app, configure, emit, speech, pause, turn, answer };
}

test('deduplication spans intervening questions but preserves different subjects, numbers and later repeats', async t => {
  const { app, turn, answer } = await listening(t);
  await turn('Как работает Redis?', 1);
  assert.equal(answer().detectedQuestion, 'Как работает Redis?');
  assert.equal(answer().questionConfidence, detectQuestion('Как работает Redis?').confidence);
  app.complete({ text: 'First answer' });
  await turn('How does Kafka work?', 3);
  assert.equal(app.calls.length, 2);
  app.complete();
  await turn('Explain how Redis works.', 6);
  assert.equal(app.calls.length, 2);
  await turn('Какие ограничения Redis 6?', 8);
  assert.equal(app.calls.length, 3);
  app.complete();
  await turn('Какие ограничения Redis 7?', 10);
  assert.equal(app.calls.length, 4);
  app.complete();
  await turn('Объясните, как устроен Redis.', 11);
  assert.equal(app.calls.length, 5);
  app.complete();
});

test('automatic replies distinguish languages and release numbers but suppress paraphrased pricing questions', async t => {
  const { app, turn } = await listening(t);
  for (const [at, text, count] of [
    [1, 'Какие преимущества C++?', 1],
    [3, 'Какие преимущества C#?', 2],
    [5, 'Какие ограничения Redis 7.2?', 3],
    [7, 'Какие ограничения Redis 2.7?', 4],
    [9, 'Сколько стоит Redis?', 5],
    [11, 'What is the price of Redis?', 5],
    [13, 'How much does Kafka cost?', 6],
  ]) {
    await turn(text, at);
    assert.equal(app.calls.length, count, text);
    if (app.snapshot().busy) app.complete();
  }
});

test('settings clamp the sensitivity and control automatic replies without deleting skipped context', async t => {
  const { app, turn, configure, answer } = await listening(t);
  const preferences = () => app.snapshot().preferences;
  assert.equal(preferences().questionSensitivity, 50);
  await configure({ questionSensitivity: -1 });
  assert.equal(preferences().questionSensitivity, 0);
  await turn('Мне интересно ваше мнение.', 1);
  await configure({ questionSensitivity: 101, questionContext: false });
  await configure({ questionSensitivity: 12.5 });
  assert.equal(preferences().questionSensitivity, 100);
  assert.equal(preferences().questionContext, false);
  await turn('А сроки.', 5);
  await turn('Сейчас видно демонстрацию экрана?', 8);
  assert.equal(app.calls.length, 0);
  await configure({ ignoreLogistics: false });
  await turn('Can you hear me?', 11);
  assert.equal(app.calls.length, 1);
  assert.equal(answer().detectedQuestion, 'Can you hear me?');
  assert.match(app.calls[0].text, /Мне интересно ваше мнение/);
  assert.match(app.calls[0].text, /А сроки/);
  app.complete();
});

test('local classification recognizes implicit requests and safely falls back after a worker error', async t => {
  const indirect = 'A walkthrough of the changes would help.';
  const index = localIndex(text => {
    if (text === indirect) return [1, 0, 0, 0];
    throw new Error('Offline worker stopped');
  });
  const { app, turn, configure, answer } = await listening(t, {}, index);
  assert.equal(detectQuestion(indirect), undefined);
  await turn(indirect, 1);
  assert.equal(answer().detectedQuestion, indirect);
  assert.equal(app.calls.length, 1);
  app.complete();
  await turn('Какие риски Kafka?', 5);
  assert.equal(app.calls.length, 2);
  app.complete();
  const count = index.calls.length;
  await configure({ questionFilter: 'all' });
  await turn('We are ready to start.', 12);
  assert.equal(index.calls.length, count);
  assert.equal(app.calls.length, 3);
  assert.equal(answer().detectedQuestion, undefined);
  app.complete();
});

test('out-of-order semantic classifications cannot change a newer utterance or revive a cancelled turn', async t => {
  const old = Promise.withResolvers();
  const latest = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const index = localIndex(text => text.startsWith('Earlier') ? old.promise :
    text.startsWith('Latest') ? latest.promise : cancelled.promise);
  const { app, configure, speech, emit, pause } = await listening(t, {}, index);
  speech(true);
  emit('Earlier utterance.', 1);
  emit('Latest utterance.', 8);
  latest.resolve([0, 0, 0, 1]);
  await settle();
  old.resolve([1, 0, 0, 0]);
  await pause();
  assert.equal(app.calls.length, 0);
  speech(true);
  emit('Cancelled utterance.', 14);
  await configure({ autoReply: false });
  await configure({ autoReply: true });
  cancelled.resolve([1, 0, 0, 0]);
  await pause();
  assert.equal(app.calls.length, 0);
});

test('a microphone classification cannot turn remote statements into requests when mic questions are off', async t => {
  const index = localIndex(text => text.startsWith('Remote') ? [0, 0, 0, 1] : [1, 0, 0, 0]);
  const { app, speech, emit, pause } = await listening(t, {}, index);
  speech(true);
  emit('Remote statement.', 1);
  emit('Local request.', 2, 'Me');
  await pause();
  assert.equal(app.calls.length, 0);
});

test('resuming speech during preview invalidates the first request before it reaches the provider', async t => {
  const { app, turn, speech, emit, pause, answer } = await listening(t);
  app.run('preferences.previewRequests = true');
  await turn('What are the limits of Redis?', 1);
  const old = app.run('requestPreview');
  assert.match(old.text, /limits of Redis/);
  speech(true);
  emit('What are the risks?', 6);
  await app.action('resolve-request-preview', { id: old.id, send: true });
  await settle();
  assert.equal(app.calls.length, 0);
  await pause();
  const current = app.run('requestPreview');
  assert.notEqual(current.id, old.id);
  assert.match(current.text, /risks/);
  await app.action('resolve-request-preview', { id: current.id, send: true });
  await settle();
  assert.equal(app.calls.length, 1);
  assert.equal(answer().detectedQuestion, 'What are the limits of Redis? What are the risks?');
  app.complete();
});

function renderer(name, app) {
  const directory = join(__dirname, '../src/renderer', name);
  const { window, document } = parseHTML(readFileSync(join(directory, 'index.html'), 'utf8'));
  let receive;
  window.artemio = {
    snapshot: async () => ({}), onState(fn) { receive = fn; },
    onNavigate() {}, onShortcutModifiers() {}, onLevel() {}, onAnswerDelta() {},
    async action(action, payload) {
      const value = action === 'widget-preferences' ? await app.action(action, payload) : undefined;
      return { ok: true, value };
    },
  };
  const ctx = vm.createContext({
    window, document, console, setTimeout, clearTimeout, marked: new Marked(),
    ArtemioI18n: require('../src/shared/i18n.js'),
    ArtemioThemes: require('../src/shared/themes.js'),
    ArtemioAnswerVoice: require('../src/shared/answer-voice.js'),
    DOMPurify: { sanitize: value => value },
  });
  for (const script of document.querySelectorAll('script[src]')) {
    const file = script.getAttribute('src');
    if (file.startsWith('../../') || /^(diagram|code-highlight|chat-math)/.test(file)) continue;
    const filename = join(directory, file);
    vm.runInContext(readFileSync(filename, 'utf8'), ctx, { filename });
  }
  const refresh = () => receive(app.snapshot());
  refresh();
  return { document, refresh };
}

test('dashboard updates the displayed sensitivity before saving and disables detection controls for all-turn mode', async () => {
  const app = scenario();
  const { document, refresh } = renderer('dashboard', app);
  const $ = id => document.getElementById(id);
  const slider = $('question-sensitivity');
  assert.equal($('question-value').textContent, '50');
  slider.value = '71';
  slider.oninput();
  assert.equal($('question-value').textContent, '71');
  assert.equal(app.snapshot().preferences.questionSensitivity, 50);
  await slider.onchange();
  for (const id of ['question-context', 'ignore-logistics']) {
    assert.equal($(id).checked, true);
    $(id).checked = false;
    await $(id).onchange();
  }
  const preferences = app.snapshot().preferences;
  assert.equal(preferences.questionSensitivity, 71);
  assert.equal(preferences.questionContext, false);
  assert.equal(preferences.ignoreLogistics, false);
  for (const questionFilter of ['all', 'questions']) {
    await app.action('widget-preferences', { questionFilter });
    refresh();
    for (const id of ['question-context', 'ignore-logistics', 'question-sensitivity', 'mic-questions']) {
      assert.equal($(id).disabled, questionFilter === 'all', id);
    }
    assert.equal($('question-value').textContent, '71');
    assert.equal($('question-context').checked, false);
  }
});

test('panel shows a single escaped question and confidence while streaming and removes it on revision', async t => {
  const { app, turn } = await listening(t);
  const text = 'How does <cache> work?';
  await turn(text, 1);
  const { document, refresh } = renderer('panel', app);
  const label = () => document.querySelector('#messages .assistant .detected-question');
  assert.ok(label());
  assert.equal(label().querySelector('cache'), null);
  assert.match(label().textContent, /How does <cache> work\?/);
  assert.ok(label().textContent.includes(detectQuestion(text).confidence + '%'));
  app.complete({ text: 'It stores previous results.' });
  refresh();
  for (const selector of ['#messages', '#transcript-lines']) {
    const labels = document.querySelectorAll(selector + ' .detected-question');
    assert.equal(labels.length, 1);
    assert.equal(labels[0].querySelector('cache'), null);
    assert.ok(labels[0].textContent.includes(text));
  }
  const message = app.chat().messages.at(-1);
  message.detectedQuestion = 'What is caching?';
  message.questionConfidence = 81;
  refresh();
  assert.match(label().textContent, /81%/);
  assert.match(label().textContent, /What is caching/);
  delete message.detectedQuestion;
  delete message.questionConfidence;
  refresh();
  assert.equal(label(), null);
  assert.equal(document.querySelector('#transcript-lines .detected-question'), null);
});

test('late ASR insertion keeps the classification of the chronologically latest utterance', async t => {
  const request = 'A walkthrough of the changes would help.';
  const index = localIndex(text => text === request ? [1, 0, 0, 0] : [0, 0, 0, 1]);
  const { app, speech, emit, pause, answer } = await listening(t, {}, index);
  speech(true);
  emit(request, 12);
  emit('The meeting started on time.', 1);
  await pause();
  assert.equal(app.calls.length, 1);
  assert.equal(answer().detectedQuestion, request);
  assert.equal(answer().transcriptEntry, app.chat().transcript.at(-1).id);
  app.complete();
});

test('profile transfer retains detection preferences and valid confidence metadata only', async t => {
  const { exportData, readData } = require('../src/main/transfer-format.cjs');
  const settings = { questionContext: false, ignoreLogistics: false, questionSensitivity: 68 };
  const { app, turn } = await listening(t, settings);
  const question = 'How does the system work?';
  await turn(question, 1);
  app.complete({ text: 'It uses a queue.' });
  const parts = app.run(`({
    presentation: { ui }, settings: { state: { preferences, modes } },
    attachments: { state: { quickReplyAttachments } }, materials: { state: { materialProfiles, contextItems } },
  })`);
  const data = { ...exportData(parts, [app.chat()], undefined, []), images: [] };
  const restored = readData(JSON.parse(JSON.stringify(data)), 'profile');
  for (const [key, value] of Object.entries(settings)) assert.equal(restored.profile.settings[key], value);
  const answer = restored.chats[0].messages.at(-1);
  assert.equal(answer.detectedQuestion, question);
  assert.equal(answer.questionConfidence, detectQuestion(question).confidence);
  data.chats[0].messages.at(-1).questionConfidence = 101;
  const invalid = readData(data, 'history').chats[0].messages.at(-1);
  assert.equal(invalid.questionConfidence, undefined);
  assert.equal(invalid.detectedQuestion, undefined);
});

test('late ASR waits briefly for classification and still falls back when the worker stalls', async t => {
  const request = 'A walkthrough of the changes would help.';
  const index = localIndex(text => text === request ? [1, 0, 0, 0] : new Promise(() => {}));
  const { app, speech, pause, emit } = await listening(t, {}, index);
  speech(true);
  await pause();
  emit(request, 5);
  await settle();
  assert.equal(app.calls.length, 1);
  app.complete({ text: 'Here we go.' });
  speech(true);
  await pause();
  emit('What is Redis?', 10);
  t.mock.timers.tick(250);
  await settle();
  assert.equal(app.calls.length, 2);
  app.complete();
});

test('short factual statements with topic words and sound checks remain silent after a question', () => {
  for (const text of ['Всё работает.', 'Сроки соблюдены.', 'Нет ограничений.', 'Это пример.', 'Как меня слышно?',
    'А видно ли мой экран?', 'А теперь видно экран?']) {
    assert.equal(detectQuestion(text, {}, 'Как работает Redis?'), undefined, text);
  }
  assert.ok(detectQuestion('А сроки.', {}, 'Когда будет готов проект?'));
  assert.equal(detectQuestion('Нет ограничений.', {}, 'Как работает Redis?', { intent: 'question', confidence: 70 }), undefined);
});

test('direction and clause bindings are preserved even when vectors are identical', async t => {
  const { app, turn } = await listening(t, {}, localIndex(() => [0, 1, 0, 0]));
  const questions = [
    'Как перенести данные из Redis в PostgreSQL?', 'Как перенести данные из PostgreSQL в Redis?',
    'Какие преимущества Kafka? Какие недостатки Redis?', 'Какие преимущества Redis? Какие недостатки Kafka?',
    'Как работает Kafka?', 'Объясните принцип работы Kafka.',
  ];
  for (const [i, text] of questions.entries()) {
    await turn(text, i * 5 + 1);
    assert.equal(app.calls.length, Math.min(i + 1, 5), text);
    if (i < 5) app.complete();
  }
});

test('semantic matches supplement lexical keys and indirect requests survive preceding acknowledgments', async t => {
  const indirect = 'A walkthrough of the changes would help.';
  const { app, turn, answer } = await listening(t, {}, localIndex(() => [1, 0, 0, 0]));
  await turn('Понятно. ' + indirect, 1);
  assert.equal(answer().detectedQuestion, indirect);
  app.complete();
  await turn('Спасибо. ' + indirect, 15);
  assert.equal(answer().detectedQuestion, indirect);
  app.complete();
  await turn('How does Kafka work?', 31);
  app.complete();
  await turn('Explain how Kafka really works.', 36);
  assert.equal(app.calls.length, 3);
});

test('meeting logistics are optional even for strong semantic questions', () => {
  for (const text of ['Можно начинать?', 'Все подключились?', 'Сделаем перерыв?', 'Давайте сделаем паузу?', 'У всех работает звук?',
    'У всех работает звук сейчас?', 'А у вас работает микрофон?']) {
    assert.equal(detectQuestion(text, {}, '', { intent: 'question', confidence: 91 }), undefined, text);
    assert.equal(detectQuestion(text, { ignoreLogistics: false })?.question, text);
  }
});

test('an implicit second clause inherits the current subject before the previous turn', async t => {
  const { app, turn } = await listening(t);
  const prompt = 'Как устроена Kafka? Какие есть ограничения?';
  await turn(prompt, 1);
  assert.equal(app.calls.length, 1);
  app.complete();
  await turn(prompt, 6);
  assert.equal(app.calls.length, 1);
  await turn('Как устроен Redis? Какие есть ограничения?', 9);
  assert.equal(app.calls.length, 2);
  app.complete();
});
