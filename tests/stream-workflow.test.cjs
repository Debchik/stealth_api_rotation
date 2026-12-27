const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const scenario = require('./helpers/app-scenario.cjs');

// The harness advances the coalescing timer on the next timer tick.
async function frames(app) {
  await wait(5);
  return app.events.splice(0).filter(([channel]) => channel === 'state' || channel === 'answer-delta');
}

async function nextFrame(app, expected) {
  const events = await frames(app);
  assert.deepEqual(events.map(([channel]) => channel), [expected]);
  return structuredClone(events[0][1]);
}

test('stream batches contain only the new text even with a long transcript, and completion supersedes queued text', async () => {
  const app = scenario();
  for (let i = 0; i < 600; i++) app.speak('Private meeting content ' + i);
  await app.send({ text: 'Question' });
  const start = await nextFrame(app, 'state');
  assert.equal(start.session.messages.at(-1).state, 'working');
  app.codex.emit('delta', 'First 🗂');
  const first = await nextFrame(app, 'state');
  const answer = first.session.messages.at(-1);
  assert.equal(answer.text, 'First 🗂');
  assert.ok(answer.streamId);
  assert.equal(first.paint.complete, false);

  app.codex.emit('delta', ' and');
  app.codex.emit('delta', ' second');
  const batch = await nextFrame(app, 'answer-delta');
  assert.deepEqual(batch, { sessionId: first.session.id, streamId: answer.streamId, index: 1,
    list: 'messages', offset: answer.text.length, chunk: ' and second' });

  app.codex.emit('delta', '!');
  app.complete();
  const end = await nextFrame(app, 'state');
  const final = end.session.messages.at(-1);
  assert.equal(final.text, 'First 🗂 and second!');
  assert.equal(final.state, 'completed');
  assert.equal(end.paint.complete, true);
  assert.equal(final.streamId, undefined);
  assert.equal(app.chat().messages.at(-1).streamId, undefined);
});

test('only intermediate chunks wait for a 50 ms batch, and completion publishes the full tail once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = scenario({ preserveTimers: true });
  const packets = () => app.events.splice(0).filter(([channel]) => ['state', 'answer-delta'].includes(channel));
  await app.send('Question');
  app.codex.emit('delta', 'First');
  t.mock.timers.tick(25);
  assert.equal(packets()[0][1].session.messages.at(-1).text, 'First');
  app.codex.emit('delta', ' and');
  t.mock.timers.tick(25);
  assert.deepEqual(packets(), []);
  app.codex.emit('delta', ' second');
  t.mock.timers.tick(25);
  assert.deepEqual(packets().map(([channel, payload]) => [channel, payload.chunk]), [['answer-delta', ' and second']]);
  app.codex.emit('delta', '!');
  app.complete();
  t.mock.timers.tick(25);
  assert.deepEqual(packets().map(([channel, payload]) => [channel, payload.session.messages.at(-1).text]),
    [['state', 'First and second!']]);
  t.mock.timers.tick(50);
  assert.deepEqual(packets(), []);
});

test('first meaningful text after a whitespace-only frame still requests a paint measurement', async () => {
  const app = scenario();
  await app.send({ text: 'Question' });
  app.codex.emit('delta', ' ');
  const blank = await nextFrame(app, 'state');
  assert.equal(blank.paint, undefined);
  app.codex.emit('delta', 'Visible text');
  const visible = await nextFrame(app, 'state');
  assert.equal(visible.paint.complete, false);
  assert.equal(visible.session.messages[visible.paint.index].text.trim(), 'Visible text');
  app.complete();
});

test('a concurrent setting update folds pending text into a full state, and subsequent chunks start at its boundary', async () => {
  const app = scenario();
  await app.send({ text: 'Question' });
  app.codex.emit('delta', 'A');
  await nextFrame(app, 'state');
  app.codex.emit('delta', 'B');
  await app.action('widget-preferences', { answerFontSize: 20 });
  const changed = await nextFrame(app, 'state');
  assert.equal(changed.preferences.answerFontSize, 20);
  assert.equal(changed.session.messages.at(-1).text, 'AB');
  app.codex.emit('delta', 'C');
  const chunk = await nextFrame(app, 'answer-delta');
  assert.equal(chunk.offset, 2);
  assert.equal(chunk.chunk, 'C');
  app.complete({ status: 'interrupted' });
  assert.equal((await nextFrame(app, 'state')).session.messages.at(-1).state, 'interrupted');
});

