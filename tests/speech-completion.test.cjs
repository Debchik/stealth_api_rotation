const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setImmediate: settle } = require('node:timers/promises');
const { speechPrefix, cleanContinuation, remainingContinuation } = require('../src/conversation/speech-completion.cjs');
const { speechExamples } = require('../src/conversation/speech-context.cjs');
const { defaultPreferences, restorePreferences } = require('../src/main/preferences.cjs');
const { SpeechTranscription } = require('../src/speech/transcription.cjs');
const { createDictation } = require('../src/providers/codex/dictation.cjs');
const { audioFixture } = require('./helpers/audio-fixture.cjs');
const scenario = require('./helpers/app-scenario.cjs');

const start = 'Основное отличие процесса от потока заключается в том, что';
const ending = 'потоки одного процесса разделяют общее адресное пространство.';

function speaking(t, options) {
  const app = scenario(options);
  const calls = [];
  app.codex.generateText = request => {
    const pending = Promise.withResolvers();
    calls.push({ request, ...pending });
    return pending.promise;
  };
  const emit = (text, fields = {}, event = 'speech-preview') => app.audio.emit(event, {
    sessionId: app.chat().id, at: 20, source: 'Me', text, ...fields,
  });
  const enable = () => app.action('widget-preferences', { speechCompletion: true });
  app.run('listening = true');
  t.after(() => app.run('speechCompletion.clear()'));
  return { ...app, requests: calls, emit, enable, hint: () => app.snapshot().speechCompletion };
}

test('speech completions remove repeated words and markup, reject fillers and limit the visible thought', () => {
  const prefix = speechPrefix(start);
  assert.equal(speechPrefix('ну эээ так'), undefined);
  assert.equal(speechPrefix('два слова'), undefined);
  assert.equal(cleanContinuation(prefix, 'NONE'), '');
  assert.equal(cleanContinuation(prefix, start), '');
  assert.equal(cleanContinuation(prefix, 'Основное отличие процесса'), '');
  assert.equal(cleanContinuation(prefix, '«' + start + ' ' + ending + '»'), ending);
  assert.equal(cleanContinuation(prefix, '…в том, что ' + ending + ' Вторая фраза.'), ending);
  assert.equal(cleanContinuation(prefix, '**' + ending + '**'), ending);
  assert.equal(cleanContinuation(prefix, ending + '\n- ещё вариант'), ending);
  assert.equal(cleanContinuation(prefix, Array.from({ length: 80 }, (_, i) => 'word' + i).join(' ')).split(' ').length, 12);
  assert.equal(cleanContinuation(prefix, 'потоки потоки делят общую общую память.'), 'потоки делят общую память.');
  assert.equal(cleanContinuation(speechPrefix('Я бы для начала'), 'проверил бы индекс.'), 'проверил индекс.');
  assert.equal(cleanContinuation(prefix, 'а'.repeat(101)), '');
  assert.equal(remainingContinuation(prefix, speechPrefix(start + ' ПОТОКИ, одного'), ending), 'процесса разделяют общее адресное пространство.');
  assert.equal(remainingContinuation(prefix, speechPrefix(start + ' у каждого'), ending), undefined);
  assert.equal(remainingContinuation(prefix, speechPrefix(start + ' ' + ending), ending), '');
  assert.equal(remainingContinuation(prefix, speechPrefix(start + ' потоки одного процесса'), 'потоки одного'), '');
  assert.equal(remainingContinuation(prefix, speechPrefix('другая ветка мысли'), ending), undefined);
});

test('style examples are limited to recent personal speech before this segment', () => {
  const transcript = Array.from({ length: 10 }, (_, at) => ({ at, source: 'Me', text: 'пример ' + at + ' моей речи '.repeat(50) }));
  transcript[7].duringVoicePlayback = true;
  transcript[6].source = 'Computer';
  const recent = speechExamples(transcript, 9);
  assert.deepEqual(recent, [3, 4, 5, 8].map(i => transcript[i].text.slice(-180)));
});

test('speech autocomplete stays off by default unless explicitly enabled', () => {
  assert.equal(defaultPreferences().speechCompletion, false);
  assert.equal(restorePreferences({}).speechCompletion, false);
  assert.equal(restorePreferences({ speechCompletion: false }).speechCompletion, false);
  assert.equal(restorePreferences({ speechCompletion: 'true' }).speechCompletion, false);
  assert.equal(restorePreferences({ speechCompletion: true }).speechCompletion, true);
});

test('opt-in uses corrected microphone speech and personal style without adding chat messages or provisional transcripts', async t => {
  const app = speaking(t);
  app.emit(start);
  assert.equal(app.requests.length, 0);
  await app.enable();
  app.run("preferences.globalVocabulary = 'постгрес = PostgreSQL'");
  app.speak('Скажу по-простому, здесь всё зависит от нагрузки.', { source: 'Me' });
  app.speak('Другой человек говорит про свой проект.');
  app.speak('Озвученный ответ из динамиков.', { source: 'Me', duringVoicePlayback: true });
  app.chat().draft = 'draft';
  app.chat().teleprompter = { text: 'private script' };
  const before = JSON.stringify(app.chat());
  for (const fields of [{ source: 'Computer' }, { duringVoicePlayback: true }, { sessionId: 'old' }, { superseded: true }]) app.emit(start, fields);
  app.emit('ну эээ');
  assert.equal(app.requests.length, 0);
  app.emit('Для начала в постгрес я бы');
  const { request, resolve } = app.requests[0];
  assert.deepEqual(JSON.parse(request.text), { phrase: 'Для начала в PostgreSQL я бы', examples: [app.chat().transcript[0].text] });
  assert.equal(request.model, 'fixture');
  assert.equal(request.effort, 'low');
  assert.equal(request.threadId, undefined);
  assert.match(request.instructions, /same language/);
  request.onDelta('проверил план вып');
  assert.equal(app.hint(), 'проверил план');
  app.emit('Для начала в постгрес я бы проверил');
  assert.equal(app.hint(), 'план');
  resolve('проверил план выполнения запроса.');
  await settle();
  assert.equal(app.hint(), 'план выполнения запроса.');
  app.emit('Для начала в постгрес я бы проверил план');
  assert.equal(app.hint(), 'выполнения запроса.');
  assert.equal(app.requests.length, 1);
  assert.equal(JSON.stringify(app.chat()), before);
  assert.equal(app.calls.length, 0);
  assert.equal(app.snapshot().busy, false);
});

test('divergent speech clears the old line, coalesces updates, and expires after silence', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.enable();
  app.emit(start);
  app.requests[0].resolve(ending);
  await settle();
  assert.equal(app.hint(), ending);
  app.emit(start + ' каждый');
  assert.equal(app.hint(), '');
  app.emit(start + ' каждый процесс');
  t.mock.timers.tick(850);
  assert.equal(app.requests.length, 2);
  assert.equal(JSON.parse(app.requests[1].request.text).phrase, start + ' каждый процесс');
  app.requests[1].resolve('имеет своё адресное пространство.');
  await settle();
  assert.equal(app.hint(), 'имеет своё адресное пространство.');
  app.emit(start + ' каждый процесс', {}, 'transcript');
  assert.equal(app.chat().transcript.length, 1);
  t.mock.timers.tick(6100);
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 2);
});

