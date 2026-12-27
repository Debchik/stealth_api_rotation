const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const scenario = require('./helpers/app-scenario.cjs');
const { restorePreferences } = require('../src/main/preferences.cjs');
const { getTheme } = require('../src/shared/themes.js');

const dusk = { name: 'Сумерки', base: 'dracula', bg: '#101425', panel: '#151935', ink: '#f0f3ff', accent: '#cdaaff' };
const dawn = { name: 'Рассвет', base: 'light', bg: '#fffefa', panel: '#f0eef2', ink: '#161820', accent: '#583081' };

test('named themes can be saved, edited, selected and deleted during an answer', async () => {
  const app = scenario();
  app.run("busy = true; preferences.accentColor = 'system'");
  assert.deepEqual(app.snapshot().preferences.customThemes, []);
  const first = await app.action('save-custom-theme', { ...dusk, name: ' Сумерки ', unrelated: true });
  const id = first.preferences.theme;
  assert.match(id, /^custom-[a-f0-9-]{36}$/);
  assert.deepEqual(app.snapshot().preferences.customThemes, [{ ...dusk, id }]);
  assert.equal(first.preferences.accentColor, '');
  assert.equal(app.electron.nativeTheme.themeSource, 'dark');
  const second = await app.action('save-custom-theme', dawn);
  assert.equal(app.electron.nativeTheme.themeSource, 'light');
  assert.equal(restorePreferences(second.preferences).theme, second.preferences.theme);
  await app.action('accent-color', '#f8aa66');
  const edit = await app.action('save-custom-theme', { ...dusk, id, bg: '#090816' });
  assert.equal(edit.preferences.theme, id);
  assert.equal(edit.preferences.customThemes[0].bg, '#090816');
  assert.equal(edit.preferences.customThemes.length, 2);
  assert.equal(edit.preferences.accentColor, '');
  assert.equal(app.electron.nativeTheme.themeSource, 'dark');
  const selected = await app.action('theme', second.preferences.theme);
  assert.equal(selected.preferences.theme, second.preferences.theme);
  const removed = await app.action('delete-custom-theme', id);
  assert.equal(removed.preferences.theme, second.preferences.theme);
  assert.equal((await app.action('theme', id)).preferences.theme, second.preferences.theme);
  const empty = await app.action('delete-custom-theme', second.preferences.theme);
  assert.equal(empty.preferences.theme, 'light');
  assert.equal(empty.preferences.customThemes.length, 0);
});

test('a copy keeps its built-in base when its source is removed', async () => {
  const app = scenario();
  const original = (await app.action('save-custom-theme', dusk)).preferences.theme;
  const copy = await app.action('save-custom-theme', { ...dusk, name: 'Копия', base: original });
  const id = copy.preferences.theme;
  assert.notEqual(id, original);
  const deleted = await app.action('delete-custom-theme', original);
  assert.equal(deleted.preferences.customThemes[0].base, dusk.base);
  assert.equal(restorePreferences(deleted.preferences).theme, id);
  assert.equal((await app.action('delete-custom-theme', id)).preferences.theme, dusk.base);
});

test('invalid theme edits and duplicate names leave the library and selection intact', async () => {
  const app = scenario();
  const { preferences } = await app.action('save-custom-theme', dusk);
  const id = preferences.theme;
  for (const payload of [null, {}, { ...dawn, id: 'dracula' }, { ...dawn, id: 'custom-stale' },
    { ...dawn, id, name: ' ' }, { ...dawn, id, base: 'unknown' }, { ...dawn, base: undefined },
    { ...dawn, id, bg: '#ffeeee;}' }, { ...dawn, id, accent: 'system' }]) {
    await assert.rejects(app.action('save-custom-theme', payload), /Invalid theme/);
  }
  for (const name of ['  сУМЕРКИ  ', 'Dracula']) {
    await assert.rejects(app.action('save-custom-theme', { ...dawn, name }), /already exists/);
  }
  await assert.rejects(app.action('delete-custom-theme', 'dracula'), /Invalid theme/);
  assert.equal(app.snapshot().preferences.theme, id);
  assert.deepEqual(app.snapshot().preferences.customThemes, [{ ...dusk, id }]);
  const restored = restorePreferences({ theme: id, customThemes: [{ ...dusk, id, panel: 'transparent' }] });
  assert.equal(restored.theme, 'dark');
  assert.deepEqual(restored.customThemes, []);
});

test('accent changes are independent of the theme and available during an answer', async () => {
  const app = scenario();
  app.run('busy = true');
  assert.equal(app.snapshot().preferences.accentColor, '');
  await app.action('accent-color', '#f8aa66');
  const next = await app.action('theme', 'dracula');
  assert.equal(next.preferences.theme, 'dracula');
  assert.equal(next.preferences.accentColor, '#f8aa66');
  assert.equal(app.electron.nativeTheme.themeSource, 'dark');
  for (const value of ['#ff', 'red', '#12345678', '#aa66dd;}', null, ['#123456']]) {
    assert.equal((await app.action('accent-color', value)).preferences.accentColor, '#f8aa66');
    assert.equal(restorePreferences({ accentColor: value }).accentColor, '');
  }
  const reset = await app.action('accent-color', '');
  assert.equal(reset.preferences.theme, 'dracula');
  assert.equal(reset.preferences.accentColor, '');
  await app.action('theme', 'solarized-light');
  assert.equal(app.electron.nativeTheme.themeSource, 'light');
});

