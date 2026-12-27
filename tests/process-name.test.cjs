const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { launchName, bindWindowTitle, windowsLauncher } = require('../src/main/process-name.cjs');
const { restorePreferences } = require('../src/main/preferences.cjs');
const { APP_NAME } = require('../src/shared/branding.cjs');
const scenario = require('./helpers/app-scenario.cjs');
const testDirectory = require('./helpers/test-directory.cjs');

const random = { processNameMode: 'random' };

test('only the choice and the custom window title persist across launches', async () => {
  const app = scenario();
  const original = app.snapshot().preferences;
  assert.equal(original.processNameMode, 'default');
  assert.equal(original.customWindowTitle, '');
  const invalid = restorePreferences({ processNameMode: 'other', customWindowTitle: 1 });
  assert.equal(invalid.processNameMode, 'default');
  assert.equal(invalid.customWindowTitle, '');
  await app.action('preferences', { ...random, customWindowTitle: '  Встреча\0\n\u202e  ' });
  await app.action('preferences', { processNameMode: '../bad', customWindowTitle: [] });
  const runtime = { platform: 'darwin' };
  const name = launchName({}, app.snapshot().preferences, runtime);
  app.application.lifecycle.state.launchName = name;
  await app.action('new');
  await app.action('preferences', { contentProtection: true });
  assert.deepEqual(app.snapshot().launchName, name);
  assert.equal(await app.run('flush()'), true);
  const saved = await app.historyStore.load({});
  assert.equal(saved.preferences.processNameMode, 'random');
  assert.equal(saved.preferences.customWindowTitle, 'Встреча');
  assert.ok(!JSON.stringify(saved).includes(name.title));
  assert.equal(restorePreferences({ customWindowTitle: 'a'.repeat(100) }).customWindowTitle.length, 60);
});

test('custom changes native window titles, including repeated renderer updates, without changing the process', () => {
  const runtime = { platform: 'darwin', title: 'original' };
  const customWindowTitle = 'Встреча $&';
  const window = Object.assign(new EventEmitter(), {
    title: APP_NAME, getTitle() { return this.title; }, setTitle(value) { this.title = value; },
  });
  for (const mode of ['default', 'invalid', 'custom']) {
    const name = launchName({}, { processNameMode: mode, customWindowTitle }, runtime);
    bindWindowTitle(window, name.title);
    assert.equal(window.title, mode === 'custom' ? customWindowTitle : APP_NAME);
    assert.equal(runtime.title, 'original');
  }
  assert.equal(window.listenerCount('page-title-updated'), 1);
  let prevented = 0;
  for (const value of ['Чат · ' + APP_NAME, APP_NAME]) {
    window.emit('page-title-updated', { preventDefault() { prevented++; } }, value);
    assert.equal(window.title, value.replace(APP_NAME, () => customWindowTitle));
  }
  assert.equal(prevented, 2);
});

test('two actual launches give the main process distinct OS-visible names', {
  skip: !['darwin', 'linux'].includes(process.platform),
}, () => {
  const script = `
    const { launchName } = require(${JSON.stringify(require.resolve('../src/main/process-name.cjs'))});
    const { execFileSync } = require('node:child_process');
    const name = launchName({}, {processNameMode: 'random'});
    const field = process.platform === 'linux' ? 'comm=' : 'args=';
    const visible = execFileSync('ps', ['-p', String(process.pid), '-o', field], {encoding:'utf8'}).trim();
    console.log(JSON.stringify({name, visible}));
  `;
  const run = () => {
    const { name, visible } = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
    assert.match(visible, /^[a-f0-9]{12}$/);
    assert.equal(name.processName, visible);
    assert.equal(name.title, visible);
    return visible;
  };
  assert.notEqual(run(), run());
});

