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
