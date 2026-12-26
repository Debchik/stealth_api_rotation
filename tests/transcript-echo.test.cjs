const test = require('node:test');
const assert = require('node:assert/strict');
const scenario = require('./helpers/app-scenario.cjs');

const computer = {
  source: 'Computer', speaker: 2, at: 10, duration: 8.92,
  text: 'Хорошо, спасибо большое. Ну, давайте обсудим, как мы будем проверять результат на следующей встрече?',
};
const microphone = {
  source: 'Me', at: 10.13, duration: 8.90,
  text: 'Хорошо спасибо большое! Мы давайте обсудим как мы будем проверять результат на следующей встрече.',
};

function record(app, ...entries) {
  for (const entry of entries) app.audio.emit('transcript', { ...entry, sessionId: app.chat().id });
}

test('overlapping recognition on both inputs keeps the computer speaker and sends the sentence once', async () => {
  for (const order of [[computer, microphone], [microphone, computer]]) {
    const app = scenario();
    record(app, ...order);
    const { transcript } = app.chat();
    assert.equal(transcript.length, 1);
    assert.equal(transcript[0].text, computer.text);
    assert.equal(transcript[0].speaker, 2);
    const request = await app.send();
    assert.equal(request.text, 'Transcript:\nSpeaker 2 (Computer): ' + computer.text);
    assert.deepEqual([...app.chat().sentTranscriptKeys], [transcript[0].id]);
    app.complete();
    const notes = await app.send({ kind: 'notes' });
    assert.equal(notes.text.match(/проверять результат/gu)?.length, 1);
  }
});

test('one echo across different segment boundaries is removed in either delivery order', () => {
  const first = { ...computer, duration: 4, text: 'Сначала обсудим планы на следующую неделю.' };
  const last = { ...computer, at: 14, duration: 4, speaker: 3, text: 'Потом проверим, что осталось сделать.' };
  const mic = { ...microphone, duration: 8, text: first.text + ' ' + last.text };
  const whole = { ...computer, duration: 8, text: mic.text };
  const left = { ...mic, duration: 4, text: first.text };
  const right = { ...mic, at: 14.13, duration: 4, text: last.text };
  for (const order of [[first, last, mic], [mic, last, first], [first, mic, last], [left, right, whole], [whole, right, left]]) {
    const app = scenario();
    record(app, ...order);
    assert.deepEqual(Array.from(app.chat().transcript, line => line.text), order.includes(whole) ? [whole.text] : [first.text, last.text]);
  }
});

test('a microphone segment may include both a playback sentence and a local reply', async () => {
  const question = { ...computer, duration: 3, text: 'Какой проект мы будем обсуждать сегодня?' };
  const answer = 'Я покажу план нового проекта.';
  for (const before of [true, false]) {
    const mic = { ...microphone, at: before ? 10.1 : 7, duration: 6,
      text: before ? question.text + ' ' + answer : answer + ' ' + question.text };
    for (const order of [[mic, question], [question, mic]]) {
      const app = scenario();
      await app.action('save-vocabulary', { profileId: 'global', source: 'план = ПЛАН' });
      record(app, ...order);
      const lines = app.chat().transcript;
      assert.equal(lines.length, 2);
      const local = lines[before ? 1 : 0];
      assert.equal(local.source, 'Me');
      assert.equal(local.text, 'Я покажу ПЛАН нового проекта.');
      assert.equal(local.originalText, answer);
      assert.equal(lines[before ? 0 : 1].text, question.text);
      const request = await app.send();
      assert.equal(request.text.match(/Какой проект/gu)?.length, 1);
      assert.match(request.text, /Me: Я покажу ПЛАН нового проекта\./u);
    }
  }
});

test('a late computer copy keeps the sent entry id and cannot trigger a second automatic answer', async () => {
  const app = scenario();
  app.run('listening = true');
  await app.action('widget-preferences', { autoReply: true });
  record(app, microphone);
  const id = app.chat().transcript[0].id;
  await app.send();
  app.complete();
  record(app, computer);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(app.calls.length, 1);
  assert.deepEqual(Array.from(app.chat().transcript, line => [line.id, line.source]), [[id, 'Computer']]);
});