test('divergent speech preempts a slow stream as soon as the first mismatch is known', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.enable();
  app.emit(start);
  const first = app.requests[0].request;
  first.onDelta('потоки одного про');
  assert.equal(app.hint(), 'потоки одного');
  app.emit(start + ' каждый процесс');
  assert.equal(first.signal.aborted, true);
  assert.equal(app.hint(), '');
  t.mock.timers.tick(850);
  const second = app.requests[1].request;
  app.emit(start + ' каждый процесс работает');
  second.onDelta('имеет своё адр');
  assert.equal(second.signal.aborted, true);
  t.mock.timers.tick(850);
  assert.equal(JSON.parse(app.requests[2].request.text).phrase, start + ' каждый процесс работает');
  assert.equal(app.hint(), '');
});

test('a late response for a different continuation never flashes on screen', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.enable();
  app.emit(start);
  app.emit(start + ' каждый процесс');
  app.requests[0].resolve(ending);
  await settle();
  assert.equal(app.hint(), '');
  t.mock.timers.tick(900);
  app.emit('Если посмотреть на это иначе');
  assert.equal(app.requests[1].request.signal.aborted, true);
  app.requests[1].resolve('это уже неактуально.');
  await settle();
  assert.equal(app.hint(), '');
  t.mock.timers.tick(900);
  assert.equal(app.requests.length, 3);
  assert.equal(JSON.parse(app.requests[2].request.text).phrase, 'Если посмотреть на это иначе');
});

test('a breath between segments keeps the suggestion while the next spoken words consume it', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit(start, {}, 'transcript');
  app.requests[0].resolve(ending);
  await settle();
  app.audio.emit('speech', false, 'Me');
  app.audio.emit('speech', true, 'Me');
  assert.equal(app.hint(), ending);
  app.emit('потоки', { at: 25 });
  assert.equal(app.hint(), 'одного процесса разделяют общее адресное пространство.');
  app.emit('потоки одного процесса', { at: 25 });
  assert.equal(app.hint(), 'разделяют общее адресное пространство.');
  assert.equal(app.requests.length, 1);
  app.audio.emit('speech', true, 'Computer');
  assert.equal(app.hint(), '');
});

test('preview policy, stopping, a new turn, foreground answers and changing sessions invalidate pending suggestions', async t => {
  for (const change of [
    app => app.action('preferences', { previewRequests: true }),
    app => app.action('widget-preferences', { speechCompletion: false }),
    app => app.audio.emit('listening', false),
    app => app.audio.emit('speech', true, 'Computer'),
    app => app.send('My own question'),
    app => app.run('newSession(); update()'),
    app => app.run('connected=false; update()'),
  ]) {
    const app = speaking(t);
    await app.enable();
    app.emit(start);
    const { request, resolve } = app.requests[0];
    await change(app);
    assert.ok(request.signal.aborted, change.toString());
    request.onDelta(ending);
    resolve(ending);
    await settle();
    assert.equal(app.hint(), '');
  }
});

test('request preview prevents background disclosure, including on the final transcript', async t => {
  const app = speaking(t);
  await app.action('preferences', { previewRequests: true });
  await app.enable();
  app.emit(start);
  app.emit(start, {}, 'transcript');
  assert.equal(app.requests.length, 0);
  assert.equal(app.chat().transcript.length, 1);
  await app.action('preferences', { previewRequests: false });
  app.emit(start, { at: 30 }, 'transcript');
  assert.equal(app.requests.length, 1);
  app.requests[0].reject(new Error('offline'));
  await settle();
  assert.equal(app.hint(), '');
  assert.equal(app.snapshot().problem, '');
  assert.equal(app.snapshot().listening, true);
});

test('the helper can preview a live microphone buffer without flushing or committing the turn', async t => {
  const { audio, events } = await audioFixture(t);
  audio.setSpeechPreviews(true);
  const preview = once(audio, 'speech-preview', { signal: AbortSignal.timeout(4000) });
  await audio.start({ sessionId: 'current', microphone: 'speech-preview', echo: true });
  const [item] = await preview;
  assert.deepEqual(item, { text: 'unfinished microphone phrase', sessionId: 'current', at: 1, speechEndedAt: 1.8, source: 'Me' });
  assert.equal(audio.microphoneSpeaking, true);
  assert.equal(audio.pendingCount, 0);
  assert.deepEqual(events.transcript, []);
  assert.deepEqual(events.problem, []);
});

test('a speculative job cannot consume a final recognition queue slot or publish pending status', async () => {
  const speech = new SpeechTranscription({ engine: 'gigaam', captureBusy: () => true });
  const frames = [];
  const pending = [];
  speech.asr = { stdin: { write: line => frames.push(JSON.parse(line)) } };
  speech.workerReady = true;
  speech.prepare = async () => {};
  speech.on('pending', () => pending.push(speech.pendingCount));
  const preview = speech.preview(Buffer.from('audio'), undefined, new AbortController().signal);
  assert.equal(speech.pendingCount, 0);
  assert.deepEqual(pending, []);
  const jobs = Array.from({ length: 8 }, () => speech.transcribe('fixture.wav', 'Me'));
  await Promise.resolve();
  assert.equal(speech.pendingCount, 8);
  assert.equal(await speech.preview(Buffer.from('new'), undefined, new AbortController().signal), undefined);
  for (const frame of frames) speech.finishRequest({ id: frame.id, type: 'transcript', text: 'ok' }, 'gigaam');
  await Promise.all([preview, ...jobs]);
  assert.equal(frames.length, 9);
  assert.equal(pending.length, 16);
});

test('Codex dictation accepts preview WAV bytes and never falls back because of an optional preview failure', async () => {
  const dictation = createDictation({
    loadAccess: async () => ({ token: 'test', account: 'work', expiresAt: Date.now() + 300000 }),
    fetch: async request => {
      assert.equal(await (await request.formData()).get('file').text(), 'RIFF preview');
      return new Response('', { status: 503 });
    },
  });
  const speech = new SpeechTranscription({ engine: 'codex', dictation });
  await assert.rejects(speech.preview(Buffer.from('RIFF preview'), undefined, new AbortController().signal), /HTTP 503/);
  assert.equal(speech.usesCodex(), true);
  assert.equal(speech.pendingCount, 0);
});

test('a late suggestion gets reading time before auto-reply, then resumed microphone speech goes out once', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t, { preserveTimers: true });
  await app.action('widget-preferences', { speechCompletion: true, autoReply: true });
  app.audio.emit('speech', true, 'Me');
  app.emit(start);
  app.audio.emit('speech', false, 'Me');
  app.emit(start, {}, 'transcript');
  t.mock.timers.tick(1000);
  app.requests[0].resolve(ending);
  await settle();
  assert.equal(app.hint(), ending);
  t.mock.timers.tick(4500);
  await settle();
  assert.equal(app.calls.length, 0, 'auto-reply sent the unfinished phrase while the suggestion was being read');
  assert.equal(app.hint(), ending);
  app.audio.emit('speech', true, 'Me');
  app.emit('потоки одного', { at: 26 });
  assert.equal(app.hint(), 'процесса разделяют общее адресное пространство.');
  app.emit(ending, { at: 26 }, 'transcript');
  app.audio.emit('speech', false, 'Me');
  app.requests.at(-1).resolve('NONE');
  await settle();
  t.mock.timers.tick(11000);
  await settle();
  assert.equal(app.calls.length, 1);
  assert.ok(app.calls[0].text.includes(start));
  assert.ok(app.calls[0].text.includes(ending));
});

