const { RATE } = require('./pcm.cjs');

const MIN_EMBEDDING_SAMPLES = 0.6 * RATE;
const MIN_NEW_SPEAKER_SAMPLES = 3 * RATE;
const MATCH_SIMILARITY = 0.55;
const STRONG_SIMILARITY = 0.75;
const DISTINCT_SIMILARITY = 0.40;
const MATCH_MARGIN = 0.08;

// Model times are in seconds. Use half-open sample intervals everywhere else.
function regionsFor(segments, length) {
  if (!Array.isArray(segments) || segments.length > 10000) throw new Error('Invalid speaker segments');
  const regions = [];
  for (const { start, end, speaker } of segments) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start ||
        !(Number.isInteger(speaker) || (typeof speaker === 'string' && speaker))) {
      throw new Error('Invalid speaker segment');
    }
    const a = Math.max(0, Math.round(start * RATE)), b = Math.min(length, Math.round(end * RATE));
    if (b > a) regions.push({ start: a, end: b, speaker });
  }
  return regions.sort((a, b) => a.start - b.start || b.end - a.end);
}

// Count active voices before filling pauses or partitioning overlaps. Even a
// fully nested interruption must be removed from the longer voice sample.
function cleanTurns(regions) {
  const events = regions.flatMap(({ start, end, speaker }) => [[start, speaker, 1], [end, speaker, -1]]);
  events.sort((a, b) => a[0] - b[0]);
  const active = new Map(), clean = [];
  let previous = 0;
  for (const [time, speaker, delta] of events) {
    if (previous < time && active.size === 1) {
      clean.push({ start: previous, end: time, speaker: active.keys().next().value });
    }
    const count = (active.get(speaker) || 0) + delta;
    if (count) active.set(speaker, count);
    else active.delete(speaker);
    previous = time;
  }
  return clean;
}

function voiceClips(samples, clean) {
  const groups = new Map();
  for (const { start, end, speaker } of clean) {
    if (!groups.has(speaker)) groups.set(speaker, { speaker, clips: [], length: 0 });
    const group = groups.get(speaker);
    // Keep embedding memory and inference bounded on long monologues.
    const clip = samples.subarray(start, Math.min(end, start + 10 * RATE - group.length));
    if (!clip.length) continue;
    group.clips.push(clip);
    group.length += clip.length;
  }
  return [...groups.values()].filter(g => g.length >= MIN_EMBEDDING_SAMPLES)
    .sort((a, b) => Math.min(b.length, MIN_NEW_SPEAKER_SAMPLES) - Math.min(a.length, MIN_NEW_SPEAKER_SAMPLES))
    .map(({ speaker, clips, length }) => {
      const audio = new Float32Array(length);
      let offset = 0;
      for (const clip of clips) { audio.set(clip, offset); offset += clip.length; }
      return { speaker, audio };
    });
}

function partition(regions, length, identities) {
  const turns = [];
  for (const region of regions) {
    const last = turns.at(-1);
    if (last?.speaker === region.speaker) last.end = Math.max(last.end, region.end);
    else if (!last || region.end > last.end) turns.push({ ...region });
  }
  // Cover the original PCM once, including speech missed by the model.
  const labeled = [];
  for (const [index, turn] of turns.entries()) {
    const end = index + 1 < turns.length ? Math.round((turn.end + turns[index + 1].start) / 2) : length;
    const speaker = identities.get(turn.speaker);
    const previous = labeled.at(-1);
    if (previous && previous.speaker === speaker) previous.end = end;
    else labeled.push({ start: previous?.end ?? 0, end, speaker });
  }
  return labeled;
}

function normalize(vector) {
  if (!vector?.length) return null;
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return length > 0 && Number.isFinite(length) ? vector.map(value => value / length) : null;
}

class SpeakerTracker {
  constructor(firstSpeaker = 1) { this.reset(firstSpeaker); }
  reset(firstSpeaker) {
    this.nextSpeaker = firstSpeaker;
    this.centroids = new Map();
    this.candidates = [];
  }

  // Several brief replies can provide enough evidence together. Never reserve
  // a number on an isolated interjection, or keep the audio for this purpose.
  rememberShortVoice(vector, length) {
    const index = this.candidates.findIndex(candidate =>
      candidate.vector.reduce((sum, value, i) => sum + value * vector[i], 0) >= STRONG_SIMILARITY);
    if (index >= 0) {
      const previous = this.candidates.splice(index, 1)[0];
      vector = normalize(previous.vector.map((value, i) => value * previous.length + vector[i] * length));
      length += previous.length;
    }
    if (length >= MIN_NEW_SPEAKER_SAMPLES) return vector;
    this.candidates.push({ vector, length });
    if (this.candidates.length > 16) this.candidates.shift();
  }