test('explanations stream to the transcript only and unpublished notes never reach the renderer', async () => {
  const app = scenario();
  app.speak('Could you explain?', { id: 'one' });
  const sessionId = app.chat().id;
  await app.action('explain-transcript', { sessionId, transcriptEntries: ['one'] });
  app.codex.emit('delta', 'One');
  const first = await nextFrame(app, 'state');
  assert.equal(first.session.messages.length, 0);
  app.codex.emit('delta', ' two');
  assert.deepEqual(await nextFrame(app, 'answer-delta'), {
    sessionId, list: 'transcriptReplies', streamId: first.session.transcriptReplies[0].streamId,
    index: 0, offset: 3, chunk: ' two',
  });
  app.complete();
  await nextFrame(app, 'state');
  await app.send({ kind: 'notes' });
  await nextFrame(app, 'state');
  app.codex.emit('delta', 'Private');
  assert.deepEqual(await frames(app), []);
  app.codex.emit('delta', ' draft');
  assert.deepEqual(await frames(app), []);
  app.complete({ status: 'interrupted' });
  assert.doesNotMatch(JSON.stringify(await nextFrame(app, 'state')), /Private draft/);
});

async function listening(mode = 'interview', options = {}) {
  const app = scenario();
  await app.action('mode', mode);
  await app.action('widget-preferences', { autoReply: true, ...options });
  app.run('listening = true; sessionRunning = true');
  const sessionId = app.chat().id;
  async function turn(text, at, source = 'Computer') {
    app.audio.emit('speech', true, source);
    app.audio.emit('transcript', { sessionId, source, text, at, duration: 1 });
    app.audio.emit('speech', false, source);
    await wait(10);
  }
  return { app, turn };
}

test('a complete remote question can get a text reply after 1.75 s of silence, but voice keeps the full pause', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  for (const speakAnswers of [false, true]) {
    const app = scenario({ preserveTimers: true });
    await app.action('mode', 'interview');
    await app.action('widget-preferences', { autoReply: true, speakAnswers });
    app.run('listening = true; sessionRunning = true');
    app.audio.emit('speech', true, 'Computer');
    app.audio.emit('speech', false, 'Computer'); // The helper already observed 900 ms of quiet.
    t.mock.timers.tick(100);
    app.audio.emit('transcript', { sessionId: app.chat().id, source: 'Computer', at: 1,
      duration: 4, text: 'Как ускорить поиск в базе знаний без потери точности?' });
    t.mock.timers.tick(749);
    await settle();
    assert.equal(app.calls.length, 0);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(app.calls.length, speakAnswers ? 0 : 1);
    t.mock.timers.tick(250);
    await settle();
    assert.equal(app.calls.length, 1);
    app.complete();
  }
});

test('resuming a complete-sounding question cancels both deadlines and never shortens the next pause', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  const app = scenario({ preserveTimers: true, now: () => now });
  const advance = async ms => {
    now += ms;
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  await app.action('mode', 'interview');
  await app.action('widget-preferences', { autoReply: true });
  app.run('listening = true; sessionRunning = true');
  const speech = active => app.audio.emit('speech', active, 'Computer');
  const transcript = (text, at) => app.audio.emit('transcript', {
    sessionId: app.chat().id, source: 'Computer', duration: 2, at, text,
  });
  speech(true);
  speech(false);
  transcript('Как ускорить поиск?', 1);
  await advance(200);
  speech(true);
  await advance(1500);
  assert.equal(app.calls.length, 0);
  transcript('Как сохранить точность?', 4);
  speech(false);
  await advance(1099);
  assert.equal(app.calls.length, 0);
  await advance(701);
  assert.equal(app.calls.length, 1);
  assert.match(app.calls[0].text, /Как ускорить поиск\?.*Как сохранить точность\?/s);
  app.complete();
  // One hesitation must not permanently slow down every later question.
  speech(true);
  transcript('Какие индексы нужны для поиска?', 12);
  speech(false);
  await advance(850);
  assert.equal(app.calls.length, 2);
  app.complete();
});