test('first whole word can be read without waiting for the rest of the model stream', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit(start);
  app.requests[0].request.onDelta('потоки одн');
  assert.equal(app.hint(), 'потоки');
});

test('auto-reply waits for a slow suggestion and starts the reading clock on arrival', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t, { preserveTimers: true });
  await app.action('widget-preferences', { speechCompletion: true, autoReply: true });
  app.emit(start, {}, 'transcript');
  t.mock.timers.tick(2500);
  await settle();
  assert.equal(app.calls.length, 0);
  assert.equal(app.requests[0].request.signal.aborted, false);
  app.requests[0].resolve(ending);
  await settle();
  t.mock.timers.tick(5900);
  await settle();
  assert.equal(app.hint(), ending);
  assert.equal(app.calls.length, 0);
  t.mock.timers.tick(2600);
  await settle();
  assert.equal(app.hint(), '');
  assert.equal(app.calls.length, 1);
});

test('missing, failed and stuck suggestions release the original reply and never leave the mic waiting', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  for (const result of ['NONE', 'failure', 'stuck']) {
    const app = speaking(t, { preserveTimers: true });
    await app.action('widget-preferences', { speechCompletion: true, autoReply: true });
    app.emit(start, {}, 'transcript');
    t.mock.timers.tick(1500);
    await settle();
    assert.equal(app.calls.length, 0);
    if (result === 'failure') app.requests[0].reject(new Error('offline'));
    if (result === 'NONE') app.requests[0].resolve(result);
    await settle();
    t.mock.timers.tick(result === 'stuck' ? 4500 : 50);
    await settle();
    assert.equal(app.calls.length, 1);
    assert.equal(app.hint(), '');
    app.complete();
  }
});

test('a remote speaker and explicit Send keep their usual timing during autocomplete', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  for (const manual of [true, false]) {
    const app = speaking(t, { preserveTimers: true });
    await app.action('widget-preferences', { speechCompletion: true, autoReply: true });
    app.emit(start, {}, 'transcript');
    app.requests[0].resolve(ending);
    await settle();
    if (manual) await app.send('Отправить сейчас');
    else {
      app.audio.emit('speech', true, 'Computer');
      app.emit('Чем отличается поток?', { source: 'Computer', at: 22 }, 'transcript');
      app.audio.emit('speech', false, 'Computer');
      t.mock.timers.tick(1150);
      await settle();
    }
    assert.equal(app.hint(), '');
    assert.equal(app.calls.length, 1);
    assert.ok(app.calls[0].text.includes(manual ? 'Отправить сейчас' : 'Чем отличается поток?'));
    app.complete();
  }
});

test('a meaningful two-word prefix can start a request, and the final transcript replaces a lagging guess', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.enable();
  app.emit('Основное отличие');
  assert.equal(app.requests.length, 1);
  t.mock.timers.tick(600);
  app.emit(start, {}, 'transcript');
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[0].request.signal.aborted, true);
  assert.equal(JSON.parse(app.requests[1].request.text).phrase, start);
});

test('reading a suggestion one syllable at a time does not dismiss it or start extra requests', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit(start);
  app.requests[0].resolve(ending);
  await settle();
  app.emit(start + ' пото');
  assert.equal(app.hint(), ending);
  app.emit(start + ' потоки од');
  assert.equal(app.hint(), 'одного процесса разделяют общее адресное пространство.');
  app.emit(start + ' потоки одного');
  assert.equal(app.hint(), 'процесса разделяют общее адресное пространство.');
  assert.equal(app.requests.length, 1);
});

test('Codex opens one empty ephemeral thread during recognition, reuses it once and releases unused warmups', async t => {
  const { EventEmitter } = require('node:events');
  const { CodexClient } = require('../src/providers/codex/client.cjs');
  const { ProviderClient } = require('../src/providers/index.cjs');
  const app = speaking(t);
  const client = new CodexClient('/tmp/artemio');
  const router = new ProviderClient('/tmp/artemio', { codex: client });
  const calls = [];
  let sequence = 0;
  client.rpc = Object.assign(new EventEmitter(), {
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'temporary-' + ++sequence } };
      if (method === 'turn/start') {
        client.rpc.emit('notification', { method: 'item/agentMessage/delta', params: { threadId: params.threadId, delta: ending } });
        client.rpc.emit('notification', { method: 'turn/completed', params: { threadId: params.threadId, turn: { status: 'completed' } } });
        return { turn: { id: 'turn' } };
      }
    },
  });
  app.codex.prepareText = request => router.prepareText(request);
  app.codex.generateText = request => router.generateText(request);
  app.audio.emit('speech', true, 'Me');
  assert.equal(calls.length, 0);
  await app.enable();
  app.audio.emit('speech', true, 'Me');
  app.emit('Осно');
  await settle();
  assert.deepEqual(calls.map(c => c.method), ['thread/start']);
  assert.equal(calls[0].params.ephemeral, true);
  assert.equal(calls[0].params.input, undefined);
  app.emit(start);
  await settle();
  assert.equal(app.hint(), ending);
  assert.deepEqual(calls.map(c => c.method), ['thread/start', 'turn/start', 'thread/unsubscribe']);
  assert.equal(calls[1].params.threadId, 'temporary-1');
  app.audio.emit('speech', true, 'Computer');
  app.audio.emit('speech', true, 'Me');
  await app.action('preferences', { previewRequests: true });
  await settle();
  assert.equal(calls.at(-1).method, 'thread/unsubscribe');
  assert.equal(calls.at(-1).params.threadId, 'temporary-2');
  assert.equal(calls.filter(c => c.method === 'turn/start').length, 1);
});

test('GigaAM requests an early sample and skips busy ticks, without increasing online audio uploads', t => {
  const { performance } = require('node:perf_hooks');
  const { AudioPipeline } = require('../src/speech/pipeline.cjs');
  let now = 10000;
  t.mock.method(performance, 'now', () => now);
  for (const engine of ['gigaam', 'codex']) {
    const pipeline = new AudioPipeline({ engine, dictation: {} });
    const samples = [];
    const capture = pipeline.captureProcess = { previewMicrophone: () => samples.push(now) };
    pipeline.listening = true;
    pipeline.setSpeechPreviews(true);
    now = 10000;
    pipeline.setSpeech(true, 'Me');
    for (now = 10150; now <= 11800; now += 150) {
      if (now === 10600) pipeline.jobs.add('final');
      if (now === 10750) pipeline.jobs.clear();
      pipeline.onCaptureMessage(capture, { type: 'level', source: 'Me', value: 0.1 }, { sessionId: 'test' });
    }
    assert.deepEqual(samples, engine === 'gigaam' ? [10300, 10750, 11050, 11350, 11650] : [10750]);
  }
});

test('style examples prefer relevant and distinct speech, preserve the latest wording and stay in this chat', async t => {
  const app = speaking(t);
  await app.enable();
  const relevant = 'По сути, индексы PostgreSQL экономят чтение с диска.';
  const latest = 'Я бы для начала посмотрел на метрики.';
  for (const text of [relevant, 'Созвонимся в пятницу утром.', 'Начинаем обсуждать бюджет.', 'Открываем таблицу расходов.', latest, latest]) {
    app.speak(text, { source: 'Me' });
  }
  app.speak('Индексы PostgreSQL из динамиков.', { source: 'Me', duringVoicePlayback: true });
  app.speak('Как работают индексы PostgreSQL?');
  app.emit('В PostgreSQL индекс помогает');
  const data = JSON.parse(app.requests[0].request.text);
  assert.ok(data.examples.includes(relevant));
  assert.equal(data.examples.at(-1), latest);
  assert.equal(new Set(data.examples).size, data.examples.length);
  assert.ok(data.examples.length <= 4);
  assert.equal(data.question, undefined);
  assert.ok(!app.requests[0].request.text.includes('динамиков'));
});

