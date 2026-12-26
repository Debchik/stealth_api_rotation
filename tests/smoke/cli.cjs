// npm run locales:build && node tests/smoke/cli.cjs
// Exercise the actual desktop lifecycle and separate CLI processes with a disposable profile.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');

async function run() {
  const root = join(__dirname, '../..');
  const dir = await fs.mkdtemp(join(tmpdir(), 'artemio-cli-smoke-'));
  const config = join(dir, 'artemio-cli.json');
  const env = { ...process.env, ARTEMIO_DATA_DIR: dir };
  const app = spawn(require('electron'), [root, '--ui-fixture', '--enable-cli'], { env, stdio: 'inherit' });
  const exited = once(app, 'exit');
  const command = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      join(root, 'src/cli/index.cjs'), '--json', ...args,
    ], { env, cwd: dir, timeout: 15000 });
    return JSON.parse(stdout);
  };
  const timeout = setTimeout(() => app.kill('SIGKILL'), 120000);
  try {
    for (let i = 0; i < 200; i++) {
      if (await fs.stat(config).catch(() => null)) break;
      assert.equal(app.exitCode, null);
      await delay(100);
    }
    await fs.access(config);
    const { sessionId } = await command('status');
    assert.equal((await command('launch')).sessionId, sessionId);
    assert.equal((await command('chats'))[0].id, sessionId);
    assert.equal((await command('open', 'history')).window, 'dashboard');
    for (const view of ['mini', 'compact', 'full']) assert.equal((await command('show', view)).window, view);
    assert.equal((await command('hide')).window, 'hidden');
    assert.equal((await command('mode', 'interview')).mode, 'interview');
    assert.notEqual((await command('new')).sessionId, sessionId);
    assert.equal((await command('chat', sessionId)).sessionId, sessionId);
    assert.ok((await command('export')).text.includes(require('../../src/conversation/preview.json').question));
    assert.deepEqual(await command('quit'), { quitting: true });
    assert.deepEqual(await exited, [0, null]);
    await assert.rejects(fs.stat(config), { code: 'ENOENT' });
    console.log('CLI smoke test passed.');
  } finally {
    clearTimeout(timeout);
    if (app.exitCode === null && app.signalCode === null) app.kill('SIGKILL');
    await exited;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