test('automatic replies and speaker refinement use the computer result when the microphone finishes first', async () => {
  const app = scenario();
  const tracked = [];
  app.audio.trackSpeaker = (_, entry) => { if (entry.source === 'Computer') tracked.push(entry); };
  app.run('listening = true');
  await app.action('widget-preferences', { autoReply: true });
  app.audio.pending.set(1, {});
  record(app, microphone, computer);
  app.audio.pending.clear();
  app.audio.emit('pending');
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(app.calls.length, 1);
  assert.match(app.calls[0].text, /Latest speaker: Speaker 2 \(Computer\)/u);
  assert.doesNotMatch(app.calls[0].text, /^Me:/mu);
  assert.equal(tracked[0], app.chat().transcript[0]);
  assert.equal(app.chat().messages.at(-1).transcriptEntry, tracked[0].id);
});

test('new words after a previously sent echo still reach the next request', async () => {
  const app = scenario();
  const first = 'Сначала обсудим планы на следующую неделю.';
  const next = 'Кто возьмёт второй вопрос?';
  record(app, { ...microphone, text: first, duration: 4 });
  await app.send();
  app.complete();
  record(app, { ...computer, text: first + ' ' + next });
  const request = await app.send();
  assert.equal(request.text, 'Transcript:\nSpeaker 2 (Computer): ' + next);
});

test('a recognizer joining two words does not duplicate the whole passage', () => {
  const app = scenario();
  const text = 'И это будет наше первое обсуждение результатов на встрече.';
  record(app, { ...computer, text: text.replace('И это', 'Иэто') + ' Давайте начнём.' }, { ...microphone, text });
  assert.equal(app.chat().transcript.length, 1);
});

test('echo suppression preserves numeric corrections even when the digits match', () => {
  const first = { ...computer, text: 'Бюджет 15 млн рублей.' };
  const second = { ...microphone, text: 'Бюджет 1,5 млн рублей.' };
  for (const order of [[first, second], [second, first]]) {
    const app = scenario();
    record(app, ...order);
    assert.deepEqual(Array.from(app.chat().transcript, line => line.text), [first.text, second.text]);
  }
});

test('echo suppression preserves English negation during approximate matching', () => {
  const positive = 'We can deploy this change on Friday.';
  for (const negative of ['cannot', "can't", 'can’t']) {
    const correction = positive.replace('can', negative);
    for (const [first, second] of [[positive, correction], [correction, positive]]) {
      const app = scenario();
      record(app, { ...computer, text: first }, { ...microphone, text: second });
      assert.deepEqual(Array.from(app.chat().transcript, line => line.text), [first, second]);
    }
  }
});

test('equivalent decimal separators and apostrophes still match playback', () => {
  const app = scenario();
  const text = "We can't spend 1.5 million.";
  record(app, { ...computer, text }, { ...microphone, text: 'We can’t spend 1,5 million.' });
  assert.deepEqual(Array.from(app.chat().transcript, line => line.text), [text]);
});

test('real repeats, short reactions, mixed speech and different answers stay in the transcript', () => {
  for (const [first, second] of [
    [computer, { ...microphone, text: computer.text, at: 18.5 }],
    [computer, { ...microphone, text: computer.text + ' Продолжим.', at: 18.9 }],
    [computer, { ...computer, speaker: 3 }],
    [microphone, microphone],
    [computer, { ...microphone, duration: undefined, text: computer.text }],
    [{ ...computer, text: 'Да.' }, { ...microphone, text: 'Да!' }],
    [computer, { ...microphone, text: 'Ответ на этот вопрос я пока не знаю.' }],
    [computer, { ...microphone, text: computer.text + ' Нет.' }],
    [computer, { ...microphone, text: computer.text.replace('будем', 'не будем') }],
    [{ ...computer, text: computer.text.replace('будем', 'будем 5 мая') },
      { ...microphone, text: computer.text.replace('будем', 'будем 6 мая') }],
    [computer, { ...microphone, text: computer.text.replace('следующей', 'второй') + ' Я уточню.' }],
  ]) {
    const app = scenario();
    record(app, first, second);
    assert.deepEqual(Array.from(app.chat().transcript, entry => entry.text), [first.text, second.text]);
  }
});

test('turning echo suppression off keeps both channels verbatim', async () => {
  const app = scenario();
  await app.action('preferences', { echoSuppression: false });
  record(app, computer, { ...microphone, text: computer.text });
  assert.equal(app.chat().transcript.length, 2);
});
