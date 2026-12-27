const { test } = require('node:test');
const assert = require('node:assert/strict');

test('Community-1 features match the pinned model for short, overlapping and unaligned windows', async () => {
  const { pyannoteFbank: reference } = await import('diarization-js/audio/fbank');
  const { pyannoteFbank, withFeatureCache } = require('../src/speech/workers/community-features.cjs');
  let seed = 43;
  const pcm = Float32Array.from({ length: 192000 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 31 - 1;
  });
  const compare = input => assert.deepStrictEqual(pyannoteFbank(input), reference(input));
  for (const n of [0, 399, 400, 559, 560, 1600]) compare(pcm.subarray(0, n));
  await withFeatureCache(pcm, () => {
    for (const start of [0, 16000, 32000, 123, 321, 481]) compare(pcm.subarray(start, start + 160000));
  });
  await assert.rejects(withFeatureCache(pcm, async () => {
    compare(pcm.subarray(0, 16000));
    throw Error('abort');
  }), /abort/);
  pcm.fill(0);
  compare(pcm.subarray(0, 16000));
});

test('the Community-1 pipeline uses the optimized extractor without changing the public library', async t => {
  const local = require('../src/speech/workers/community-features.cjs');
  const features = t.mock.method(local, 'pyannoteFbank');
  const { DiarizationPipeline } = await import('../src/speech/workers/community-pipeline.mjs');
  const upstream = await import('diarization-js');
  assert.notEqual(upstream.pyannoteFbank, local.pyannoteFbank);
  const samples = new Float32Array(16000);
  const segmentation = { run: async () => ({ numChunks: 1, numFrames: 100, numLocalSpeakers: 1,
    chunkStarts: [0], windowSamples: samples.length, data: new Uint8Array(100).fill(1) }) };
  const embeddings = { embedBatch: async requests => {
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].fbank, upstream.pyannoteFbank(samples).data);
    throw Error('reached encoder');
  } };
  const pipeline = new DiarizationPipeline(segmentation, embeddings, null, { windowSec: 1, sampleRate: 16000, minFbankFrames: 45 });
  await assert.rejects(pipeline.run(samples, 16000), /reached encoder/);
  assert.equal(features.mock.callCount(), 1);
});