test('a repeated personal phrase completes locally, follows the speaker and yields instantly to a correction', async t => {
  const app = speaking(t);
  await app.enable();
  const prefix = 'Я обычно начинаю с проверки';
  for (const at of [2, 9]) app.speak(prefix + ' плана выполнения запроса.', { source: 'Me', at });
  app.emit(prefix);
  assert.equal(app.hint(), 'плана выполнения запроса.');
  assert.equal(app.requests.length, 0);
  app.emit(prefix + ' плана');
  assert.equal(app.hint(), 'выполнения запроса.');
  app.emit(prefix + ' метрик');
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 1);
  assert.equal(JSON.parse(app.requests[0].request.text).phrase, prefix + ' метрик');
  assert.equal(app.chat().messages.length, 0);
});

test('ambiguous, numerical or non-personal matches never become instant completions', async t => {
  const prefix = 'Мы обычно начинаем встречу с';
  for (const [first, second, fields] of [
    ['обзора изменений.', 'новых задач.', {}],
    ['обзора изменений.', 'обзора изменений.', { source: 'Computer' }],
    ['обзора изменений.', 'обзора изменений.', { duringVoicePlayback: true }],
    ['бюджета 120 тысяч.', 'бюджета 120 тысяч.', {}],
  ]) {
    const app = speaking(t);
    await app.enable();
    app.speak(prefix + ' ' + first, { source: 'Me' });
    app.speak(prefix + ' ' + second, { source: 'Me', ...fields });
    app.emit(prefix);
    assert.equal(app.hint(), '');
    assert.equal(app.requests.length, 1);
  }
});

test('question context is opt-in, limited to the last question and cleared when disabled', async t => {
  assert.equal(restorePreferences({ speechCompletionQuestion: 'true' }).speechCompletionQuestion, false);
  assert.equal(restorePreferences({ speechCompletionQuestion: true }).speechCompletionQuestion, true);
  const app = speaking(t);
  await app.enable();
  app.speak('Назовите адрес офиса?', { at: 1 });
  app.speak('Это другой вопрос. Чем отличается процесс', { at: 15, duration: 1, speaker: 2 });
  app.speak('от потока?', { at: 17, duration: 1, speaker: 2 });
  await app.action('widget-preferences', { speechCompletionQuestion: true });
  app.emit('Если совсем коротко, то');
  const { request } = app.requests[0];
  const data = JSON.parse(request.text);
  assert.equal(data.question, 'Чем отличается процесс от потока?');
  assert.deepEqual(data.examples, []);
  assert.ok(!request.text.includes('другой вопрос'));
  assert.ok(!request.text.includes('адрес офиса'));
  await app.action('widget-preferences', { speechCompletionQuestion: false });
  assert.equal(request.signal.aborted, true);
  request.onDelta(ending);
  assert.equal(app.hint(), '');
});

test('old questions, different topics and audio from playback are excluded even when question context is on', async t => {
  for (const other of [
    [{ text: 'Как устроен индекс?', at: -100 }],
    [{ text: 'Как устроен индекс?', at: 10 }, { text: 'Вернёмся к срокам проекта.', at: 18 }],
    [{ text: 'Как устроен индекс?', at: 18, duringVoicePlayback: true }],
    [{ text: 'Как устроен индекс?', at: 21 }],
  ]) {
    const app = speaking(t);
    await app.action('widget-preferences', { speechCompletion: true, speechCompletionQuestion: true });
    for (const { text, ...fields } of other) app.speak(text, fields);
    app.emit('Если совсем коротко, то');
    assert.equal(JSON.parse(app.requests[0].request.text).question, undefined);
  }
});

test('the same suggestion survives hesitation, a repeated word and a clipped first word, but not negation', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit(start + ' пото');
  app.requests[0].resolve(ending);
  await settle();
  assert.equal(app.hint(), ending);
  app.emit(start + ' потоки');
  assert.equal(app.hint(), 'одного процесса разделяют общее адресное пространство.');
  app.emit(start + ' потоки эээ потоки одного');
  assert.equal(app.hint(), 'процесса разделяют общее адресное пространство.');
  app.emit(start + ' потоки одного процесса не');
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 1);
});

test('finishing a clipped word reuses the pending request if the predicted word matches', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit(start + ' пото');
  app.emit(start + ' потоки одного');
  assert.equal(app.requests[0].request.signal.aborted, false);
  app.requests[0].resolve(ending);
  await settle();
  assert.equal(app.hint(), 'процесса разделяют общее адресное пространство.');
});

test('a correction after a hesitation preserves the meaning of short words and never invents agreement', () => {
  const prefix = speechPrefix('Мы решили что');
  assert.equal(remainingContinuation(prefix, speechPrefix('Мы решили что не будем'), 'будем выпускать обновление.'), undefined);
  assert.equal(remainingContinuation(prefix, speechPrefix('Мы решили что я'), 'мы изменим настройки.'), undefined);
  assert.equal(remainingContinuation(prefix, speechPrefix('Мы решили что эм будем'), 'будем выпускать обновление.'), 'выпускать обновление.');
  assert.equal(cleanContinuation(prefix, 'Вот возможное продолжение: всё исправим.'), '');
  assert.equal(cleanContinuation(prefix, 'As an AI, I would recommend this.'), '');
});

test('late recognition of the preceding question refreshes the pending hint only with permission', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  for (const enabled of [false, true]) {
    const app = speaking(t);
    await app.action('widget-preferences', { speechCompletion: true, speechCompletionQuestion: enabled });
    app.emit('Если совсем коротко, то');
    app.emit('Для чего нужен индекс?', { source: 'Computer', at: 17, superseded: true }, 'transcript');
    t.mock.timers.tick(650);
    assert.equal(app.requests[0].request.signal.aborted, enabled);
    assert.equal(app.requests.length, enabled ? 2 : 1);
    const latest = app.requests.at(-1);
    assert.equal(JSON.parse(latest.request.text).question, enabled ? 'Для чего нужен индекс?' : undefined);
    latest.resolve('он ускоряет поиск данных.');
    await settle();
    app.emit('Кстати, а почему?', { source: 'Computer', at: 19, superseded: true }, 'transcript');
    assert.equal(app.hint(), 'он ускоряет поиск данных.');
  }
});

test('a current question takes priority over an old stock answer and preview mode blocks both', async t => {
  const app = speaking(t);
  await app.action('widget-preferences', { speechCompletion: true, speechCompletionQuestion: true });
  const prefix = 'Я обычно начинаю с проверки';
  for (const at of [1, 5]) app.speak(prefix + ' плана выполнения запроса.', { source: 'Me', at });
  app.speak('Как вы проверяете интерфейс?', { at: 12 });
  app.emit(prefix);
  assert.equal(app.hint(), '');
  assert.equal(JSON.parse(app.requests[0].request.text).question, 'Как вы проверяете интерфейс?');
  await app.action('preferences', { previewRequests: true });
  app.emit(prefix);
  assert.equal(app.requests[0].request.signal.aborted, true);
  assert.equal(app.requests.length, 1);
  assert.equal(app.hint(), '');
});

