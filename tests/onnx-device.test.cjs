const assert = require('node:assert/strict');
const { test } = require('node:test');
const { inferenceSession } = require('../src/shared/onnx-device.cjs');

for (const failure of ['open', 'run', 'invalid', 'off', 'none']) {
  test('semantic inference selects bundled devices and recovers on CPU · ' + failure, async () => {
    const opened = [];
    const ort = {
      listSupportedBackends: () => [{ name: 'cuda', bundled: false }, { name: 'dml', bundled: true }],
      InferenceSession: { async create(file, config) {
        const [device] = config.executionProviders;
        opened.push(device);
        if (device === 'dml') {
          assert.equal(config.enableMemPattern, false);
          if (failure === 'open') throw new Error();
        }
        return {
          async run() {
            if (device === 'dml' && failure === 'run') throw new Error();
            return device === 'dml' && failure === 'invalid' ? NaN : 1;
          },
          async release() {},
        };
      } },
    };
    const session = await inferenceSession(ort, 'model', failure !== 'off', Number.isFinite);
    assert.equal(await session.run({}), 1);
    assert.equal(await session.run({}), 1);
    assert.deepEqual(opened, failure === 'off' ? ['cpu'] : failure === 'none' ? ['dml'] : ['dml', 'cpu']);
    await session.release();
  });
}
