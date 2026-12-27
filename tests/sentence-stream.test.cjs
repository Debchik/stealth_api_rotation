const test = require('node:test');
const assert = require('node:assert/strict');
const { AnswerPlayback } = require('../src/speech/answer-playback.cjs');
const { createSentenceStream } = require('../src/speech/sentence-stream.cjs');
const scenario = require('./helpers/app-scenario.cjs');

test('incremental speech preserves decimal points, abbreviations, repeated sentences and the final fragment', () => {
  const spoken = [];
  const append = createSentenceStream(text => spoken.push(text));
  append('Dr.');
  append(' Doe paid 3.');
  assert.deepEqual(spoken, []);
  append('14 USD. ');
  assert.deepEqual(spoken, ['Dr. Doe paid 3.14 USD.']);
  append('**Да!** Да! [Дальше](https://example.test)');
  assert.deepEqual(spoken, ['Dr. Doe paid 3.14 USD.', 'Да!', 'Да!']);
  append('', true);
  assert.equal(spoken.at(-1), 'Дальше');
});

test('hidden choices and fenced code split across arbitrary provider chunks are never voiced', () => {
  const text = [
    'Start.', '```js', 'console.log("hidden!");', '```', 'Visible.',
    '<choices><choice>Continue?</choice></choices>',
    '~~~go', 'hidden. text', '~~~', 'End!', '```', 'unclosed code.',
  ].join('\n');
  for (const size of [1, 2, 5, 23, text.length]) {
    const spoken = [];
    const append = createSentenceStream(sentence => spoken.push(sentence));
    for (let i = 0; i < text.length; i += size) append(text.slice(i, i + size));
    append('', true);
    assert.deepEqual(spoken, ['Start.', 'Visible.', 'End!'], 'chunk size ' + size);
  }
});

function captureVoice() {
  const playback = new AnswerPlayback();
  const messages = [];
  const capture = { stdin: { write(line) {
    messages.push(line.startsWith('speak:') ? JSON.parse(line.slice(6)) : line.trim());
  } } };
  const enqueue = (text, device = 'headset', language = 'en') => playback.enqueue(capture, text, device, language);
  const finish = (request, message) => playback.finished(capture, { id: request.id, message });
  const start = request => playback.started(capture, request);
  return { playback, messages, enqueue, finish, start };
}

test('speech is serialized until each matching completion, ignores stale completions and drops jobs after errors', () => {
  const { playback, messages, enqueue, finish } = captureVoice();
  const errors = [];
  playback.on('problem', message => errors.push(message));
  enqueue('One.');
  enqueue('Two.');
  enqueue('Three.');
  assert.equal(playback.active, true);
  assert.equal(messages.length, 1);
  finish(messages[0]);
  finish(messages[0]);
  assert.deepEqual(messages.map(x => x.text), ['One.', 'Two.']);
  finish(messages[1], 'Unavailable device');
  assert.equal(playback.active, false);
  assert.deepEqual(errors, ['Unavailable device']);
  enqueue('Replacement.');
  finish(messages[2]);
  assert.deepEqual(messages.map(x => x.text), ['One.', 'Two.', 'Replacement.']);
  assert.equal(playback.active, false);
});

async function speakingApp() {
  const app = scenario();
  const voice = captureVoice();
  app.audio.enqueueVoice = voice.enqueue;
  app.audio.stopVoice = () => voice.playback.stop();
  await app.action('widget-preferences', { speakAnswers: true, voiceOutput: 'headphones' });
  await app.send({ text: 'Question' });
  return { app, ...voice };
}

test('voice starts before completion, then drains the final text only once', async () => {
  const { app, messages, finish, playback } = await speakingApp();
  app.codex.emit('delta', 'First. Last');
  assert.equal(app.chat().messages.at(-1).state, 'working');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, 'First.');
  assert.equal(messages[0].device, 'headphones');
  app.codex.emit('message', { text: 'First. Last' });
  app.complete();
  assert.equal(messages.length, 1);
  finish(messages[0]);
  assert.equal(messages[1].text, 'Last');
  finish(messages[1]);
  assert.equal(playback.active, false);
  assert.equal(messages.length, 2);
});

test('a participant interrupting playback or the user pressing stop clears queued and uncommitted speech', async () => {
  for (const action of ['participant', 'stop-voice', 'disabled', 'device']) {
    const { app, messages, finish, playback } = await speakingApp();
    app.codex.emit('delta', 'First. Queued. Not yet');
    if (action === 'participant') {
      app.audio.emit('speech', true, 'Computer');
      app.audio.emit('speech', false, 'Computer');
    } else if (action === 'stop-voice') await app.action('stop-voice');
    else if (action === 'disabled') await app.action('widget-preferences', { speakAnswers: false });
    else await app.action('widget-preferences', { voiceOutput: 'other' });
    finish(messages[0]);
    app.codex.emit('delta', ' sent. ');
    app.complete();
    assert.equal(playback.active, false, action);
    assert.equal(messages[1], 'stop-speaking', action);
    assert.equal(messages.length, 2, action);
  }
});