const absolute = 'Поиск в хеш-таблице всегда выполняется за O(1)';
const clarification = 'Точнее, в среднем. В худшем случае из-за коллизий — O(n).';

test('a clear overstatement gets a local correction before an old completion, even when that completion matches', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit('Поиск в хеш-таблице всегда');
  const old = app.requests[0];
  old.request.onDelta('выполняется за O(1).');
  app.emit(absolute + '…');
  assert.equal(app.hint(), clarification);
  assert.equal(app.snapshot().speechRepair, true);
  assert.equal(old.request.signal.aborted, true);
  old.resolve('выполняется за O(1).');
  await settle();
  assert.equal(app.hint(), clarification);
  app.emit(absolute + '.', {}, 'transcript');
  app.emit('Точнее', { at: 23 });
  assert.equal(app.hint(), 'в среднем. В худшем случае из-за коллизий — O(n).');
  assert.equal(app.snapshot().speechRepair, false);
  app.emit('Точнее, в среднем', { at: 23 });
  assert.equal(app.hint(), 'В худшем случае из-за коллизий — O(n).');
  app.emit(clarification, { at: 23 }, 'transcript');
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 1);
  assert.deepEqual(Array.from(app.chat().transcript, line => line.text), [absolute + '.', clarification]);
  assert.equal(app.chat().messages.length, 0);
});

test('local repairs understand spoken notation and yield to a revised transcript or question mark', async t => {
  for (const phrase of [
    'Поиск в хэш таблице всегда выполняется за о от единицы',
    'в хештаблице поиск всегда работает за константное время',
    'Поиск по ключу в хеш-таблице всегда за о один',
    'Hash table lookup is always O(1)',
  ]) {
    const app = speaking(t);
    await app.enable();
    app.emit(phrase);
    assert.match(app.hint(), /^(?:Точнее, в среднем|More precisely, on average)\..+O\(n\)\.$/u);
    app.emit(phrase + '?', {}, 'transcript');
    assert.equal(app.hint(), '');
    assert.equal(app.requests.length, 0);
  }
  const app = speaking(t);
  await app.enable();
  app.emit(absolute);
  app.emit(absolute.replace('всегда', 'не всегда'));
  assert.equal(app.hint(), '');
});

test('repairs ignore attributed speech, questions, hypotheticals, and an existing self-correction', async t => {
  for (const phrase of [
    'Он сказал что ' + absolute, '«' + absolute + '»', 'Правда ли что ' + absolute,
    'Предположим что ' + absolute, absolute + ', точнее, в среднем',
    'I mean, hash table lookup is always O(1)',
  ]) {
    const app = speaking(t);
    await app.enable();
    app.emit(phrase);
    assert.equal(app.hint(), '', phrase);
    app.requests[0].resolve('FIX: Точнее, только в среднем.');
    await settle();
    assert.equal(app.hint(), '', phrase);
  }
});

test('one model call can repair an unrelated subject without showing tags, partial facts or extra sentences', async t => {
  const app = speaking(t);
  await app.enable();
  const phrase = 'Вода всегда кипит при ста градусах.';
  app.emit(phrase, {}, 'transcript');
  const { request, resolve } = app.requests[0];
  assert.match(request.instructions, /FIX:/);
  assert.deepEqual(JSON.parse(request.text), { phrase, examples: [] });
  request.onDelta('FI');
  request.onDelta('X: Точнее, при ');
  assert.equal(app.hint(), '');
  request.onDelta('нормальном давлении.');
  const first = 'Точнее, при нормальном давлении.';
  assert.equal(app.hint(), first);
  request.onDelta(' В горах температура ');
  assert.equal(app.hint(), first);
  const two = first + ' В горах температура кипения ниже.';
  resolve('FIX: ' + two + ' Третье предложение.');
  await settle();
  assert.equal(app.hint(), two);
  assert.equal(app.snapshot().speechRepair, true);
  assert.equal(app.requests.length, 1);
  assert.deepEqual(Array.from(app.chat().transcript, line => line.text), [phrase]);
  assert.equal(app.chat().messages.length, 0);
  app.emit('Я имел в виду давление на уровне моря', { at: 22 });
  assert.equal(app.hint(), '');
});

test('a delayed correction cannot override a speaker who already fixed the claim', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit('Столица Австралии — Сидней');
  app.emit('Столица Австралии — Сидней, вернее Канберра');
  app.requests[0].resolve('FIX: Точнее, Канберра.');
  await settle();
  assert.equal(app.hint(), '');
});

test('corrections share the existing privacy and cancellation rules and can be disabled independently', async t => {
  assert.equal(restorePreferences({}).speechCompletionRepair, true);
  assert.equal(restorePreferences({ speechCompletionRepair: false }).speechCompletionRepair, false);
  const app = speaking(t);
  app.emit(absolute);
  assert.equal(app.hint(), '');
  await app.enable();
  for (const fields of [{ source: 'Computer' }, { duringVoicePlayback: true }, { sessionId: 'old' }, { superseded: true }]) app.emit(absolute, fields);
  assert.equal(app.hint(), '');
  await app.action('preferences', { previewRequests: true });
  app.emit(absolute);
  assert.equal(app.hint(), '');
  await app.action('preferences', { previewRequests: false });
  app.emit(absolute);
  assert.equal(app.hint(), clarification);
  app.audio.emit('speech', true, 'Computer');
  assert.equal(app.hint(), '');
  app.emit('Столица Австралии — Сидней');
  const old = app.requests[0];
  await app.action('widget-preferences', { speechCompletionRepair: false });
  assert.equal(old.request.signal.aborted, true);
  old.resolve('FIX: Точнее, Канберра.');
  await settle();
  app.emit(absolute);
  assert.equal(app.hint(), '');
});

test('switching off repair retains ordinary autocomplete with its previous instructions', async t => {
  const app = speaking(t);
  await app.action('widget-preferences', { speechCompletion: true, speechCompletionRepair: false });
  app.emit(absolute);
  assert.equal(app.hint(), '');
  const { request, resolve } = app.requests[0];
  assert.doesNotMatch(request.instructions, /FIX:/);
  resolve('для этой реализации.');
  await settle();
  assert.equal(app.hint(), 'для этой реализации.');
});

test('auto-reply waits for the correction and sends only the words actually spoken', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t, { preserveTimers: true });
  await app.action('widget-preferences', { speechCompletion: true, autoReply: true });
  app.emit(absolute, {}, 'transcript');
  assert.equal(app.hint(), clarification);
  t.mock.timers.tick(5900);
  await settle();
  assert.equal(app.calls.length, 0);
  t.mock.timers.tick(3500);
  await settle();
  assert.equal(app.calls.length, 1);
  assert.ok(app.calls[0].text.includes(absolute));
  assert.doesNotMatch(app.calls[0].text, /Точнее|коллизий/);
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 0);
  app.complete();
});

test('reading a formula aloud keeps its notation intact until the last syllable', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit(absolute);
  const spoken = absolute + ' Точнее в среднем в худшем случае из за коллизий о';
  app.emit(spoken);
  assert.equal(app.hint(), 'O(n).');
  app.emit(spoken + ' от');
  assert.equal(app.hint(), 'O(n).');
  app.emit(spoken + ' от эн');
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 0);
});