test('interview filters small talk and microphone remarks but includes that context on a spoken request', async () => {
  const { app, turn } = await listening();
  await turn('Давайте пока дождёмся остальных участников встречи.', 1);
  await turn('Я сейчас открою презентацию.', 5, 'Me');
  await turn('Can you hear me?', 9);
  assert.equal(app.calls.length, 0);
  assert.equal(app.chat().transcript.length, 3);

  await turn('Объясните, как устроена очередь.', 15);
  assert.equal(app.calls.length, 1);
  assert.match(app.calls[0].text, /Я сейчас открою презентацию/);
  assert.match(app.calls[0].text, /Объясните, как устроена очередь/);
  assert.equal(app.chat().messages.at(-1).kind, 'auto-reply');
  app.complete({text: 'FIFO'});
});

test('a normalized question is suppressed for ten seconds, then can be asked again', async () => {
  const { app, turn } = await listening();
  await turn('Какие есть ограничения?', 1);
  assert.equal(app.calls.length, 1);
  app.complete({ text: 'Answer' });
  await turn('КАКИЕ есть ограничения.', 10);
  assert.equal(app.calls.length, 1);
  await turn('Какие есть ограничения?', 11);
  assert.equal(app.calls.length, 2);
  app.complete();
});

test('the question filter works outside interviews, with optional microphone and an all-turns override', async () => {
  const { app, turn } = await listening('meeting', { questionFilter: 'questions' });
  await turn('The team is ready.', 1);
  await turn('How many workers do we need?', 4, 'Me');
  assert.equal(app.calls.length, 0);
  await app.action('widget-preferences', { micQuestions: true });
  await turn('How should we split this?', 8, 'Me');
  assert.equal(app.calls.length, 1);
  assert.match(app.calls[0].text, /Me: How should we split this/);
  app.complete();

  const interview = await listening('interview', { questionFilter: 'all' });
  await interview.turn('Я сейчас открою презентацию.', 1, 'Me');
  assert.equal(interview.app.calls.length, 1);
  interview.app.complete();
});

test('interview request waits for the missing object even if the recognizer added a question mark', async () => {
  const { app, turn } = await listening();
  await turn('Можете сравнить?', 1);
  assert.equal(app.calls.length, 0);
  await turn('Redis и Kafka', 3);
  assert.equal(app.calls.length, 1);
  assert.match(app.calls[0].text, /Можете сравнить\?? Redis и Kafka/);
  app.complete();
});

test('audio checks are skipped while different compound questions with the same final clause both trigger', async () => {
  const { app, turn } = await listening();
  await turn('Всем хорошо слышно?', 1);
  await turn('Видно ли мой экран?', 4);
  await turn('Вы меня слышите?', 7);
  assert.equal(app.calls.length, 0);
  await turn('Как устроена Kafka? Какие есть ограничения?', 11);
  assert.equal(app.calls.length, 1);
  app.complete({ text: 'Kafka' });
  await turn('Как устроен Redis? Какие есть ограничения?', 16);
  assert.equal(app.calls.length, 2);
  assert.match(app.calls[1].text, /Redis/);
  app.complete({ text: 'Redis' });
});

test('one start and one completion bracket each visible stream including interruptions', async () => {
  for (const status of ['completed', 'interrupted', 'failed']) {
    const app = scenario();
    await app.send({ text: 'Question' });
    app.codex.emit('delta', 'First');
    await wait(6);
    app.codex.emit('delta', ' part');
    await wait(6);
    app.complete({ status });
    const stream = app.events.filter(([key]) => ['answer-start', 'answer-delta', 'answer-complete'].includes(key));
    assert.deepEqual(stream.map(([name]) => name), ['answer-start', 'answer-delta', 'answer-complete']);
    assert.equal(new Set(stream.map(([, packet]) => packet.streamId)).size, 1);
    assert.equal(stream[2][1].status, status);
    assert.equal(stream[2][1].length, 10);
  }
});

