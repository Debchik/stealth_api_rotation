const { parentPort, workerData } = require('node:worker_threads');
const { readWav, RATE } = require('../pcm.cjs');
const { analyzeVoices, SpeakerTracker } = require('../diarization.cjs');
const { communityModel } = require('./diarization-models.cjs');

const windows = [];
let clips = [], size = 0, model;

async function flush() {
  if (!size) return;
  model ??= await communityModel(workerData.cache, workerData.hardwareAcceleration);
  const audio = new Float32Array(size);
  const spans = [];
  let offset = 0;
  for (const { samples, at } of clips) {
    audio.set(samples, offset);
    spans.push({ at, start: offset, end: offset + samples.length });
    offset += samples.length;
  }
  clips = [];
  size = 0;
  const { clean, profiles } = await analyzeVoices(model, audio);
  // Only short-lived vectors and intervals survive a processed window.
  windows.push({ clean, profiles, spans });
}

function reconcile() {
  const tracker = new SpeakerTracker();
  const turns = [];
  // Learn from long clear speech first, so later remarks can identify earlier
  // short ones. The concatenated audio clock excludes pauses between clips.
  const strongest = window => Math.max(0, ...window.profiles.map(profile => profile.length));
  windows.sort((a, b) => strongest(b) - strongest(a));
  for (const { clean, profiles, spans } of windows) {
    const ids = tracker.match(profiles);
    for (const region of clean) {
      const speaker = ids.get(region.speaker);
      if (!speaker) continue;
      for (const span of spans) {
        const start = Math.max(span.start, region.start), end = Math.min(span.end, region.end);
        if (start < end) turns.push({ speaker,
          start: span.at + (start - span.start) / RATE, end: span.at + (end - span.start) / RATE });
      }
    }
  }
  return turns.sort((a, b) => a.start - b.start);
}

async function processMessage({ bytes, at, finish }) {
  if (finish) {
    await flush();
    parentPort.postMessage({ turns: reconcile() });
    return;
  }
  const samples = readWav(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  clips.push({ samples, at });
  size += samples.length;
  if (size >= 45 * RATE) await flush();
  parentPort.postMessage({ consumed: bytes.length });
}

let queue = Promise.resolve();
parentPort.on('message', message => {
  queue = queue.then(() => processMessage(message)).catch(() => parentPort.postMessage({ error: true }));
});
