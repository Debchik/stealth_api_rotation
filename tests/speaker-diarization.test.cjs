const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SpeakerTracker, analyzeVoices, regionsFor } = require('../src/speech/diarization.cjs');
const { RATE, writeWav } = require('../src/speech/pcm.cjs');
const { transcribeCapturedSegment } = require('../src/speech/captured-segment.cjs');
const { majoritySpeaker, timedWords, splitAtWords } = require('../src/speech/speaker-words.cjs');
const { applyRefinement, MeetingRefinement } = require('../src/speech/meeting-refinement.cjs');
const { AudioPipeline } = require('../src/speech/pipeline.cjs');
const scenario = require('./helpers/app-scenario.cjs');

test('only single-voice samples reach matching, including nested overlaps and duplicate annotations', async () => {
  const regions = [
    { speaker: 'A', start: 0, end: 5 }, { speaker: 'B', start: 1, end: 2 },
    { speaker: 'A', start: 2, end: 3 }, { speaker: 'B', start: 4, end: 6 },
    { speaker: 'B', start: 7, end: 9 },
  ];
  const samples = new Float32Array(8 * RATE).fill(1);
  samples.fill(0, RATE, 2 * RATE);
  samples.fill(0, 4 * RATE, 5 * RATE);
  samples.fill(0, 6 * RATE, 7 * RATE);
  const model = {
    segment: () => regions,
    embed(audio) {
      assert.ok(audio.every(sample => sample === 1), 'no silence or mixed samples');
      return Float32Array.of(3, 4);
    },
  };
  const { profiles } = await analyzeVoices(model, samples);
  assert.deepEqual(profiles.map(p => [p.speaker, p.length]), [['A', 3 * RATE], ['B', 2 * RATE]]);
  assert.throws(() => regionsFor([{ start: NaN, end: 1, speaker: 1 }], RATE));
  assert.throws(() => regionsFor([{ start: 1, end: 1, speaker: 0 }], RATE));
  assert.deepEqual(regionsFor([{ start: 4, end: 8, speaker: 0 }], RATE), []);
});

test('short replies require repeated strong evidence and candidates reset with the session', () => {
  const tracker = new SpeakerTracker(5);
  const match = vector => tracker.identify(vector, RATE, new Set());
  assert.equal(match([1, 0]), undefined);
  assert.equal(match([0, 1]), undefined);
  assert.equal(match([1, 0]), undefined);
  assert.equal(match([1, 0]), 5);
  assert.equal(match([1, 0]), 5);
  tracker.reset(9);
  assert.equal(match([0, 1]), undefined);
  assert.equal(match([0, 1]), undefined);
  assert.equal(match([0, 1]), 9);
});

test('GigaAM keeps word punctuation and only a strict time majority assigns a speaker', () => {
  const result = { text: 'Да, нет!', tokens: ['Д', 'а', ',', '▁', 'н', 'е', 'т', '!'], timestamps: [0, .1, .2, .3, .4, .5, .6, .7] };
  const words = timedWords(result, 1);
  assert.deepEqual(words.map(w => w.text), ['Да,', 'нет!']);
  assert.equal(timedWords({ ...result, text: 'Да!' }, 1), undefined);
  assert.equal(timedWords({ ...result, timestamps: [0] }, 1), undefined);
  const turns = [{ start: 0, end: .35, speaker: 1 }, { start: .35, end: .6, speaker: 2 },
    { start: .6, end: 1, speaker: 1 }];
  assert.equal(majoritySpeaker(0, 1, turns), 1);
  assert.equal(majoritySpeaker(.2, .5, turns), undefined);
  assert.equal(majoritySpeaker(.35, .59, turns), 2);
  assert.deepEqual(splitAtWords(result, []), [{ text: result.text, offset: 0 }]);
});

test('GigaAM starts on the full WAV while speaker labels are pending and waits for the single speaker', async () => {
  const labels = Promise.withResolvers();
  const seen = [];
  const entries = Array.fromAsync(transcribeCapturedSegment({
    path: 'input.wav', at: 20, source: 'Computer', duration: 4, voicedDuration: 3, speechEndedAt: 23,
  }, {
    wordAligned: true, diarization: true, keepSource: true, processing: { process: () => labels.promise },
    transcribe(file) { seen.push(file); return { text: 'Hello.' }; },
  }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ['input.wav']);
  labels.resolve({ turns: [{ speaker: 7, offset: 0, duration: 4 }] });
  assert.deepEqual(await entries, [{ text: 'Hello.', source: 'Computer', speaker: 7, at: 20,
    duration: 4, voicedDuration: 3, speechEndedAt: 23 }]);
  assert.equal(seen.length, 1);
});

test('a failed transcription leaves the WAV available until the speaker reader finishes', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'speaker-readers-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'pending.wav');
  await fs.writeFile(file, writeWav(new Float32Array(RATE)));
  const labels = Promise.withResolvers();
  const entries = Array.fromAsync(transcribeCapturedSegment({ path: file, at: 1, source: 'Computer', duration: 1 }, {
    wordAligned: true, diarization: true, processing: { process: () => labels.promise },
    transcribe() { throw new Error('Recognition failed'); },
  }));
  const failure = assert.rejects(entries, /Recognition failed/);
  await new Promise(resolve => setImmediate(resolve));
  await fs.access(file);
  labels.resolve(null);
  await failure;
  assert.deepEqual(await fs.readdir(folder), []);
});