for (const platform of ['darwin', 'win32']) test(`isolated dialogs track Fluent, palette and accent changes and clear stale colors on ${platform}`, async () => {
  const app = scenario({ platform });
  app.electron.nativeTheme.shouldUseDarkColors = true;
  const dialogs = ['../src/main/about-preload.cjs', '../src/renderer/codex-review/preload.cjs', '../src/renderer/detached/preload.cjs'].map(file => {
    const ipcRenderer = new EventEmitter();
    const colors = new Map();
    const style = { setProperty: (key, value) => colors.set(key, value), removeProperty: key => colors.delete(key) };
    const attributes = new Map();
    runInNewContext(readFileSync(require.resolve(file), 'utf8'), {
      document: { documentElement: { style, toggleAttribute: (key, value) => attributes.set(key, value) } },
      require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld() {} } }),
    });
    const window = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      setBackgroundColor(value) { this.background = value; },
      webContents: Object.assign(new EventEmitter(), { send: (name, ...values) => ipcRenderer.emit(name, {}, ...values) }),
    });
    app.run('bindDialogTheme')(window);
    window.webContents.emit('dom-ready');
    assert.equal(attributes.get('data-fluent'), platform === 'win32');
    return { window, colors };
  });
  for (const id of ['dracula', 'nord']) {
    await app.action('theme', id);
    for (const { window, colors } of dialogs) {
      assert.equal(window.background, getTheme(id).bg);
      assert.equal(colors.get('--bg'), getTheme(id).bg);
      assert.equal(colors.get('--panel'), getTheme(id).panel);
    }
  }
  await app.action('save-custom-theme', dusk);
  for (const { window, colors } of dialogs) {
    assert.equal(window.background, dusk.bg);
    assert.equal(colors.get('--accent'), dusk.accent);
    assert.equal(colors.get('--text'), dusk.ink);
    assert.equal(colors.get('--panel'), dusk.panel);
  }
  await app.action('accent-color', '#ffccaa');
  for (const { colors } of dialogs) assert.equal(colors.get('--accent'), '#ffccaa');
  await app.action('theme', 'dark');
  for (const { colors } of dialogs) assert.equal(colors.has('--bg'), false);
  await app.action('accent-color', '');
  for (const { window, colors } of dialogs) {
    assert.equal(colors.has('--accent'), false);
    window.emit('closed');
  }
  await app.action('theme', 'dracula');
  for (const { colors } of dialogs) assert.equal(colors.has('--bg'), false);
});

test('every palette keeps accent labels, buttons and syntax readable, even for extreme accents', () => {
  const { THEMES, themeVariables } = require('../src/shared/themes.js');
  const luminance = hex => {
    const [r, g, b] = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255)
      .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  };
  function readable(foreground, background) {
    const a = luminance(foreground), b = luminance(background);
    assert.ok((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, foreground + ' on ' + background);
  }
  assert.equal(new Set(THEMES).size, THEMES.length);
  for (const theme of THEMES) {
    const p = getTheme(theme);
    if (!p) continue;
    const variables = themeVariables({ theme });
    assert.equal(variables['--accent'], p.accent, p.name);
    for (const surface of [p.bg, p.panel, p.raised]) {
      readable(variables['--text'], surface);
      readable(variables['--muted'], surface);
    }
    for (const key of ['keyword', 'name', 'value', 'string', 'comment']) {
      readable(variables['--code-' + key], variables['--code-bg']);
    }
    for (const accentColor of ['', '#ffffff', '#000000', p.bg, '#ff0000']) {
      const colors = themeVariables({ theme, accentColor });
      for (const key of ['--accent', '--accent-hover']) {
        for (const surface of [p.bg, p.panel, p.raised]) readable(colors[key], surface);
        readable(colors['--accent-text'], colors[key]);
      }
    }
  }
  // Mixed surfaces can darken saturated colors or wash out even white text.
  for (const sample of [
    { bg: '#129134', panel: '#fb092b', ink: '#16f881', accent: '#14f8e5' },
    { bg: '#677766', panel: '#cff6e1', ink: '#5967a3', accent: '#a33250' },
  ]) {
    const custom = { ...dusk, id: 'custom-vivid', ...sample };
    const colors = themeVariables({ theme: custom.id, customThemes: [custom] });
    for (const key of ['--text', '--muted', '--accent']) {
      for (const surface of ['--bg', '--panel', '--raised']) readable(colors[key], colors[surface]);
    }
  }
  const system = { theme: 'system', accentColor: '#000000' };
  assert.equal(themeVariables(system, false)['--accent'], '#000000');
  assert.notEqual(themeVariables(system, true)['--accent'], '#000000');
});
