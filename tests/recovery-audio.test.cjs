const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join, basename } = require('node:path');
const { randomUUID } = require('node:crypto');
const scenario = require('./helpers/app-scenario.cjs');
const { settled } = require('./helpers/audio-fixture.cjs');
const testDirectory = require('./helpers/test-directory.cjs');
const { writeWav } = require('../src/speech/pcm.cjs');

async function app(t, dataDir) {
  const h = scenario({ dataDir, preserveTimers: true });
  await h.run('restoreHistory({})');
  h.run('restoreActiveSession(); initializeAudio(); bindRecordingEvents()');
  const audio = h.run('audio');
  t.after(() => audio.close());
  // Offline recognizer fixture. No microphone, network or model download.
  audio.transcription.workerLaunch = { command: process.execPath, args: [join(__dirname, 'fixtures/asr.cjs')] };
  audio.transcription.prepareModel = async () => '';
  return { ...h, audio };
}

async function sample(dataDir) {
  const directory = join(dataDir, 'audio-temp');
  await fs.mkdir(directory, { recursive: true });
  const path = join(directory, randomUUID() + '.wav');
  await fs.writeFile(path, writeWav(new Float32Array(16_000)));
  return { type: 'segment', source: 'Computer', path, at: 56, duration: 1, speechEndedAt: 56.9 };
}

test('a decomposed Artёmio path is accepted only when it names the same capture directory', async t => {
  const root = await testDirectory(t, 'capture-unicode');
  const dataDir = join(root, 'Artёmio');
  const reportedDir = join(root, 'Artёmio'.normalize('NFD'));
  await fs.mkdir(join(dataDir, 'audio-temp'), { recursive: true });
  // On macOS the native helper can report ё as е followed by a combining diaeresis.
  // Other filesystems can store two independent directories with these names.
  const separate = await fs.mkdir(join(reportedDir, 'audio-temp'), { recursive: true });
  const segment = await sample(reportedDir);
  const h = await app(t, dataDir);
  h.audio.queueSegment(segment, h.chat().id);
  await h.audio.drain();
  if (separate) {
    assert.match(h.audio.lastError.message, /Audio capture stopped unexpectedly/);
    assert.equal(h.chat().transcript.length, 0);
    await fs.access(segment.path);
  } else {
    assert.ifError(h.audio.lastError);
    assert.equal(h.chat().transcript.length, 1);
    await assert.rejects(fs.access(segment.path), { code: 'ENOENT' });
  }
  assert.equal(h.chat().pendingAudio, undefined);
});

test('restart finishes an interrupted audio segment locally in its original chat only once', async t => {
  const dataDir = await testDirectory(t, 'recover-audio');
  const before = await app(t, dataDir);
  const oldId = before.chat().id;
  const segment = await sample(dataDir);
  const unrelated = await sample(dataDir);
  before.audio.transcription.prepareModel = async () => { throw new Error('Recognizer stopped'); };
  before.audio.queueSegment(segment, oldId);
  await before.audio.drain();
  before.run('newSession()');
  assert.equal(await before.run('flush()'), true);
  await before.run('closeHistory()');
  await fs.access(segment.path);

  const after = await app(t, dataDir);
  after.audio.setEngine('codex');
  const upload = t.mock.method(after.audio.dictation, 'transcribe', async () => ({ text: 'sent' }));
  await after.run('recoverPendingAudio()');
  await after.run('recoverPendingAudio()');
  assert.equal(after.chat().transcript.length, 0);
  const previous = after.run('sessions[1]');
  assert.equal(previous.id, oldId);
  assert.equal(previous.transcript.length, 1);
  assert.equal(previous.transcript[0].at, 56);
  assert.equal(previous.transcript[0].source, 'Computer');
  assert.equal(previous.transcript[0].text, 'unfinished microphone phrase');
  assert.equal(upload.mock.callCount(), 0);
  assert.equal(after.calls.length, 0);
  await assert.rejects(fs.access(segment.path), { code: 'ENOENT' });
  await fs.access(unrelated.path);
  await after.run('closeHistory()');

  const again = await app(t, dataDir);
  await again.run('recoverPendingAudio()');
  assert.equal(again.run('sessions[1].transcript.length'), 1);
});

