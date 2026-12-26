const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTeleprompter, pageLayout } = require('../src/main/teleprompter.cjs');
const harness = require('./helpers/workflow-harness.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

function renderer(window = {}) {
  for (const script of ['prompter-paste.js', 'prompter-speech.js']) {
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../src/renderer/panel', script), 'utf8'), { window });
  }
  return window;
}

test('speech matches Cyrillic, partial repetitions and skipped words without drifting in silence', () => {
  const { tokenize, locate } = renderer().ArtemioPrompterSpeech;
  const words = tokenize('Всё готово. Мы начинаем с плана. Потом обсудим результаты работы. Всё готово.');
  assert.equal(locate(words, -1, 'все готово'), 1);
  assert.equal(locate(words, 1, 'Всё готово!'), 1);
  assert.equal(locate(words, 1, 'мы начинаем'), 3);
  assert.equal(locate(words, 3, 'мы начинаем плана'), 5);
  assert.equal(locate(words, 5, ''), 5);
  assert.equal(locate(words, 5, 'посторонний шум'), 5);
  assert.equal(locate(words, 5, 'обсудим результаты работы'), 9);
  assert.equal(locate(words, 9, 'работы всё готово'), 11);
  const longer = tokenize('другой '.repeat(60) + 'после перерыва продолжим');
  assert.equal(locate(longer, 3, 'продолжим'), 3);
  assert.equal(locate(longer, 3, 'после перерыва продолжим'), 62);
});

test('the microphone sends bounded audio only during speech and discards late results after stop', async () => {
  const port = { close() {} };
  const labels = [], positions = [], frames = [];
  let stopped = 0;
  const delayed = Promise.withResolvers();
  const track = { stop: () => stopped++ };
  const window = {
    addEventListener() {},
    crypto: { randomUUID: () => 'read' },
    navigator: { mediaDevices: { getUserMedia: () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } },
    AudioContext: class {
      audioWorklet = { addModule() {} };
      createMediaStreamSource() { return { connect: node => node }; }
      resume() {}
      close() {}
    },
    AudioWorkletNode: class { port = port; connect() {} },
  };
  const speech = renderer(window).ArtemioPrompterSpeech.create({
    act: async (name, { pcm, command }) => {
      assert.equal(name, 'teleprompter-voice');
      if (command !== 'listen') return { value: true };
      frames.push(pcm.byteLength);
      if (frames.length === 3) return delayed.promise;
      return { value: 'строка' };
    },
    onWords: value => positions.push(value), onState: label => labels.push(label), onError: assert.fail,
  });
  const sample = amplitude => port.onmessage({ data: new Int16Array(1600).fill(amplitude).buffer });
  await speech.start('session');
  for (let i = 0; i < 50; i++) await sample(0);
  assert.deepEqual(frames, []);
  for (let i = 0; i < 4; i++) await sample(2000);
  for (let i = 0; i < 20; i++) await sample(0);
  assert.equal(labels.at(-1), 'Paused');
  assert.deepEqual(positions, ['строка', 'строка']);
  assert.ok(frames.every(size => size <= 128000));
  const pending = Promise.all([sample(2000), sample(2000), sample(2000), sample(2000)]);
  assert.equal(labels.at(-1), 'Listening');
  speech.stop();
  delayed.resolve({ value: 'поздно' });
  await pending;
  assert.equal(stopped, 1);
  assert.equal(positions.length, 2);
});

test('pasted text styles follow inserted notes without styling replacement text', () => {
  const { move } = renderer().ArtemioPrompterPaste;
  const style = { fontWeight: 'bold' };
  const runs = [{ start: 1, end: 4, style }];
  assert.deepEqual(Array.from(move(runs, 'abcde', 'note abcde'), run => [run.start, run.end]), [[6, 9]]);
  assert.deepEqual(Array.from(move(runs, 'abcde', 'abXde'), run => [run.start, run.end]), [[1, 2], [3, 4]]);
});

const xml = '<doc><page width="200" height="400"><line>' +
  '<word xMin="20" yMin="20" xMax="70" yMax="40">А&amp;Б</word>' +
  '<word xMin="80" yMin="20" xMax="110" yMax="40">план</word></line></page>' +
  '<page width="300" height="500"><line><word xMin="30" yMin="50" xMax="90" yMax="90">код</word></line></page></doc>';

test('page coordinates scale with zoom and text offsets cover multiple pages', () => {
  const { pages, text } = pageLayout(xml);
  assert.equal(text, 'А&Б план\nкод');
  assert.deepEqual(pages[0].words[0], { start: 0, length: 3, x: .1, y: .05, w: .25, h: .05 });
  assert.equal(text.slice(pages[1].words[0].start), 'код');
  assert.throws(() => pageLayout('<html></html>'));
});

test('the active chat owns page snapshots and switching sessions blocks page and audio requests', async t => {
  const dataDir = await testDirectory(t, 'prompter-docs');
  const source = path.join(dataDir, 'speech.pdf');
  fs.writeFileSync(source, 'fixture');
  const chat = { id: 'one' };
  let active = chat;
  const service = createTeleprompter({ dataDir, runFile: async command =>
    ({ stdout: command === 'pdftotext' ? xml : Buffer.from('page') }) }, {
    sessions: { active: () => active }, lifecycle: { state: {} },
    attachments: { checkImportFile() {} },
  });
  const { documentId: id, text } = await service.readDocument(source, chat.id);
  const documents = [{ id, start: 0, end: text.length }];
  assert.deepEqual(service.saveDocuments({ id: 'two' }, { text, documents }), {});
  chat.teleprompter = { text, ...service.saveDocuments(chat, { text, documents }) };
  const page = service.actions['teleprompter-page'];
  const request = { sessionId: chat.id, id };
  assert.equal((await page(request)).length, 2);
  assert.equal(await page({ ...request, number: 1 }), 'data:image/png;base64,cGFnZQ==');
  assert.equal(await page({ ...request, id: '../speech' }), null);
  active = { id: 'two' };
  assert.equal(await page(request), null);
  assert.equal(await service.actions['teleprompter-voice']({ ...request, command: 'start', runId: 'old' }), null);
  const updated = service.saveDocuments(chat, { text: 'another script', documents });
  assert.deepEqual(updated, {});
  const h = harness();
  for (const command of ['teleprompter-voice', 'teleprompter-page']) {
    assert.equal((await h.ipc.get('action')({}, command, request)).ok, false);
  }
});