test('a malformed or redundant repair is never read out as a partial fact', async t => {
  for (const result of ['FIX', 'FIX: Точнее,', 'FIX: Точнее, Сидней.', 'FIX: Точнее, O(n', 'FIX: Точнее, ' + 'слово '.repeat(20)]) {
    const app = speaking(t);
    await app.enable();
    app.emit('Столица Австралии — Сидней');
    const { request, resolve } = app.requests[0];
    request.onDelta(result + ' ');
    assert.equal(app.hint(), '');
    resolve(result);
    await settle();
    assert.equal(app.hint(), '');
  }
});

const mistakenCity = 'Столица Австралии — Сидней';
const cityFix = 'FIX: Точнее, Канберра.';

test('when the speaker asks to self-correct, suggest only the missing words and keep the original speech', async t => {
  for (const cue of ['ой, точнее', 'нет, вернее', 'поправлюсь', 'я оговорилась', 'я имел в виду']) {
    const app = speaking(t);
    await app.enable();
    const speech = mistakenCity + ', ' + cue + '…';
    app.emit(speech, {}, 'transcript');
    const { request, resolve } = app.requests[0];
    assert.deepEqual(JSON.parse(request.text), { phrase: mistakenCity, repairOnly: true, examples: [] });
    request.onDelta('FIX: Точнее, ');
    assert.equal(app.hint(), '');
    resolve(cityFix);
    await settle();
    assert.equal(app.hint(), 'Канберра.');
    assert.equal(app.snapshot().speechRepair, false);
    assert.equal(app.chat().transcript[0].text, speech);
    assert.equal(app.chat().messages.length, 0);
  }
});

test('a late repair survives a differently worded cue, then follows spoken details across streaming sentences', async t => {
  const app = speaking(t);
  await app.enable();
  const speech = 'Вода всегда кипит при ста градусах';
  app.emit(speech);
  const { request, resolve } = app.requests[0];
  app.emit(speech + ', ой, вернее', {}, 'transcript');
  assert.equal(request.signal.aborted, false);
  request.onDelta('FIX: Точнее, при нормальном давлении.');
  assert.equal(app.hint(), 'при нормальном давлении.');
  app.emit('при нормальном', { at: 22 });
  assert.equal(app.hint(), 'давлении.');
  request.onDelta(' В горах температура кипения ниже.');
  assert.equal(app.hint(), 'давлении. В горах температура кипения ниже.');
  resolve('FIX: Точнее, при нормальном давлении. В горах температура кипения ниже.');
  await settle();
  assert.equal(app.hint(), 'давлении. В горах температура кипения ниже.');
  assert.equal(app.requests.length, 1);
});

test('a new cue preempts a guess for an incomplete assertion and does not accept a generic continuation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.enable();
  app.emit('Столица Австралии');
  app.emit(mistakenCity + ', поправлюсь');
  assert.equal(app.requests[0].request.signal.aborted, true);
  t.mock.timers.tick(600);
  assert.equal(JSON.parse(app.requests[1].request.text).phrase, mistakenCity);
  app.requests[0].resolve('это Канберра.');
  app.requests[1].resolve('большой город.');
  await settle();
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 2);
});

test('a short pause followed by a cue can reopen the final claim even after NONE, within this mic turn only', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  for (const boundary of ['same', 'long gap', 'other speaker', 'new chat', 'preview']) {
    const app = speaking(t);
    await app.enable();
    app.emit(mistakenCity);
    app.emit(mistakenCity + '.', { duration: 2 }, 'transcript');
    app.requests[0].resolve('NONE');
    await settle();
    t.mock.timers.tick(800);
    if (boundary === 'other speaker') app.audio.emit('speech', true, 'Computer');
    if (boundary === 'new chat') app.run('newSession(); update()');
    if (boundary === 'preview') await app.action('preferences', { previewRequests: true });
    app.audio.emit('speech', true, 'Me');
    const at = boundary === 'long gap' ? 30 : 23;
    app.emit('ой', { at });
    app.emit('ой, вернее', { at }, 'transcript');
    if (boundary !== 'same') {
      assert.equal(app.requests.length, 1, boundary);
      assert.equal(app.hint(), '');
      continue;
    }
    const { request, resolve } = app.requests[1];
    assert.equal(JSON.parse(request.text).repairOnly, true);
    assert.match(JSON.parse(request.text).phrase, /Сидней/u);
    resolve(cityFix);
    await settle();
    assert.equal(app.hint(), 'Канберра.');
  }
});

test('a trailing explicit cue reserves a bounded pause even with no correction, then releases auto-reply once', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t, { preserveTimers: true });
  await app.action('widget-preferences', { speechCompletion: true, autoReply: true });
  app.emit(mistakenCity + ' ой точнее', {}, 'transcript');
  app.requests[0].resolve('NONE');
  await settle();
  t.mock.timers.tick(5900);
  await settle();
  assert.equal(app.calls.length, 0);
  t.mock.timers.tick(200);
  await settle();
  assert.equal(app.calls.length, 1);
  assert.match(app.calls[0].text, /Сидней ой точнее/u);
  app.complete();
});

test('read a correction with no lead-in and pronounce acronyms in different ASR spellings', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit(absolute);
  app.emit(absolute + ' в среднем');
  assert.equal(app.hint(), 'В худшем случае из-за коллизий — O(n).');
  app.emit('Стек — FIFO');
  assert.equal(app.hint(), 'Точнее, LIFO. Последний вошёл, первый вышел.');
  app.emit('Стек — FIFO, ой, вернее');
  assert.equal(app.hint(), 'LIFO. Последний вошёл, первый вышел.');
  app.emit('Стек — FIFO, ой, вернее, ли фо');
  assert.equal(app.hint(), 'Последний вошёл, первый вышел.');
  app.emit('Очередь работает по принципу ли фо');
  assert.equal(app.hint(), 'Точнее, FIFO. Первый вошёл, первый вышел.');
  app.emit('A stack uses FIFO, I mean');
  assert.equal(app.hint(), 'LIFO. Last in, first out.');
  assert.equal(app.requests.length, 0);
});

test('local shortcuts ignore questions, quotes, qualified, negated or already corrected claims', async t => {
  for (const phrase of ['Стек работает по принципу LIFO', 'Стек не использует FIFO', 'Стек использует FIFO?',
    '«Стек использует FIFO», вернее', 'Стек использует FIFO? Вернее…', 'Стек работает по принципу FIFO, точнее LIFO.',
    'A priority queue uses LIFO', 'If a stack uses FIFO', 'A queue uses FIFO']) {
    const app = speaking(t);
    await app.enable();
    app.emit(phrase);
    assert.equal(app.hint(), '', phrase);
    app.requests[0]?.resolve('NONE');
    await settle();
  }
});

test('personal corrections remain local within this chat and lose priority on changed speech', async t => {
  const app = speaking(t);
  await app.enable();
  app.speak(mistakenCity + ', точнее, Канберра.', { source: 'Me', at: 1 });
  app.emit(mistakenCity + ', вернее');
  assert.equal(app.hint(), 'Канберра.');
  assert.equal(app.requests.length, 0);
  app.emit(mistakenCity + ', вернее, город на побережье');
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 1);
  app.run('newSession(); update()');
  app.emit(mistakenCity);
  assert.equal(app.hint(), '');
});