test('recovery and chat deletion ignore replacements, links, traversal and unregistered files', async t => {
  const dataDir = await testDirectory(t, 'audio-safety');
  const h = await app(t, dataDir);
  const original = await sample(dataDir);
  const foreign = await sample(dataDir);
  h.audio.transcription.prepareModel = async () => { throw new Error('Offline'); };
  h.audio.queueSegment(original, h.chat().id);
  await h.audio.drain();
  const entry = h.chat().pendingAudio[0];
  const outside = join(dataDir, randomUUID() + '.wav');
  await fs.rename(original.path, outside);
  await fs.copyFile(outside, original.path);
  h.chat().pendingAudio.push({ ...entry, name: '../' + basename(outside) });
  const unrelated = await sample(dataDir);
  const link = join(dataDir, 'audio-temp', randomUUID() + '.wav');
  await fs.link(unrelated.path, link);
  h.chat().pendingAudio.push({ ...entry, name: basename(link) });
  await h.run('flush()');
  await h.run('closeHistory()');

  const after = await app(t, dataDir);
  await after.run('recoverPendingAudio()');
  assert.equal(after.chat().transcript.length, 0);
  await after.run('discardPendingAudio([active()])');
  for (const file of [original.path, foreign.path, outside, link, unrelated.path]) await fs.access(file);
});

test('private audio never enters the recovery queue, even when recognition fails', async t => {
  const dataDir = await testDirectory(t, 'private-audio');
  const h = await app(t, dataDir);
  const regular = h.chat();
  await h.action('new-incognito');
  assert.equal(h.chat().incognito, true);
  const segment = await sample(dataDir);
  h.audio.transcription.prepareModel = async () => { throw new Error('Offline'); };
  h.audio.queueSegment(segment, h.chat().id);
  await h.audio.drain();
  assert.equal(h.chat().pendingAudio, undefined);
  assert.equal(regular.pendingAudio, undefined);
  await assert.rejects(fs.access(segment.path), { code: 'ENOENT' });
  assert.equal(await h.run('flush()'), true);
  await h.run('closeHistory()');
  const after = await app(t, dataDir);
  await after.run('recoverPendingAudio()');
  assert.equal(after.chat().id, regular.id);
  assert.equal(after.chat().transcript.length, 0);
});

test('overlapping recovery calls cannot replay the same WAV twice', async t => {
  const dataDir = await testDirectory(t, 'audio-overlap');
  const h = await app(t, dataDir);
  const segment = await sample(dataDir);
  h.audio.transcription.prepareModel = async () => { throw new Error('Offline'); };
  h.audio.queueSegment(segment, h.chat().id);
  await h.audio.drain();
  await h.run('closeHistory()');
  const after = await app(t, dataDir);
  await Promise.all([after.run('recoverPendingAudio()'), after.run('recoverPendingAudio()')]);
  assert.equal(after.chat().transcript.length, 1);
  assert.equal(after.chat().pendingAudio, undefined);
});

test('unavailable local recovery keeps the audio but does not prevent resuming capture', async t => {
  const dataDir = await testDirectory(t, 'audio-offline');
  const h = await app(t, dataDir);
  const segment = await sample(dataDir);
  h.audio.transcription.prepareModel = async () => { throw new Error('Offline'); };
  h.audio.queueSegment(segment, h.chat().id);
  await h.audio.drain();
  await h.run('closeHistory()');

  const after = await app(t, dataDir);
  after.audio.transcription.prepareModel = async () => { throw new Error('Offline'); };
  const recover = after.run('recoverPendingAudio()');
  await after.audio.drain();
  await recover;
  assert.equal(after.chat().transcript.length, 0);
  assert.equal(after.chat().pendingAudio.length, 1);
  await fs.access(segment.path);
});

test('after a transcript commit, a locked WAV is only cleaned up on restart', async t => {
  const dataDir = await testDirectory(t, 'audio-cleanup');
  const h = await app(t, dataDir);
  const segment = await sample(dataDir);
  const unlink = fs.unlink;
  const locked = t.mock.method(fs, 'unlink', async file => {
    if (file !== segment.path) return unlink(file);
    throw Object.assign(new Error('File is still in use'), { code: 'EBUSY' });
  });
  h.audio.queueSegment(segment, h.chat().id);
  await h.audio.drain();
  assert.equal(h.chat().transcript.length, 1);
  await fs.access(segment.path);
  await h.run('closeHistory()');
  locked.mock.restore();

  const after = await app(t, dataDir);
  await after.run('recoverPendingAudio()');
  assert.equal(after.chat().transcript.length, 1);
  assert.equal(after.chat().transcript[0].text, 'preserved speech');
  await assert.rejects(fs.access(segment.path), { code: 'ENOENT' });
});