test('Windows uses a fresh link to its own executable once, preserving launch arguments and the original shortcut', async t => {
  const root = await testDirectory(t, 'process name');
  const exe = path.join(root, 'artemio.exe');
  const other = path.join(root, 'abcd1234abcd.exe');
  fs.writeFileSync(exe, 'original');
  fs.writeFileSync(other, 'unrelated');
  const stale = path.join(root, 'artemio-aaaaaaa.exe');
  fs.linkSync(exe, stale);
  const userLink = path.join(root, 'fedcba654321.exe');
  fs.linkSync(exe, userLink);
  const records = path.join(root, 'process-links');
  fs.mkdirSync(records);
  fs.writeFileSync(path.join(records, 'artemio-aaaaaaa'), '');
  fs.writeFileSync(path.join(records, 'abcd1234abcd'), '');
  fs.writeFileSync(path.join(records, 'artemio'), '');
  const runtime = { platform: 'win32', execPath: exe, argv: [exe, '--enable-cli', '--artemio-page=settings'] };
  const relaunch = t.mock.fn();
  const app = { isPackaged: true, relaunch, getPath: () => root };
  assert.deepEqual(launchName(app, { ...random, customWindowTitle: '../other' }, runtime), { relaunch: true });
  assert.ok(!fs.existsSync(stale));
  assert.equal(fs.readFileSync(other, 'utf8'), 'unrelated');
  assert.ok(fs.existsSync(userLink));
  assert.equal(windowsLauncher(other), other);
  const [{ execPath, args }] = relaunch.mock.calls[0].arguments;
  assert.equal(path.dirname(execPath), root);
  assert.match(path.basename(execPath), /^[a-f0-9]{12}\.exe$/);
  assert.equal(windowsLauncher(execPath), exe);
  assert.deepEqual(args.slice(0, 2), runtime.argv.slice(1));
  const named = launchName(app, random, { ...runtime, execPath, argv: [execPath, ...args] });
  assert.deepEqual(named, { title: path.parse(execPath).name, processName: path.basename(execPath) });
  assert.equal(launchName(app, random, { ...runtime, argv: [exe, ...args] }).failed, true);
  assert.equal(relaunch.mock.callCount(), 1);
  launchName(app, { processNameMode: 'custom', customWindowTitle: 'test' }, runtime);
  assert.equal(relaunch.mock.callCount(), 1);
  assert.ok(!fs.existsSync(execPath));
  assert.equal(fs.readFileSync(exe, 'utf8'), 'original');
});

test('Windows tasklist reports the linked image name of a running process', {
  skip: process.platform !== 'win32',
}, async t => {
  // Use a disposable Node executable so the check needs neither a packaged
  // Electron build nor a copy of the user's profile.
  const root = await testDirectory(t, 'process image');
  const exe = path.join(root, 'artemio.exe');
  fs.copyFileSync(process.execPath, exe);
  const script = `
    const { launchName } = require(${JSON.stringify(require.resolve('../src/main/process-name.cjs'))});
    const { execFileSync } = require('node:child_process');
    let next;
    const app = { isPackaged: true, getPath: () => process.cwd(), relaunch: options => { next = options; } };
    const name = launchName(app, {processNameMode: 'random'});
    if (next) console.log(JSON.stringify(next));
    else {
      const task = execFileSync('tasklist.exe', ['/fi', 'PID eq ' + process.pid, '/fo', 'csv', '/nh']);
      console.log(JSON.stringify({name, visible: task.toString().split('"')[1]}));
    }
  `;
  const run = (binary, args = []) => JSON.parse(execFileSync(binary, ['-e', script, '--', 'app', ...args], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000,
  }));
  const next = run(exe);
  assert.equal(windowsLauncher(next.execPath), exe);
  const { name, visible } = run(next.execPath, next.args);
  assert.equal(visible, path.basename(next.execPath));
  assert.equal(name.processName, visible);
});

test('unsupported process naming leaves the app running and reports the window-only fallback', async t => {
  const root = await testDirectory(t, 'process fallback');
  const relaunch = t.mock.fn();
  for (const runtime of [
    { platform: 'win32', execPath: path.join(root, 'missing', 'artemio.exe'), argv: [] },
    { platform: 'darwin', set title(_) { throw new Error('unavailable'); } },
    { platform: 'darwin', set title(_) {}, get title() { return 'short'; } },
  ]) {
    const name = launchName({ isPackaged: true, relaunch, getPath: () => root }, random, runtime);
    assert.equal(name.failed, true);
    assert.equal(name.processName, undefined);
    assert.match(name.title, /^[a-f0-9]{12}$/);
  }
  assert.equal(relaunch.mock.callCount(), 0);
});
