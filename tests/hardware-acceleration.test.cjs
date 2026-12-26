const test = require('node:test');
const assert = require('node:assert/strict');
const { speakerRuntime } = require('../src/speech/workers/speaker-runtime.cjs');
const { suppressEcho } = require('../src/speech/echo.cjs');
const { RATE } = require('../src/speech/pcm.cjs');

const embedding = 'embedding-resnet34.onnx';
const segmentation = 'segmentation-3.0.onnx';

function runtime(backends, open = () => ({})) {
  const calls = [];
  return {
    calls,
    listSupportedBackends: () => backends.map(name => ({ name, bundled: true })),
    InferenceSession: { async create(file, options) {
      calls.push({ file, ...options });
      return open(options.executionProviders[0]);
    } },
  };
}

test('Community-1 shares one accelerated voice encoder and keeps segmentation on CPU', async () => {
  const ort = runtime(['cpu', 'webgpu', 'coreml']);
  const { InferenceSession } = speakerRuntime(ort, embedding);
  const options = { graphOptimizationLevel: 'all' };
  await InferenceSession.create(segmentation, options);
  const encoder = await InferenceSession.create(embedding, options);
  assert.equal(await InferenceSession.create(embedding), encoder);
  assert.deepEqual(ort.calls, [
    { file: segmentation, ...options, intraOpNumThreads: 2, interOpNumThreads: 1, executionProviders: ['cpu'] },
    { file: embedding, ...options, intraOpNumThreads: 2, interOpNumThreads: 1, executionProviders: ['coreml', 'cpu'] },
  ]);
});

test('a disabled or unavailable accelerator never prevents CPU inference', async () => {
  for (const [enabled, backends] of [[false, ['coreml']], [true, ['cpu']], [true, null]]) {
    const ort = runtime(backends);
    if (!backends) ort.listSupportedBackends = () => { throw new Error('No driver'); };
    const { InferenceSession } = speakerRuntime(ort, embedding, enabled);
    await InferenceSession.create(embedding);
    assert.deepEqual(ort.calls.map(call => call.executionProviders), [['cpu']]);
  }
});

test('a bundled provider can run multiple clip lengths without loading a second session', async () => {
  const output = { embeddings: { data: new Float32Array(256).fill(0.25) } };
  const ort = runtime(['webgpu', 'cpu'], () => ({ async run() { return output; } }));
  const adapter = speakerRuntime(ort, embedding);
  const encoder = await adapter.InferenceSession.create(embedding);
  for (const frames of [67, 280, 997]) {
    assert.equal(await encoder.run({ fbank_features: { dims: [1, frames, 80] } }), output);
  }
  assert.equal(adapter.provider, 'webgpu');
  assert.equal(ort.calls.length, 1);
});

test('if the native provider fails to open, CPU retries with the original session options', async () => {
  for (const provider of ['coreml', 'dml', 'cuda', 'webgpu']) {
    const ort = runtime(['cpu', provider], name => {
      if (name !== 'cpu') throw new Error('No device');
    });
    const { InferenceSession } = speakerRuntime(ort, embedding);
    await InferenceSession.create(embedding, { graphOptimizationLevel: 'all' });
    assert.deepEqual(ort.calls.map(call => call.executionProviders), [[provider, 'cpu'], ['cpu']]);
    if (provider === 'dml') {
      assert.equal(ort.calls[0].enableMemPattern, false);
      assert.equal(ort.calls[0].executionMode, 'sequential');
    }
    assert.equal(ort.calls[1].enableMemPattern, undefined);
    assert.equal(ort.calls[1].graphOptimizationLevel, 'all');
  }
});

test('a failed or unusable prediction retries the same audio once and stays on CPU', async () => {
  for (const failure of ['device lost', 'invalid values', 'zero vector', 'truncated']) {
    const feeds = { fbank_features: { dims: [1, 200, 80] } };
    const predictions = [];
    let released = 0;
    const output = { embeddings: { data: new Float32Array(256).fill(0.5) } };
    const ort = runtime(['coreml'], name => ({
      async run(input) {
        assert.equal(input, feeds);
        predictions.push(name);
        if (name === 'cpu') return output;
        if (failure === 'device lost') throw new Error(failure);
        const data = new Float32Array(failure === 'truncated' ? 200 : 256);
        return { embeddings: { data: data.fill(failure === 'invalid values' ? NaN : failure === 'zero vector' ? 0 : 1) } };
      },
      async release() { released++; },
    }));
    const adapter = speakerRuntime(ort, embedding);
    const session = await adapter.InferenceSession.create(embedding);
    assert.equal(adapter.provider, 'coreml');
    assert.equal(await session.run(feeds), output);
    assert.equal(adapter.provider, 'cpu');
    const shared = await adapter.InferenceSession.create(embedding);
    assert.equal(await shared.run(feeds), output);
    assert.equal(released, 1);
    assert.deepEqual(predictions, ['coreml', 'cpu', 'cpu']);
    assert.equal(ort.calls.length, 2);
  }
});

test('a CPU inference error still reaches the existing speaker error handler', async () => {
  const ort = runtime(['dml'], name => ({ async run() { throw new Error(name); }, async release() {} }));
  const { InferenceSession } = speakerRuntime(ort, embedding);
  const session = await InferenceSession.create(embedding);
  await assert.rejects(session.run({}), /^Error: cpu$/);
  assert.equal(ort.calls.length, 2);
});

test('echo suppression still works when SIMD compilation is unavailable', t => {
  const compiler = t.mock.method(WebAssembly, 'Module', function () {
    throw new WebAssembly.CompileError('SIMD unsupported');
  });
  const mic = Float32Array.from({ length: 1920 }, (_, i) => 0.1 * Math.sin(i * 0.21));
  const reference = new Float32Array(mic.length + RATE * 0.7);
  reference.set(mic, 6400);
  const expected = suppressEcho(mic, reference, false);
  assert.ok(expected.silent);
  assert.deepEqual(suppressEcho(mic, reference), expected);
  assert.deepEqual(suppressEcho(mic, reference), expected);
  assert.equal(compiler.mock.callCount(), 1);
});