  identify(vector, length, used) {
    let best, similarity = -Infinity, second = -Infinity;
    for (const [speaker, centroid] of this.centroids) {
      const score = centroid.reduce((sum, value, i) => sum + value * vector[i], 0);
      if (score > similarity) {
        second = similarity;
        similarity = score;
        best = speaker;
      } else {
        second = Math.max(second, score);
      }
    }
    const enoughAudio = length >= MIN_NEW_SPEAKER_SAMPLES;
    if (similarity < MATCH_SIMILARITY) {
      if (similarity >= DISTINCT_SIMILARITY || this.centroids.size >= 32) return undefined;
      if (!enoughAudio) vector = this.rememberShortVoice(vector, length);
      if (!vector) return undefined;
      const speaker = this.nextSpeaker++;
      this.centroids.set(speaker, vector);
      return speaker;
    }
    // The local model can split a single voice. A short cluster or one that
    // duplicates an assigned identity needs a stronger match.
    const alreadyAssigned = used.has(best);
    if (similarity - second < MATCH_MARGIN || ((!enoughAudio || alreadyAssigned) && similarity < STRONG_SIMILARITY)) return undefined;
    if (enoughAudio && !alreadyAssigned && similarity >= STRONG_SIMILARITY) {
      const updated = this.centroids.get(best).map((value, i) => 0.8 * value + 0.2 * vector[i]);
      const norm = Math.sqrt(updated.reduce((sum, value) => sum + value * value, 0));
      this.centroids.set(best, updated.map(value => value / norm));
    }
    return best;
  }

  match(profiles) {
    const identities = new Map(), used = new Set();
    for (const { speaker, vector, length } of profiles) {
      const id = vector && this.identify(vector, length, used);
      if (id) {
        identities.set(speaker, id);
        used.add(id);
      }
    }
    return identities;
  }
}

async function analyzeVoices(model, samples) {
  const regions = regionsFor(await model.segment(samples), samples.length);
  const clean = cleanTurns(regions);
  const profiles = [];
  for (const { speaker, audio } of voiceClips(samples, clean)) {
    const vector = normalize(await model.embed(audio));
    if (vector) profiles.push({ speaker, vector, length: audio.length });
  }
  return { regions, clean, profiles };
}

class LocalDiarization extends SpeakerTracker {
  constructor(model) {
    super();
    this.model = model;
  }

  async turns(samples) {
    if (samples.length < MIN_EMBEDDING_SAMPLES) return [];
    const { regions, profiles } = await analyzeVoices(this.model, samples);
    return partition(regions, samples.length, this.match(profiles));
  }
}

class SpeakerDiarization extends SpeakerTracker {
  constructor({ OfflineSpeakerDiarization, SpeakerEmbeddingExtractor }, segmentationModel, embeddingModel) {
    super();
    const embedding = { model: embeddingModel, numThreads: 2, provider: 'cpu' };
    this.model = new OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: segmentationModel }, numThreads: 2, provider: 'cpu' },
      embedding,
      clustering: { numClusters: -1, threshold: 0.5 },
      minDurationOn: 0.3,
      minDurationOff: 0.35,
    });
    this.extractor = new SpeakerEmbeddingExtractor(embedding);
  }
  embedding(samples) {
    const stream = this.extractor.createStream();
    stream.acceptWaveform({ samples, sampleRate: RATE });
    stream.inputFinished();
    if (!this.extractor.isReady(stream)) return null;
    // Electron does not allow the native addon's external ArrayBuffers.
    const vector = this.extractor.compute(stream, false);
    return normalize(vector);
  }

  turns(samples) {
    if (samples.length < MIN_EMBEDDING_SAMPLES) return [];
    const regions = regionsFor(this.model.process(samples), samples.length);
    const profiles = voiceClips(samples, cleanTurns(regions)).map(({ speaker, audio }) =>
      ({ speaker, vector: this.embedding(audio), length: audio.length }));
    return partition(regions, samples.length, this.match(profiles));
  }
}

module.exports = { SpeakerDiarization, SpeakerTracker, LocalDiarization, analyzeVoices, cleanTurns, regionsFor };
