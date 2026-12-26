const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const { readWindowText } = require('../src/main/window-reader.cjs');

const target = { kind: 'window', id: 'window:42:0', name: 'Untrusted --title; $(echo bad)' };
const both = { selection: true, document: true };

test('AT-SPI reads a synthetic editor only while X11 confirms the same window identity', t => {
  const [command, ...args] = process.platform === 'win32' ? ['py.exe', '-3'] : ['python3'];
  const result = spawnSync(command, [...args, '-IB', join(__dirname, 'native/window_text_linux.py')], { encoding: 'utf8' });
  if (result.error?.code === 'ENOENT') return t.skip('Python 3 is unavailable');
  assert.equal(result.status, 0, result.stderr);
});

function fixture(platform, result) {
  const calls = [];
  return {
    calls, [platform]: true, root: 'app', captureBinary: 'capture',
    async runFile(...args) {
      calls.push(args);
      if (result instanceof Error) throw result;
      return { stdout: typeof result === 'string' ? result : JSON.stringify(result) };
    },
  };
}

test('window text is opt-in and limited to an exact external window handle', async () => {
  const environment = fixture('macOS', { document: 'secret' });
  assert.deepEqual(await readWindowText(environment, target, {}), {});
  assert.deepEqual(await readWindowText(environment, target, { selection: 1, document: 'false' }), {});
  for (const invalid of [undefined, { kind: 'screen', id: target.id }, ...[
    '', 'window:0:0', 'window:42:1', 'window:42:0,43', 'window:42:0 --document',
    'window:4294967296:0', 'window:-1:0', 'window:042:0', [target.id],
  ].map(id => ({ ...target, id }))]) {
    assert.deepEqual(await readWindowText(environment, invalid, both), { unavailable: 'not-found' });
  }
  assert.equal(environment.calls.length, 0);
});

test('only requested text leaves the reader, without trimming or translation', async () => {
  const selection = ' \r\nСлово 🪶 \t';
  const document = '  Длинный текст\n';
  const path = '/tmp/Новый.txt';
  for (const platform of ['macOS', 'windows', 'linux']) {
    const environment = fixture(platform, { selection, document, path, title: 'other window' });
    assert.deepEqual(await readWindowText(environment, target, { selection: true }), { selection });
    assert.deepEqual(await readWindowText(environment, target, { document: true }),
      platform === 'macOS' ? { document, path } : { document });
    assert.deepEqual(await readWindowText(environment, target, both),
      platform === 'macOS' ? { selection, document, path } : { selection, document });
    assert.equal(environment.calls.length, 3);
    for (const [command, args, options] of environment.calls) {
      assert.equal(command, platform === 'linux' ? '/usr/bin/python3' : environment.captureBinary);
      if (platform === 'linux') assert.deepEqual(args.slice(0, 3),
        ['-I', '-B', join('app', 'src', 'knowledge', 'window_text_linux.py')]);
      assert.deepEqual(args.slice(platform === 'linux' ? 3 : 0, platform === 'linux' ? 5 : 2),
        ['--window-text', target.id]);
      assert.ok(!args.includes(target.name));
      assert.ok(!options.shell && options.timeout > 0 && options.maxBuffer > 0);
    }
    assert.equal(environment.calls[0][1].includes('--document'), false);
    assert.equal(environment.calls[1][1].includes('--selection'), false);
    assert.deepEqual(environment.calls[2][1].slice(-2), ['--selection', '--document']);
  }
});

test('permission failures, corrupt replies and unsupported platforms never expose unrelated data', async () => {
  for (const unavailable of ['permission', 'protected', 'not-found', 'unsupported']) {
    const environment = fixture('macOS', { unavailable, selection: 'secret' });
    assert.deepEqual(await readWindowText(environment, target, both), { unavailable });
  }
  for (const reply of [new Error('secret'), 'corrupt', null, { path: 'file:///tmp/test' },
    { path: '//remote/test' }, { path: '/tmp/\u0000' }, { unavailable: 'secret' }, { document: 22 }]) {
    assert.deepEqual(await readWindowText(fixture('macOS', reply), target, both), { unavailable: 'unavailable' });
  }
  const wayland = { ...fixture('linux', {}), wayland: true };
  assert.deepEqual(await readWindowText(wayland, target, both), { unavailable: 'unsupported' });
  assert.equal(wayland.calls.length, 0);
  const missing = Object.assign(new Error('missing helper'), { code: 'ENOENT' });
  assert.deepEqual(await readWindowText(fixture('windows', missing), target, both), { unavailable: 'unsupported' });
});

test('oversized UTF-16 input is rejected without losing the other requested field', async () => {
  const document = '🚲'.repeat(50_000);
  assert.deepEqual(await readWindowText(fixture('windows', { document }), target, both), { document });
  assert.deepEqual(await readWindowText(fixture('windows', { document: document + 'x' }), target, both),
    { unavailable: 'too-large' });
  assert.deepEqual(await readWindowText(fixture('macOS', { document: document + 'x', selection: 'ok' }), target, both),
    { unavailable: 'too-large', selection: 'ok' });
  assert.deepEqual(await readWindowText(fixture('linux', { unavailable: 'too-large', document }), target, both),
    { unavailable: 'too-large', document });
});