test('a truncated second sentence never erases a valid first repair, incomplete first clauses stay hidden', async t => {
  for (const [result, expected] of [['Точнее, это зависит от', ''], ['Точнее, Канберра. Сидней находится в', 'Точнее, Канберра.'],
    ['Точнее, Канберра. В скобках (город) (столица', 'Точнее, Канберра.']]) {
    const app = speaking(t);
    await app.enable();
    app.emit(mistakenCity);
    const { request, resolve } = app.requests[0];
    if (expected) request.onDelta('FIX: Точнее, Канберра.');
    resolve('FIX: ' + result);
    await settle();
    assert.equal(app.hint(), expected);
  }
});

test('a completed assertion accepts a correction but blocks unsolicited follow-up explanations', async t => {
  for (const [phrase, result, expected] of [
    ['Стек работает по принципу LIFO.', 'То есть последний вошёл и первым вышел.', ''],
    [mistakenCity + '.', 'FIX: Точнее, столица Австралии — Канберра.', 'Точнее, Канберра.'],
    ['The capital of Canada is Toronto, I mean', 'FIX: More precisely, the capital of Canada is Ottawa.', 'Ottawa.'],
    ['Для проверки я бы.', 'начал с метрик.', 'начал с метрик.'],
  ]) {
    const app = speaking(t);
    await app.enable();
    app.emit(phrase, {}, 'transcript');
    app.requests[0].resolve(result);
    await settle();
    assert.equal(app.hint(), expected);
  }
});

test('preview and final ASR of the same cue keep the original pending check until a result arrives', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit(mistakenCity);
  const old = app.requests[0];
  app.emit(mistakenCity + ' ой вернее');
  app.emit(mistakenCity + ', ой, вернее…', {}, 'transcript');
  assert.equal(old.request.signal.aborted, false);
  old.resolve(cityFix);
  await settle();
  assert.equal(app.hint(), 'Канберра.');
  assert.equal(app.requests.length, 1);
});

test('turning corrections off keeps original settings and skips personal, local and explicit repair paths', async t => {
  const app = speaking(t);
  await app.action('widget-preferences', { speechCompletion: true, speechCompletionRepair: false });
  const phrase = 'Я обычно использую структуру стек';
  for (const at of [1, 5]) app.speak(phrase + ', точнее обычную очередь.', { source: 'Me', at });
  app.emit(phrase);
  assert.equal(app.hint(), '');
  assert.equal(app.requests.length, 1);
  assert.doesNotMatch(app.requests[0].request.instructions, /repairOnly/u);
  app.emit('Стек работает по принципу FIFO, точнее');
  assert.equal(app.hint(), '');
});

test('contextual acronym recovery follows recognition prefixes and leaves the transcript unchanged', async t => {
  const app = speaking(t);
  await app.enable();
  const a = 'Стек работает по принципу ФИФА';
  app.emit(a);
  assert.match(app.hint(), /LIFO/);
  for (const word of ['Ой', 'Ой вер', 'Ой верни', 'ой, вернее', 'ой, вернее, ли', 'ой, вернее ли ф']) {
    app.emit(a + ' ' + word);
    assert.equal(app.hint(), 'LIFO. Последний вошёл, первый вышел.', word);
  }
  app.emit(a + ', ой, вернее, Лифа', {}, 'transcript');
  assert.equal(app.hint(), 'Последний вошёл, первый вышел.');
  assert.equal(app.chat().transcript[0].text, a + ', ой, вернее, Лифа');
  assert.equal(app.requests.length, 0);
  app.emit('Чемпионат мира под эгидой ФИФА');
  assert.equal(app.hint(), '');
});

test('hold a signed quantity together across unit and decimal boundaries', async t => {
  const app = speaking(t);
  await app.enable();
  const phrase = 'Температура в морозильнике около 18°';
  app.emit(phrase);
  app.requests[0].resolve('FIX: Точнее, около −18 °C.');
  await settle();
  for (const tail of ['около', 'около ми', 'около минус', 'около минус 18']) {
    app.emit(phrase + ', точнее, ' + tail);
    assert.equal(app.hint(), '−18 °C.');
  }
  app.emit(phrase + ', точнее, около минус 18°', {}, 'transcript');
  assert.equal(app.hint(), '');
  const prefix = speechPrefix('Мы получили значение');
  for (const value of ['-18 °C.', '−18 °C.', '+18 °C.', '9.81 м/с².']) {
    assert.equal(cleanContinuation(prefix, value), value);
    assert.equal(remainingContinuation(prefix, speechPrefix(prefix.text + ' около'), 'около ' + value), value);
  }
  assert.equal(remainingContinuation(prefix, speechPrefix(prefix.text + ' около 9'), 'около 9.81 м/с².'), '9.81 м/с².');
});

test('a trailing dot in a decimal does not flash a rounded value', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit('Ускорение свободного падения составляет десять метров в секунду в квадрате');
  const {request} = app.requests[0];
  request.onDelta('FIX: Точнее, около 9.');
  assert.equal(app.hint(), '');
  request.onDelta('81 ');
  assert.equal(app.hint(), '');
  request.onDelta('м/с².');
  assert.equal(app.hint(), 'Точнее, около 9.81 м/с².');
});

test('an explicit term cue requests only a term for the speaker’s description', async t => {
  const app = speaking(t);
  await app.enable();
  app.speak('Личные сведения из другой реплики', {source:'Me', at:5});
  const phrase = 'Когда функция вызывает саму себя, как это называется?';
  app.emit(phrase, {}, 'transcript');
  assert.equal(app.requests.length, 1);
  const {request,resolve} = app.requests[0];
  assert.deepEqual(JSON.parse(request.text), { phrase:'Когда функция вызывает саму себя' });
  request.onDelta('Рекур');
  assert.equal(app.hint(), '');
  resolve('Рекурсия.');
  await settle();
  assert.equal(app.hint(), 'Рекурсия');
  assert.equal(app.chat().transcript.at(-1).text, phrase);
  assert.equal(app.chat().messages.length, 0);
});

test('thin descriptions, ambiguous results and preview mode stay silent', async t => {
  const app = speaking(t);
  await app.enable();
  app.emit('Когда клетки делятся, как это называется?');
  app.emit('А это, как его, забыл слово');
  assert.equal(app.requests.length, 0);
  const phrase = 'Когда функция вызывает саму себя, как это называется?';
  await app.action('preferences',{previewRequests:true});
  app.emit(phrase);
  assert.equal(app.requests.length, 0);
  await app.action('preferences',{previewRequests:false});
  app.emit(phrase);
  app.requests[0].resolve('Рекурсия или итерация');
  await settle();
  assert.equal(app.hint(), '');
});

test('a late final period switches to the missing example and never sends it as speech', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.action('widget-preferences', { speechCompletion: true, speechCompletionQuestion: true });
  const question = 'Чем отличается стек от очереди? Приведите пример.';
  app.speak(question, { at: 15 });
  const speech = 'Стек возвращает последний элемент, а очередь первый';
  app.emit(speech);
  const old = app.requests[0];
  assert.equal(JSON.parse(old.request.text).direction, undefined);
  app.emit(speech + '.', {}, 'transcript');
  assert.ok(old.request.signal.aborted);
  old.resolve('Устаревший текст');
  t.mock.timers.tick(250);
  const next = app.requests[1];
  const data = JSON.parse(next.request.text);
  assert.equal(data.question, question);
  assert.deepEqual(data.direction, { kind: 'example' });
  next.request.onDelta('Например, стек ');
  assert.equal(app.hint(), '');
  next.resolve('Например, стек вызовов и очередь задач.');
  await settle();
  assert.equal(app.hint(), 'Например, стек вызовов и очередь задач.');
  app.emit('К примеру, стек вызовов', { at: 23 });
  assert.equal(app.hint(), 'и очередь задач.');
  app.emit('К примеру, стек вызовов и очередь задач.', { at: 23 }, 'transcript');
  assert.equal(app.hint(), '');
  t.mock.timers.tick(1000);
  assert.equal(app.requests.length, 2);
  assert.equal(app.chat().messages.length, 0);
  assert.equal(app.chat().transcript.at(-1).text, 'К примеру, стек вызовов и очередь задач.');
});