test('a busy microphone suppresses speech and an interrupted answer cannot flush the remainder', async () => {
  const { app, messages } = await speakingApp();
  app.audio.microphoneSpeaking = true;
  app.audio.emit('speech', true, 'Me');
  app.codex.emit('delta', 'Suppressed. ');
  assert.deepEqual(messages, []);
  app.audio.microphoneSpeaking = false;
  app.audio.emit('speech', false, 'Me');
  app.codex.emit('delta', 'Not finished');
  app.complete({ status: 'interrupted' });
  assert.deepEqual(messages, []);
});

test('long fences and literal inline choice tags have stable speech across chunk boundaries', () => {
  const text = ['A.', '````js', 'outer.', '```', 'inner.', '````', 'B.', 'Пример тега `<choices>` ниже. Важный ответ. Готово!'].join('\n');
  for (const size of [1, 2, 4, text.length]) {
    const spoken = [];
    const append = createSentenceStream(sentence => spoken.push(sentence));
    for (let i = 0; i < text.length; i += size) append(text.slice(i, i + size));
    append('', true);
    assert.deepEqual(spoken, ['A.', 'B.', 'Пример тега ниже.', 'Важный ответ.', 'Готово!']);
  }
});

test('native playback prepares exactly one successor during playback and invalidates it on stop', () => {
  const { playback, messages, enqueue, finish, start } = captureVoice();
  enqueue('One.');
  enqueue('Two.');
  enqueue('Three.');
  start(messages[0]);
  start(messages[0]);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].prepareAfter, messages[0].id);
  assert.equal(messages[1].text, 'Two.');
  finish(messages[0]);
  assert.equal(messages[2].id, messages[1].id);
  assert.equal(messages[2].prepareAfter, undefined);
  start(messages[2]);
  assert.equal(messages[3].text, 'Three.');
  playback.stop();
  finish(messages[2]);
  assert.equal(messages.at(-1), 'stop-speaking');
  assert.equal(playback.active, false);
});

test('voice skips inline code across arbitrary boundaries, abbreviations do not consume the two-sentence limit', () => {
  const text = 'См. документацию и `npm test`. Dr. Fox uses ``git `x` log`` daily. Third sentence!';
  for (const size of [1, 2, 5, text.length]) {
    const spoken = [];
    const append = createSentenceStream(sentence => spoken.push(sentence), 2);
    for (let i = 0; i < text.length; i += size) append(text.slice(i, i + size));
    append('', true);
    assert.deepEqual(spoken, ['См. документацию и.', 'Dr. Fox uses daily.']);
  }
});

test('structured suggestions are silent even with punctuation split across chunks', () => {
  const data = 'First. Last.\n<followups>{"suggestions":["A? B?","More?"]}</followups>';
  for (const size of [1, 4, data.length]) {
    const spoken = [];
    const append = createSentenceStream(text => spoken.push(text));
    for (let i = 0; i < data.length; i += size) append(data.slice(i, i + size));
    append('', true);
    assert.deepEqual(spoken, ['First.', 'Last.']);
  }
});

test('two sentences are counted after parsing answer envelopes and removing silent code', () => {
  for (const [raw, expected] of [
    ['One. Two. Three.\n<followups>{"suggestions":["A"]}</followups>', ['One.', 'Two.']],
    ['Вариант. `npm test`. Дальше. Третье.', ['Вариант.', 'Дальше.']],
    ['Выберите вариант А. Выберите вариант Б. Третий.', ['Выберите вариант А.', 'Выберите вариант Б.']],
  ]) {
    const spoken = [];
    createSentenceStream(text => spoken.push(text), 2)(raw, true);
    assert.deepEqual(spoken, expected);
  }
  const { answerSpeechText } = require('../src/shared/answer-voice.js');
  const raw = ['One.', '````js', 'outer.', '```', 'inner.', '````', 'Two.'].join('\n');
  assert.equal(answerSpeechText({ role: 'assistant', text: raw }), 'One.\nTwo.');
});

test('indented and HTML code stay silent on playback and with any two-part stream split', () => {
  const { answerSpeechText } = require('../src/shared/answer-voice.js');
  const raw = 'Войдите.\n\n    sudo test.\n\tsecret.\n\nДальше. <code class="js">npm test. detail</code> <pre>hidden. code</pre> Готово.';
  const replay = answerSpeechText({ role: 'assistant', text: raw });
  assert.equal(replay.replace(/\s+/g, ' '), 'Войдите. Дальше. Готово.');
  for (let split = 0; split <= raw.length; split++) {
    const spoken = [];
    const append = createSentenceStream(text => spoken.push(text));
    append(raw.slice(0, split));
    append(raw.slice(split), true);
    assert.deepEqual(spoken, ['Войдите.', 'Дальше.', 'Готово.'], String(split));
  }
});

