const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { desktopPage, windowsTasks, linkStartMenuShortcut } = require('../src/main/desktop-actions.cjs');
const { BUNDLE_ID } = require('../src/shared/branding.cjs');
const { translator } = require('../src/shared/i18n.js');
const { desktopEntry } = require('../scripts/build-linux.cjs');

const pages = ['history', 'modes', 'settings'];
const labels = ['История', 'Режимы', 'Настройки'];

test('Windows tasks and Linux desktop actions only advertise translated dashboard destinations', () => {
  const exe = 'C:\\Program Files\\Artёmio\\artemio.exe';
  const tasks = windowsTasks(exe, translator('ru'));
  assert.deepEqual(tasks.map(task => task.title), labels);
  const [main, ...actions] = desktopEntry('/opt/artemio/artemio').trim().split('\n\n');
  assert.match(main, /^Actions=history;modes;settings;$/m);
  assert.equal(actions.length, pages.length);
  for (const [index, page] of pages.entries()) {
    const task = tasks[index];
    assert.equal(task.program, exe);
    assert.equal(desktopPage([exe, '--original-process-start-time=100', task.arguments]), page);
    const lines = actions[index].split('\n');
    assert.equal(lines[0], '[Desktop Action ' + page + ']');
    assert.ok(lines.includes('Name[ru]=' + labels[index]));
    assert.ok(lines.includes('Exec=/opt/artemio/artemio ' + task.arguments));
  }
  for (const argv of [[], ['--artemio-page=quit'], ['--artemio-page=../../history'],
    ['--artemio-page=history --listen'], ['--artemio-page=modes', '--artemio-page=settings']]) {
    assert.equal(desktopPage(argv), undefined);
  }
});

test('only an unmodified Start menu shortcut to this executable gets the Jump List ID', () => {
  const executable = 'C:\\Apps\\artemio.exe';
  const writes = [];
  for (const details of [null, { target: 'other.exe' }, { target: executable, args: '--other' },
    { target: executable, appUserModelId: 'other.id' }, { target: executable }]) {
    linkStartMenuShortcut({
      readShortcutLink() {
        if (!details) throw new Error('No shortcut');
        return details;
      },
      writeShortcutLink(...args) { writes.push(args); },
    }, 'data', executable);
  }
  assert.deepEqual(writes, [[
    path.join('data', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Artёmio.lnk'),
    'update', { target: executable, appUserModelId: BUNDLE_ID },
  ]]);
});

function loadMain(name, electron, argv = []) {
  const filename = require.resolve('../src/main/' + name + '.cjs');
  const load = createRequire(filename);
  const module = { exports: {} };
  vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module', 'process'], { filename })(
    id => id === 'electron' ? electron : id === 'node:fs/promises' ? { mkdir() {} } : load(id),
    module, { argv },
  );
  return module.exports;
}

test('startup and second launches navigate through the dashboard after it loads', async () => {
  for (const secondLaunch of [false, true]) {
    const opened = [];
    const ready = Promise.withResolvers();
    const app = Object.assign(new EventEmitter(), {
      requestSingleInstanceLock: () => true, whenReady: () => ready.promise,
    });
    const { createLifecycle } = loadMain('lifecycle', { app }, ['artemio', '--artemio-page=history']);
    const parts = {
      lifecycle: { state: {} }, settings: { state: { preferences: { speechToText: 'codex' } } },
      ipc: { registerHandlers() {} }, persistence: { restoreHistory() {}, save() {} },
      recovery: { startRecovery() { return false; }, async resumeMedia() {} },
      presentation: { report: assert.fail },
      providers: { loadApiSettings() {}, initializeProvider() {}, connect() {} },
      recording: { state: {}, preparePermissionOnboarding() {}, initializeAudio() {}, bindRecordingEvents() {}, recoverPendingAudio() {} },
      sessions: { restoreActiveSession() {} }, materials: { loadMaterials() {} }, answers: { bindProviderEvents() {} },
      windows: {
        initializeTheme() {}, initializeWindows() {},
        openInitialWindow(page) { opened.push(page); }, openDashboard(page) { opened.push(page); },
      },
      shortcuts: { initializeShortcuts() {} }, screenContext: { initialize() {} }, updates: { start() {} },
    };
    createLifecycle({ dataDir: 'data' }, parts).start();
    if (secondLaunch) app.emit('second-instance', {}, ['artemio', '--artemio-page=settings']);
    app.emit('activate');
    assert.deepEqual(opened, []);
    ready.resolve();
    await new Promise(resolve => setImmediate(resolve));
    app.emit('second-instance', {}, ['artemio', '--artemio-restarted']);
    app.emit('second-instance', {}, ['artemio', '--artemio-page=modes']);
    app.emit('second-instance', {}, ['artemio', '--artemio-page=listen']);
    assert.deepEqual(opened, [secondLaunch ? 'settings' : 'history', 'modes', undefined]);
  }
});

test('Dock navigation uses the current locale and disappears in privacy mode', () => {
  const opened = [];
  let dock;
  const { createWindowMenus } = loadMain('window-menus', {
    app: { dock: { setMenu: menu => { dock = menu; } } },
    Menu: { buildFromTemplate: items => items, setApplicationMenu() {} },
    Tray: class { setToolTip() {} setContextMenu() {} destroy() {} },
    nativeImage: { createFromPath() {} },
  });
  const preferences = { shortcuts: {}, contentProtection: true };
  const parts = {
    answers: {}, providers: {}, recording: {}, sessions: {}, windows: {},
    settings: { state: { preferences } }, presentation: { ui: translator('ru') },
  };
  const menus = createWindowMenus({ root: '.', macOS: true }, parts, { openDashboard: page => opened.push(page) });
  menus.initialize();
  assert.deepEqual(dock, []);
  preferences.contentProtection = false;
  menus.updateTray();
  assert.deepEqual(dock.map(item => item.label), labels);
  for (const item of dock) item.click();
  assert.deepEqual(opened, pages);
  parts.presentation.ui = translator('en');
  menus.updateTray();
  assert.deepEqual(dock.map(item => item.label), ['History', 'Modes', 'Settings']);
  preferences.contentProtection = true;
  menus.updateTray();
  assert.deepEqual(dock, []);
  menus.dispose();
});