test('missing parts require question opt-in and stop when the speaker supplies an example', async t => {
  for (const enabled of [false, true]) {
    const app = speaking(t);
    await app.action('widget-preferences', { speechCompletion: true, speechCompletionQuestion: enabled });
    app.speak('Чем отличается стек от очереди и приведите пример?', { at: 13 });
    const statement = 'Стек возвращает последний элемент, а очередь первый.';
    app.emit(statement);
    const first = app.requests[0];
    const data = JSON.parse(first.request.text);
    assert.equal(data.direction?.kind, enabled ? 'example' : undefined);
    assert.equal(!!data.question, enabled);
    if (enabled) app.emit(statement + ' Например, я возьму стопку тарелок.', {}, 'transcript');
    first.resolve('Например, стек вызовов и очередь задач.');
    await settle();
    assert.equal(app.hint(), '');
  }
});

test('a short closing cue uses the preceding answer, never crosses a speaker change', async t => {
  for (const source of ['Me', 'Computer']) {
    const app = speaking(t);
    await app.enable();
    const previous = 'На каждом шаге мы исключаем половину вариантов.';
    app.speak(previous, { at: 16, duration: 3, source });
    app.emit('Итак…');
    if (source === 'Computer') {
      assert.equal(app.requests.length, 0);
      continue;
    }
    const input = JSON.parse(app.requests[0].request.text);
    assert.deepEqual(input.direction, { kind: 'conclusion', previous });
    assert.deepEqual(input.examples, []);
    app.requests[0].resolve('число шагов растёт логарифмически.');
    await settle();
    assert.equal(app.hint(), 'число шагов растёт логарифмически.');
    app.emit('Итак, число шагов');
    assert.equal(app.hint(), 'растёт логарифмически.');
  }
});

test('a conflicting statement is verified once and never accepted as a plain continuation', async t => {
  const previous = 'Потоки одного процесса разделяют адресное пространство.';
  const phrase = 'Потоки одного процесса не разделяют адресное пространство.';
  for (const result of ['NONE', 'Просто повторите ответ.', 'FIX: Точнее, у них общее адресное пространство.']) {
    const app = speaking(t);
    await app.enable();
    app.speak(previous, { at: 17, duration: 2, source: 'Me' });
    app.emit(phrase, {}, 'transcript');
    const req = app.requests[0];
    assert.deepEqual(JSON.parse(req.request.text), { phrase, direction: { kind: 'contradiction', previous } });
    req.resolve(result);
    await settle();
    assert.equal(app.hint(), result.startsWith('FIX:') ? result.slice(5) : '');
    assert.equal(app.requests.length, 1);
  }
});

test('a recall cue can follow NONE over a breath even when the description begins with when', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.enable();
  app.emit('Когда функция вызывает саму себя.', { duration: 2 }, 'transcript');
  app.requests[0].resolve('NONE');
  await settle();
  app.audio.emit('speech', true, 'Me');
  app.emit('Я забыл', { at: 23 });
  app.emit('Я забыл, как это называется?', { at: 23 }, 'transcript');
  t.mock.timers.tick(250);
  assert.deepEqual(JSON.parse(app.requests[1].request.text), { phrase: 'Когда функция вызывает саму себя' });
  app.requests[1].resolve('Рекурсия');
  await settle();
  assert.equal(app.hint(), 'Рекурсия');
  app.emit('Рекурсия.', { at: 25 }, 'transcript');
  assert.equal(app.hint(), '');
});

test('a pause in captured speech prioritizes the latest phrase once, without waiting for the older guess', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.enable();
  app.emit('Основное отличие', { speechEndedAt: 20.7 });
  const statement = 'Основное отличие процесса от потока';
  app.emit(statement, { speechEndedAt: 21.6 });
  app.emit(statement, { speechEndedAt: 21.9 });
  assert.ok(!app.requests[0].request.signal.aborted);
  app.emit(statement, { speechEndedAt: 22.65 });
  assert.ok(app.requests[0].request.signal.aborted);
  t.mock.timers.tick(210);
  const next = app.requests[1];
  assert.equal(JSON.parse(next.request.text).hesitation, true);
  assert.equal(JSON.parse(next.request.text).phrase, statement);
  next.resolve('в изоляции адресного пространства.');
  await settle();
  for (const end of [23, 24]) app.emit(statement + ', эээ', { speechEndedAt: end });
  assert.equal(app.hint(), 'в изоляции адресного пространства.');
  t.mock.timers.tick(1200);
  assert.equal(app.requests.length, 2);
});

test('fillers and repeated words yield a shorter prompt without rewriting the transcript', async t => {
  for (const tail of [', эээ…', ' производительности']) {
    const app = speaking(t);
    await app.enable();
    const statement = 'Для проверки производительности';
    app.emit(statement + tail, {}, 'transcript');
    const data = JSON.parse(app.requests[0].request.text);
    assert.equal(data.hesitation, true);
    assert.equal(data.phrase, statement);
    assert.equal(app.chat().transcript[0].text, statement + tail);
  }
});

test('a final unpunctuated answer can cover part of the question but a preview cannot', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t);
  await app.action('widget-preferences', { speechCompletion: true, speechCompletionQuestion: true });
  app.speak('Чем отличается стек от очереди и приведите пример?', { at: 10 });
  const statement = 'Стек возвращает последний элемент а очередь первый';
  app.emit(statement);
  assert.equal(JSON.parse(app.requests[0].request.text).direction, undefined);
  app.emit(statement, {}, 'transcript');
  t.mock.timers.tick(250);
  assert.equal(JSON.parse(app.requests[1].request.text).direction.kind, 'example');
});

test('a private previous utterance cannot reappear through the closing prompt', async t => {
  const app = speaking(t);
  await app.enable();
  app.speak('Мой пароль условная фраза.', { source: 'Me', at: 17, duration: 2 });
  app.emit('Итак…');
  assert.equal(app.requests.length, 0);
  app.emit('Я бы выделил следующие пункты');
  assert.ok(!app.requests[0].request.text.includes('пароль'));
});

test('an explicit closing cue leaves reading time even if no takeaway is available', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const app = speaking(t, { preserveTimers: true });
  await app.action('widget-preferences', { speechCompletion: true, autoReply: true });
  app.speak('Потоки одного процесса используют общую память.', { source: 'Me', at: 17, duration: 2 });
  app.emit('Подводя итог.', {}, 'transcript');
  app.requests[0].resolve('NONE');
  await settle();
  t.mock.timers.tick(5700);
  await settle();
  assert.equal(app.calls.length, 0);
  t.mock.timers.tick(500);
  await settle();
  assert.equal(app.calls.length, 1);
});
