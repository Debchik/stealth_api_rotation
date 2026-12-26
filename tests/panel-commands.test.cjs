const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const scenario = require('./helpers/app-scenario.cjs');
const { restorePreferences } = require('../src/main/preferences.cjs');
const { translator } = require('../src/shared/i18n.js');

test('the palette shortcut works in either window without capturing keys globally or stealing a saved chord', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const app = scenario({ platform });
    await app.register();
    assert.equal(app.shortcuts.has('CommandOrControl+K'), false);
    assert.equal(app.run("mergeShortcuts({ new: 'CommandOrControl+K' }).commandPalette"), '');
    assert.equal(app.run("mergeShortcuts({ commandPalette: '' }).commandPalette"), '');
    app.run('dashboard = { webContents: win.webContents }');
    const key = { code:'KeyK', key:'л', type:'keyDown', [platform === 'darwin' ? 'meta' : 'control']: true };
    function press(fn, flags = {}) {
      return app.run(`(() => {
        let handled = false;
        ${fn}({ preventDefault() { handled = true; } }, ${JSON.stringify({ ...key, ...flags })});
        return handled;
      })()`);
    }
    assert.equal(press('runPanelShortcut'), true);
    assert.equal(press('handleShortcutRecording'), true);
    assert.equal(press('handleShortcutRecording', { code: 'KeyF' }), false);
    assert.equal(press('runPanelShortcut', { isAutoRepeat: true }), true);
    assert.equal(press('runPanelShortcut', { isComposing: true }), false);
    assert.deepEqual(app.events.filter(([event]) => event === 'command'),
      [['command', 'command-palette'], ['command', 'command-palette']]);
    app.run("preferences.shortcuts.commandPalette = 'Control+Shift+Y'");
    assert.equal(press('runPanelShortcut'), false);
    assert.equal(press('handleShortcutRecording', { meta:false, control:true, shift:true, code:'KeyY' }), true);
  }
});

test('the palette filters localized commands, wraps, respects IME and cannot execute arbitrary input', () => {
  const { window, document } = parseHTML('<html><body></body></html>');
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/renderer/shared/command-palette.js'), 'utf8'), { window, document });
  const executed = [];
  const state = { permissionsOnboarding: true };
  const palette = window.createArtemioCommandPalette({
    t: translator('ru'), getState: () => state, commands: () => [['Chat', () => executed.push('chat')]],
    navigate: page => executed.push(page),
  });
  const dialog = document.querySelector('dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const field = dialog.querySelector('input');
  const filter = value => { field.value = value; field.oninput(); };
  const key = (key, isComposing = false) => field.onkeydown({ key, isComposing, preventDefault() {} });
  palette.open();
  assert.ok(!dialog.open);
  state.permissionsOnboarding = false;
  const other = document.createElement('dialog');
  other.setAttribute('open', '');
  document.body.append(other);
  palette.open();
  assert.ok(!dialog.open);
  other.remove();
  palette.open();
  assert.equal(document.getElementById(field.getAttribute('aria-activedescendant')).textContent, 'Чат');
  key('ArrowUp');
  assert.equal(document.querySelector('[aria-selected=true]').textContent, translator('ru')('Home'));
  key('ArrowDown');
  key('Enter', true);
  filter('quit <img>');
  key('Enter');
  assert.equal(dialog.querySelector('p').hidden, false);
  assert.deepEqual(executed, []);
  filter('истор');
  key('Enter');
  assert.equal(dialog.open, false);
  palette.open();
  assert.equal(field.value, '');
  filter('appearance');
  dialog.querySelector('[role=option]').click();
  assert.deepEqual(executed, ['history', 'appearance']);
});

test('height changes keep a widened panel usable when attachments are added', async () => {
  const app = scenario();
  app.run(`
    win.getBounds = () => ({ x: 0, y: 0, width: win.width, height: win.height });
    win.setSize = (width, height) => Object.assign(win, { width, height });
    win.width = 940;
  `);
  await app.action('compact', true);
  app.run("active().attachments = [{ id: 'one' }]; fitPanelControls()");
  assert.equal(app.run('win.width'), 940);
  await app.action('compact', false);
  assert.equal(app.run('win.width'), 940);
  assert.equal(app.snapshot().compact, false);
});

test('Windows backdrops follow contrast settings and fall back when DWM is unavailable', async () => {
  const app = scenario({ platform: 'win32' });
  assert.equal(restorePreferences({ windowsBackdrop: 'invalid' }).windowsBackdrop, 'none');
  const calls = [];
  app.run(`dashboard = { isDestroyed: () => false, isVisible: () => false, setBackgroundColor(value) { this.color = value; } }`);
  app.run('dashboard').setBackgroundMaterial = value => calls.push(value);
  app.run('supportsBackdrop = true');
  await app.action('windows-backdrop', 'mica');
  assert.equal(app.run('dashboard.color'), '#00000000');
  for (const value of ['tabbed', 'unknown', 'acrylic']) await app.action('windows-backdrop', value);
  await app.action('theme', 'high-contrast-dark');
  assert.notEqual(app.run('dashboard.color'), '#00000000');
  await app.action('theme', 'light');
  await app.action('windows-backdrop', 'none');
  assert.deepEqual(calls, ['mica', 'tabbed', 'acrylic', 'none', 'acrylic', 'none']);
  app.run('dashboard').setBackgroundMaterial = () => { throw new Error('DWM unavailable'); };
  const result = await app.action('windows-backdrop', 'mica');
  assert.equal(result.supportsBackdrop, false);
  assert.equal(result.backdropActive, false);
  assert.notEqual(app.run('dashboard.color'), '#00000000');
});