test('when the remote speaker resumes mid-answer no later sentence or completion restarts voice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = scenario({ preserveTimers: true });
  const played = [];
  app.audio.enqueueVoice = text => { played.push(text); app.audio.voiceActive = true; };
  app.audio.stopVoice = () => { app.audio.voiceActive = false; };
  await app.action('mode', 'interview');
  await app.action('widget-preferences', { autoReply: true, speakAnswers: true });
  app.run('listening = true; sessionRunning = true');
  const remote = active => { app.audio.computerSpeaking = active; app.audio.emit('speech', active, 'Computer'); };
  remote(true);
  remote(false);
  app.audio.emit('transcript', { sessionId:app.chat().id, source:'Computer', at:2, duration:3, text:'How do you speed up queries?' });
  t.mock.timers.tick(1099);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.calls.length, 0);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.calls.length, 1);
  app.codex.emit('delta', 'First sentence. Second');
  assert.deepEqual(played, ['First sentence.']);
  remote(true);
  assert.equal(app.audio.voiceActive, false);
  app.codex.emit('delta', ' sentence. Third');
  remote(false);
  app.complete({ text:' sentence.' });
  assert.deepEqual(played, ['First sentence.']);
  assert.equal(app.audio.voiceActive, false);
});

test('late final audio can use an elapsed text deadline only while the same silence continues', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  for (const mode of ['text', 'voice', 'Computer', 'Me', 'unfinished', 'condition', 'computerSpeaking', 'microphoneSpeaking']) {
    const app = scenario({ preserveTimers: true });
    await app.action('mode', 'interview');
    await app.action('widget-preferences', { autoReply: true, speakAnswers: mode === 'voice' });
    app.run('listening = true; sessionRunning = true');
    app.audio.emit('speech', true, 'Computer');
    app.audio.emit('speech', false, 'Computer');
    app.audio.pending.set('last', true);
    t.mock.timers.tick(900);
    app.audio.emit('transcript', { sessionId: app.chat().id, source: 'Computer', at: 1, duration: 4,
      text: mode === 'unfinished' ? 'What happens if' : mode === 'condition' ? 'Что будет, если?' : 'How do you speed up queries?' });
    await settle();
    assert.equal(app.calls.length, 0);
    if (mode === 'Computer' || mode === 'Me') app.audio.emit('speech', true, mode);
    if (mode.endsWith('Speaking')) app.audio[mode] = true;
    app.audio.pending.clear();
    app.audio.emit('pending');
    await settle();
    assert.equal(app.calls.length, Number(mode === 'text'), mode);
    t.mock.timers.tick(300);
    await settle();
    assert.equal(app.calls.length, Number(['text','voice'].includes(mode)), mode);
    if (app.calls.length) app.complete();
  }
});

test('first visible words bypass debounce once, subsequent fragments still share a frame', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const app = scenario({ preserveTimers:true });
  await app.send('Question');
  t.mock.timers.tick(100);
  app.events.length = 0;
  app.codex.emit('delta', 'First');
  app.codex.emit('delta', ' sentence');
  t.mock.timers.tick(1);
  const states = app.events.filter(([key]) => key === 'state');
  assert.equal(states.length, 1);
  assert.equal(states[0][1].session.messages.at(-1).text, 'First sentence');
  app.codex.emit('delta', ' and');
  app.codex.emit('delta', ' more');
  t.mock.timers.tick(49);
  assert.equal(app.events.some(([key]) => key === 'answer-delta'), false);
  t.mock.timers.tick(1);
  assert.deepEqual(app.events.filter(([key]) => key === 'answer-delta').map(([,d]) => d.chunk), [' and more']);
  app.complete();
});
