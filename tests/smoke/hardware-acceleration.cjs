// Run separately from the offline suite. The first run downloads Community-1
// unless ARTEMIO_TEST_SPEECH_CACHE points to an existing models directory.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { communityModel } = require('../../src/speech/workers/diarization-models.cjs');
const { suppressEcho } = require('../../src/speech/echo.cjs');
const { RATE } = require('../../src/speech/pcm.cjs');

const cache = process.env.ARTEMIO_TEST_SPEECH_CACHE || path.resolve('.build', 'test-models');

function median(times) {
  return times.sort((a, b) => a - b)[Math.floor(times.length / 2)].toFixed(2);
}

test('Community-1 voice vectors stay close to CPU across clip lengths', async t => {
  const clip = seconds => Float32Array.from({ length: RATE * seconds }, (_, i) =>
    0.1 * Math.sin(i * 0.052 + 0.3 * Math.sin(i / 800)) + 0.04 * Math.sin(i * 0.21));
  const clips = [0.7, 3, 6, 9.5].map(clip);
  const runs = [];
  for (const enabled of [false, true]) {
    const start = performance.now();
    const model = await communityModel(cache, enabled);
    await model.embed(clips[1]);
    const startup = performance.now() - start;
    if (!enabled) assert.equal(model.provider, 'cpu');
    const vectors = [];
    for (const samples of clips) {
      const vector = await model.embed(samples);
      assert.equal(vector.length, 256);
      assert.ok(vector.every(Number.isFinite));
      vectors.push(vector);
    }
    runs.push({ model, enabled, vectors, startup, times: [] });
  }
  // Alternate providers so changing system load affects both measurements.
  for (let i = 0; i < 25; i++) {
    for (const { model, times } of runs) {
      const before = performance.now();
      await model.embed(clips[1]);
      if (i >= 4) times.push(performance.now() - before);
    }
  }
  for (const { model, enabled, startup, times } of runs) {
    t.diagnostic(`${enabled ? 'Auto' : 'CPU'} (${model.provider}), load + first embedding ${startup.toFixed(0)} ms, warm 3 s clip median ${median(times)} ms`);
  }
  for (const [i, a] of runs[0].vectors.entries()) {
    const b = runs[1].vectors[i];
    const cosine = a.reduce((sum, value, j) => sum + value * b[j], 0) / (Math.hypot(...a) * Math.hypot(...b));
    assert.ok(cosine > 0.999, `Clip ${i} cosine ${cosine}`);
  }
});

test('echo suppression preserves local audio during unrelated playback', t => {
  let seed = 42;
  const noise = length => Float32Array.from({ length }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 2 ** 31 - 1) * 0.1;
  });
  const mic = noise(RATE), reference = noise(1.7 * RATE);
  const times = [[], []];
  for (let i = 0; i < 20; i++) {
    for (const mode of [0, 1]) {
      const start = performance.now();
      const result = suppressEcho(mic, reference, !!mode);
      if (i >= 5) times[mode].push(performance.now() - start);
      assert.equal(result.changed, false);
      assert.equal(result.silent, false);
    }
  }
  t.diagnostic(`Warm 1 s clip median, scalar ${median(times[0])} ms, auto ${median(times[1])} ms`);
});