test('multi-speaker GigaAM recognizes a single WAV and keeps each word exactly once', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'speaker-words-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'two.wav');
  await fs.writeFile(file, writeWav(new Float32Array(RATE)));
  const processing = { process: () => ({ turns: [
    { speaker: 5, offset: 0, duration: .5 }, { speaker: 6, offset: .5, duration: .5 },
  ] }) };
  let calls = 0;
  const transcribe = input => {
    assert.equal(input, file);
    calls++;
    return { text: 'Да! Уже иду.', words: [
      { text: 'Да!', start: .1, end: .3 }, { text: 'Уже', start: .55, end: .7 }, { text: 'иду.', start: .7, end: .99 },
    ] };
  };
  const entries = await Array.fromAsync(transcribeCapturedSegment({ path: file, at: 20, source: 'Computer', duration: 1 },
    { wordAligned: true, diarization: true, processing, transcribe }));
  assert.equal(calls, 1);
  assert.deepEqual(entries.map(({ text, at, speaker }) => [text, at, speaker]), [['Да!', 20.1, 5], ['Уже иду.', 20.55, 6]]);
  assert.deepEqual(await fs.readdir(folder), []);
});

test('post-processing reconciles split and merged identities without touching IDs, text, mic, or ambiguous turns', () => {
  const entries = [1, 2, 1, undefined, 7, 8].map((speaker, index) => ({
    id: String(index), source: index === 4 ? 'Me' : 'Computer', at: index * 6, duration: 4, speaker, text: 'Keep ' + index,
  }));
  const before = structuredClone(entries);
  const turns = [{ start: 0, end: 10, speaker: 3 }, { start: 12, end: 28, speaker: 4 },
    { start: 30, end: 32, speaker: 3 }, { start: 32, end: 34, speaker: 4 }];
  assert.equal(applyRefinement(entries, turns, 9), 4);
  assert.deepEqual(entries.map(e => e.speaker), [1, 1, 9, 9, 7, 8]);
  entries.forEach((entry, i) => assert.deepEqual(entry, { ...before[i], speaker: entry.speaker }));
});

test('the review is scoped to the current session, fails closed and never holds the microphone', async () => {
  const audio = new AudioPipeline({ directory: os.tmpdir(), helper: 'test' });
  const review = audio.refinement = new MeetingRefinement(os.tmpdir(), 'mine');
  const entry = { source: 'Computer', speaker: 5 };
  audio.trackSpeaker('other', entry);
  audio.trackSpeaker('mine', { source: 'Me' });
  assert.equal(review.entries.size, 0);
  audio.trackSpeaker('mine', entry);
  assert.equal(review.entries.size, 1);
  await review.capture(path.join(os.tmpdir(), 'missing-' + process.pid + '.wav'), 0);
  await audio.finishRefinement('mine', 6);
  assert.equal(review.closed, true);
  assert.equal(audio.refinement, null);
  assert.equal(entry.speaker, 5);
  audio.close();
});

test('closing the audio pipeline waits for both native inference workers to exit', async () => {
  const audio = new AudioPipeline({ directory: os.tmpdir(), helper: 'test' });
  const live = audio.processingFor('community-1');
  const review = audio.refinement = new MeetingRefinement(os.tmpdir(), 'meeting');
  const exited = new Set();
  for (const task of [live, review]) task.worker.once('exit', () => exited.add(task));
  await audio.close();
  assert.equal(exited.size, 2);
});

test('engine selection round-trips, respects platform and is locked while listening', async () => {
  const app = scenario({ platform: 'linux' });
  assert.equal(app.snapshot().preferences.diarizationEngine, 'community-1');
  assert.equal(app.snapshot().preferences.refineSpeakers, false);
  assert.deepEqual(app.snapshot().diarizationEngines, ['community-1', 'sherpa']);
  assert.equal(app.run("restorePreferences({diarizationEngine:'fluidaudio'}).diarizationEngine"), 'community-1');
  assert.equal(app.run("restorePreferences({refineSpeakers:'false'}).refineSpeakers"), false);
  await app.action('preferences', { diarization: true, diarizationEngine: 'sherpa', refineSpeakers: true });
  assert.equal(app.run('restorePreferences(preferences).diarizationEngine'), 'sherpa');
  assert.equal(app.snapshot().preferences.refineSpeakers, true);
  app.run('listening = true');
  await assert.rejects(app.action('preferences', { diarizationEngine: 'community-1' }), /Pause Listen/);
  await assert.rejects(app.action('preferences', { refineSpeakers: false }), /Pause Listen/);
  assert.equal(app.snapshot().preferences.diarizationEngine, 'sherpa');
});

test('pause retains pending labels, end reviews before notes, switching chats discards pending review', async () => {
  const app = scenario();
  const order = [];
  app.audio.usesCodex = () => false;
  app.audio.engineLabel = () => 'GigaAM v4';
  app.audio.start = async options => {
    assert.equal(options.diarizationEngine, 'community-1');
    assert.equal(options.refineSpeakers, true);
    app.audio.emit('listening', true);
  };
  app.audio.stop = async () => { order.push('stop'); app.audio.emit('listening', false); };
  app.audio.drain = async () => order.push('drain');
  app.audio.finishRefinement = async (id, number) => {
    assert.equal(id, app.chat().id);
    assert.equal(number, 2);
    assert.equal(app.calls.length, 0);
    order.push('refine');
    app.chat().transcript[0].speaker = 2;
  };
  app.audio.discardRefinement = () => order.push('discard');
  await app.action('preferences', { diarization: true, refineSpeakers: true, autoNotes: true });
  await app.action('listen');
  app.speak('Launch the new version on Monday.', { speaker: 1 });
  await app.action('listen');
  assert.deepEqual(order, ['stop']);
  await app.action('end-session');
  assert.deepEqual(order, ['stop', 'stop', 'drain', 'refine']);
  assert.match(app.calls[0].text, /Speaker 2/);
  app.complete({text:'Summary'});
  await app.action('new');
  assert.equal(order.at(-1), 'discard');
});
