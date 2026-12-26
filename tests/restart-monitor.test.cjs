const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const testDirectory = require('./helpers/test-directory.cjs');

// Use Node as both the disposable main process and the relaunched app. No
// Electron instance, device permissions or real user profile are involved.
async function run(t, mode) {
  const root = await testDirectory(t, 'restart monitor');
  const report = path.join(root, 'restarted');
  writeFileSync(path.join(root, 'index.js'), `
    const { EventEmitter } = require('node:events');
    const { startRestartMonitor } = require(${JSON.stringify(require.resolve('../src/main/restart-monitor.cjs'))});
    const fs = require('node:fs');
    const mode = process.argv[2];
    process.type = 'browser';
    const app = new EventEmitter();
    app.hasSingleInstanceLock = () => mode !== 'second-instance';
    const win = new EventEmitter();
    const powerMonitor = new EventEmitter();
    const options = {
      app, environment: { root: __dirname, uiFixture: mode === 'fixture' },
      electron: { powerMonitor, BrowserWindow: { getAllWindows: () => [win] } },
      onShutdown: () => fs.appendFileSync('shutdown', '1'),
    };
    if (fs.existsSync('restarted')) {
      fs.appendFileSync('restarted', 'restart loop');
      process.exit(1);
    }
    const stop = startRestartMonitor(options);
    if (mode === 'quit') { stop(); stop(); }
    if (mode === 'shutdown') powerMonitor.emit('shutdown');
    if (mode === 'logout') win.emit('session-end');
    if (['quit', 'shutdown', 'logout'].includes(mode)) {
      if (powerMonitor.listenerCount('shutdown') || win.listenerCount('session-end')) process.exit(2);
    }
    if (process.argv.includes('--artemio-restarted')) {
      fs.appendFileSync('restarted', JSON.stringify([process.env.ELECTRON_RUN_AS_NODE, ...process.argv.slice(2)]) + '\\n');
    }
    fs.writeFileSync('armed', mode);
    process.kill(process.pid, 'SIGKILL');
  `);
  const result = spawnSync(process.execPath, [root, mode], {
    cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8', timeout: 5000,
  });
  assert.ok(existsSync(path.join(root, 'armed')), result.stderr);
  // Windows terminates without reporting POSIX signals to the parent.
  if (process.platform === 'win32') assert.notEqual(result.status, 0, result.stderr);
  else assert.equal(result.signal, 'SIGKILL', result.stderr);
  return { root, report };
}

test('a killed main process relaunches once without replaying the initial command', async t => {
  const { report } = await run(t, '--artemio-page=settings');
  for (let i = 0; i < 100 && !existsSync(report); i++) await delay(50);
  assert.ok(existsSync(report), 'expected a restart');
  await delay(1200);
  assert.equal(readFileSync(report, 'utf8'), '[null,"--artemio-restarted"]\n');
});

test('quit, OS shutdown, logout, fixtures and secondary launches never restart the app', async t => {
  const modes = ['quit', 'shutdown', 'logout', 'fixture', 'second-instance'];
  const results = await Promise.all(modes.map(mode => run(t, mode)));
  await delay(1200);
  for (const [index, { root, report }] of results.entries()) {
    const mode = modes[index];
    assert.equal(existsSync(report), false, mode);
    const shutdown = path.join(root, 'shutdown');
    if (mode === 'shutdown' || mode === 'logout') assert.equal(readFileSync(shutdown, 'utf8'), '1');
    else assert.equal(existsSync(shutdown), false, mode);
  }
});