test('the first-two preference applies to ordinary playback and replay after a stream completes', async () => {
  const app = scenario();
  const voice = [];
  app.audio.enqueueVoice = text => voice.push(text);
  app.audio.playVoice = text => voice.push(text);
  await app.action('widget-preferences', { speakAnswers: true, speakFirstTwo: true });
  await app.send({ text: 'Question' });
  app.codex.emit('delta', 'See `npm test` here. Second sentence. ');
  assert.deepEqual(voice, ['See here.', 'Second sentence.']);
  app.complete({ text: 'Third. Fourth.' });
  await app.action('replay-answer');
  assert.deepEqual(voice, ['See here.', 'Second sentence.', 'See here. Second sentence.']);
});

test('sentence limits count actual sentences across initials, abbreviations, quotes and HTML', () => {
  const { answerSpeechText } = require('../src/shared/answer-voice.js');
  for (const [raw, expected] of [
    ['А. С. Пушкин родился в Москве. Он был поэтом. Третье.', ['А. С. Пушкин родился в Москве.', 'Он был поэтом.']],
    ['Сегодня 1 января 2025 г. На улице снег. Очень холодно.', ['Сегодня 1 января 2025 г.', 'На улице снег.']],
    ['Например:\n\n- ~~~js\n  npm test.\n  ~~~\n\nДальше.', ['Например:', 'Дальше.']],
    ['Начало.\n\n>     npm test.\n\nДальше.', ['Начало.', 'Дальше.']],
    ['First.\n{\n  "answer":"42 }",\n  "suggestions":["More?"]\n}\nSecond.', ['First.', 'Second.']],
    ['First.\n{"answer":"42"}\nSecond.', ['First.', 'Second.']],
    ['БД и др. компоненты. Второй пример. Третий.', ['БД и др. компоненты.', 'Второй пример.']],
    ['Стоимость 250 руб. Оплата завтра. Пришлите счёт.', ['Стоимость 250 руб.', 'Оплата завтра.']],
    ['Выполните <code>npm test. detail</code> в терминале. Проверьте результат. Потом.', ['Выполните в терминале.', 'Проверьте результат.']],
    ['Текст.\n> ~~~sh\n> npm test. hidden.\n> ~~~\nЕщё. Потом.', ['Текст.', 'Ещё.']],
  ]) {
    assert.doesNotMatch(answerSpeechText({ role: 'assistant', text: raw }), /npm|hidden|suggestions|More\?/);
    for (let size = 1; size <= raw.length; size++) {
      const spoken = [];
      const append = createSentenceStream(text => spoken.push(text), 2);
      for (let i = 0; i < raw.length; i += size) append(raw.slice(i, i + size));
      append('', true);
      assert.deepEqual(spoken, expected, raw + ' at ' + size);
    }
  }
});

test('first automatic sentence accepts a plain strong stop but waits for decimals and code', () => {
  const spoken = [];
  const append = createSentenceStream(text => spoken.push(text), 2, true);
  append('Dr.');
  append(' Doe paid 3.');
  assert.deepEqual(spoken, []);
  append('14 USD. ');
  assert.deepEqual(spoken, ['Dr. Doe paid 3.14 USD.']);
  const start = createSentenceStream(text => spoken.push(text), 2, true);
  start('Это сработает!');
  assert.equal(spoken.at(-1), 'Это сработает!');
  start(' Второй ответ!');
  assert.equal(spoken.length, 2);
  start('', true);
  assert.equal(spoken.length, 3);
  const code = createSentenceStream(text => spoken.push(text), 2, true);
  code('\x60\x60\x60js\nSkip!');
  assert.equal(spoken.length, 3);
});

test('native playback acknowledges only matching start events and never a cancelled job', () => {
  const playback = new AnswerPlayback();
  const jobs = [], started = [];
  const capture = { stdin: {write(line) { if (line.startsWith('speak:')) jobs.push(JSON.parse(line.slice(6))); }} };
  for (const text of ['A', 'B', 'C']) playback.enqueue(capture, text, '', 'en', () => started.push(text));
  playback.started(capture, {id:'stale'});
  playback.started(capture, jobs[0]);
  playback.started(capture, jobs[0]);
  playback.finished(capture, jobs[0]);
  playback.started(capture, jobs[1]);
  playback.stop();
  playback.started(capture, jobs.at(-1));
  assert.deepEqual(started, ['A','B']);
});
