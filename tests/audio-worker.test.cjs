const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const threads = require('node:worker_threads');

// Keep the real request queue and timers. No microphone or local speech model is needed.
class AudioWorker extends EventEmitter {
  messages = [];
  terminations = 0;
  unref() {}
  postMessage(message) { this.messages.push(message); }
  async terminate() { this.terminations++; }
}

const worker = mock.method(threads, 'Worker', function createWorker() { return new AudioWorker(); });
const { AudioProcessing } = require('../src/speech/processing.cjs');
worker.mock.restore();

// Once the worker has replied or stopped, a lost callback must fail the test
// even with the deadline clock paused.
function byNextTurn(result) {
  return Promise.race([result, nextTurn(Symbol('audio request still pending'))]);
}

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const statuses = [];
  const audio = new AudioProcessing('cache', status => statuses.push(status));
  t.after(() => audio.close());
  return { audio, statuses, send: message => audio.worker.emit('message', message) };
}

test('speaker setup retries after a failed warmup and stops labeling when the model fails mid-recording', async t => {
  const { audio, statuses, send } = fixture(t);
  audio.prepare();
  assert.equal(audio.engine, 'community-1');
  assert.equal(statuses.at(-1), 'Preparing local speaker labels…');
  assert.equal(audio.process('diarization', 'early.wav', 1), null);
  send({ type: 'diarization-error' });
  assert.equal(statuses.at(-1), 'Could not load the speaker model. Start recording to retry.');
  const setup = { diarization: true, speaker: 2, sessionId: 'session' };
  audio.start(setup);
  assert.deepEqual(audio.worker.messages, [{ type: 'prepare' }, { type: 'setup', ...setup }]);
  assert.equal(statuses.at(-1), 'Preparing local speaker labels…');
  send({ type: 'diarization-ready', provider: 'local' });
  assert.equal(statuses.at(-1), 'Speaker labels are ready.');
  assert.equal(audio.provider, 'local');
  audio.prepare();
  assert.equal(statuses.at(-1), 'Speaker labels are ready.');
  audio.start(setup);
  assert.equal(statuses.at(-1), 'Speaker labels are ready.');
  const pending = audio.process('diarization', 'clip.wav', 2, true);
  const request = audio.worker.messages.at(-1);
  assert.deepEqual(request, { type: 'diarization', id: 1, file: 'clip.wav', at: 2, wordAligned: true });
  const response = { id: request.id, speaker: 3 };
  send(response);
  assert.deepEqual(await byNextTurn(pending), response);
  send({ type: 'diarization-error' });
  assert.equal(statuses.at(-1), 'Speaker labeling unavailable. Recording continues.');
  assert.equal(audio.process('diarization', 'late.wav', 3), null);
});

test('out-of-order replies settle only their own request and clear their deadlines', async t => {
  const { audio, statuses, send } = fixture(t);
  audio.start({ diarization: false, sessionId: 'one' });
  send({ type: 'diarization-ready' });
  send({ type: 'diarization-error' });
  const pcm = Buffer.from([0, 64]).toString('base64');
  audio.reference({ at: 3, pcm });
  assert.deepEqual(audio.worker.messages.at(-1), { type: 'reference', at: 3, pcm });
  const first = audio.process('echo', 'one.wav', 4);
  const second = audio.process('echo', 'two.wav', 5);
  const [a, b] = audio.worker.messages.slice(-2);
  assert.notEqual(a.id, b.id);
  send({ id: 999, error: 'stale' });
  send({ id: b.id, error: 'unreadable' });
  send({ id: a.id, changed: false });
  assert.deepEqual(await byNextTurn(Promise.all([first, second])), [{ id: a.id, changed: false }, null]);
  t.mock.timers.tick(12000);
  assert.equal(audio.worker.terminations, 0);
  assert.deepEqual(statuses, []);
});

test('one stalled request releases the entire queue and terminates the worker exactly once', async t => {
  const { audio, statuses, send } = fixture(t);
  const a = audio.process('echo', 'one.wav', 0);
  t.mock.timers.tick(1000);
  const b = audio.process('echo', 'two.wav', 1);
  t.mock.timers.tick(10999);
  assert.deepEqual(statuses, []);
  t.mock.timers.tick(1);
  assert.equal(audio.worker.terminations, 1);
  assert.deepEqual(await byNextTurn(Promise.all([a, b])), [null, null]);
  send({ type: 'diarization-ready', provider: 'late' });
  audio.worker.emit('exit', 1);
  audio.reference({ at: 2, pcm: [] });
  assert.equal(audio.provider, undefined);
  assert.equal(audio.process('echo', 'late.wav', 3), null);
  assert.equal(audio.worker.messages.length, 2);
  assert.deepEqual(statuses, ['Audio processing unavailable. Recording continues.']);
  await audio.close();
  assert.equal(audio.worker.terminations, 1);
});

for (const reason of ['error', 'exit', 'close']) {
  test(`worker ${reason} releases pending audio without waiting for the deadline`, async t => {
    const { audio, statuses } = fixture(t);
    const pending = audio.process('echo', 'pending.wav', 0);
    if (reason === 'close') await audio.close();
    else audio.worker.emit(reason, reason === 'exit' ? 1 : new Error('worker stopped'));
    assert.equal(await byNextTurn(pending), null);
    assert.equal(statuses.length, reason === 'close' ? 0 : 1);
  });
}
