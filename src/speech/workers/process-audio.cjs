const { parentPort, workerData } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { PlaybackReference, suppressEcho } = require('../echo.cjs');
const { RATE, decodePcm, readWav, writeWav } = require('../pcm.cjs');
const { createDiarizer } = require('./diarization-models.cjs');

let reference = new PlaybackReference();
let diarizer, loading, firstSpeaker = 1, scope = Symbol('unset');
let queue = Promise.resolve();
const emit = message => parentPort.postMessage(message);

function prepareDiarization() {
  if (diarizer || loading) return;
  loading = createDiarizer(workerData).then(model => {
    diarizer = model;
    diarizer.reset(firstSpeaker);
    emit({ type: 'diarization-ready', provider: diarizer.model.provider });
  }).catch(error => emit({ type: 'diarization-error', message: error.message })).finally(() => { loading = null; });
}

async function label({ id, file, wordAligned }) {
  const samples = readWav(readFileSync(file));
  const turns = await diarizer.turns(samples);
  emit({ id, provider: diarizer.model.provider, turns: turns.map(({ start, end, speaker }) => ({
    speaker, offset: start / RATE, duration: (end - start) / RATE,
    audio: turns.length > 1 && !wordAligned ? writeWav(samples.subarray(start, end)) : undefined,
  })) });
}

parentPort.on('message', message => {
  const { type, id, file, at, pcm, diarization, speaker, sessionId } = message;
  if (type === 'prepare') return prepareDiarization();
  if (type === 'setup') {
    reference = new PlaybackReference();
    if (sessionId !== scope) {
      scope = sessionId;
      firstSpeaker = speaker;
      diarizer?.reset(firstSpeaker);
    }
    if (diarization) prepareDiarization();
    return;
  }
  if (type === 'reference') {
    reference.append(at, decodePcm(Buffer.from(pcm, 'base64')));
    return;
  }
  if (type === 'diarization') {
    // Voice identities depend on capture order. Do not block echo messages
    // while Core ML or ONNX is running an asynchronous prediction.
    queue = queue.then(() => label(message)).catch(error => {
      emit({ id, error: error.message });
      emit({ type: 'diarization-error' });
      diarizer?.model.close?.();
      diarizer = null;
    });
    return;
  }
  try {
    const samples = readWav(typeof file === 'string' ? readFileSync(file) : Buffer.from(file));
    const playback = reference.forMicrophone(at, samples.length);
    const result = playback && suppressEcho(samples, playback, workerData.hardwareAcceleration);
    emit({ id, skip: result?.silent, audio: result?.changed && !result.silent ? writeWav(result.samples) : undefined });
  } catch (error) {
    emit({ id, error: error.message });
  }
});