test('a missing file does not prevent deleting the other pending files in a chat', async t => {
  const dataDir = await testDirectory(t, 'audio-deletion');
  const h = await app(t, dataDir);
  const first = await sample(dataDir);
  const last = await sample(dataDir);
  h.audio.transcription.prepareModel = async () => { throw new Error('Offline'); };
  for (const segment of [first, last]) {
    h.audio.queueSegment(segment, h.chat().id);
    await h.audio.drain();
  }
  await fs.unlink(first.path);
  await h.run('discardPendingAudio([active()])');
  await assert.rejects(fs.access(last.path), { code: 'ENOENT' });
});

async function recordingApp(t) {
  const dataDir = await testDirectory(t, 'capture-restart');
  const h = await app(t, dataDir);
  h.audio.helper = process.execPath;
  h.audio.captureLaunch = { args: [join(__dirname, 'fixtures/capture.cjs')] };
  h.run('preferences.diarization = preferences.echoSuppression = false');
  const starts = t.mock.method(h.audio, 'start');
  return { ...h, starts, dataDir };
}

test('a crashed capture restarts in the current chat once, then stays paused on another crash', async t => {
  const h = await recordingApp(t);
  await h.action('listen');
  const first = h.audio.capture;
  first.kill('SIGKILL');
  await settled(() => h.audio.listening && h.audio.capture !== first && !h.run('audioBusy'));
  assert.equal(h.starts.mock.callCount(), 2);
  assert.equal(h.starts.mock.calls[1].arguments[0].sessionId, h.chat().id);
  h.audio.capture.kill('SIGKILL');
  await settled(() => !h.audio.capture);
  assert.equal(h.starts.mock.callCount(), 2);
  assert.equal(h.run('sessionRunning'), true);
  assert.equal(h.run('listening'), false);
  assert.ok(h.snapshot().problem);
});

test('a lost local worker restarts recording and recovers its pending utterance only once', async t => {
  const h = await recordingApp(t);
  await h.action('listen');
  const first = h.audio.asr;
  const segment = await sample(h.dataDir);
  h.audio.queueSegment(segment, h.chat().id);
  await settled(() => h.audio.pending.size === 1);
  first.kill('SIGKILL');
  await settled(() => h.audio.listening && h.audio.asr && h.audio.asr !== first && !h.run('audioBusy'));
  assert.equal(h.starts.mock.callCount(), 2);
  assert.equal(h.chat().transcript.length, 1);
  await h.action('listen');
  assert.equal(h.run('listening'), false);
  assert.equal(h.starts.mock.callCount(), 2);
});

test('a user pause during worker shutdown cancels its automatic restart', async t => {
  const h = await recordingApp(t);
  await h.action('listen');
  const paused = Promise.withResolvers();
  h.audio.once('stopping', () => queueMicrotask(() => paused.resolve(h.action('listen'))));
  h.audio.asr.kill('SIGKILL');
  await paused.promise;
  assert.equal(h.run('listening'), false);
  assert.equal(h.starts.mock.callCount(), 1);
});

test('a browser microphone disconnect never opens it again automatically', async t => {
  const h = await recordingApp(t);
  let disconnect;
  h.audio.browserMicrophone = { stop() {}, async start(options) { disconnect = options.onDisconnect; } };
  h.run('preferences.microphoneBrowser = "com.google.Chrome"');
  await h.action('listen');
  disconnect(new Error('Browser disconnected'));
  await settled(() => !h.audio.capture);
  assert.equal(h.run('listening'), false);
  assert.equal(h.starts.mock.callCount(), 1);
});

test('a failed attempt to reopen capture reports the error and does not retry', async t => {
  const h = await recordingApp(t);
  await h.action('listen');
  h.run('microphone = "fail"');
  h.audio.capture.kill('SIGKILL');
  await settled(() => h.starts.mock.callCount() > 1 && !h.audio.capture && !h.run('audioBusy'));
  assert.equal(h.run('listening'), false);
  assert.equal(h.starts.mock.callCount(), 2);
  assert.ok(h.snapshot().problem);
});
