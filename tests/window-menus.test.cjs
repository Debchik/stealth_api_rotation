const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const vm = require('node:vm');
const scenario = require('./helpers/app-scenario.cjs');

test('both windows offer the native quit action in their menus even when the tray is hidden', async () => {
  const menus = [];
  const app = scenario({ menu: {
    buildFromTemplate: items => ({ popup: options => menus.push({ items, ...options }) }),
  } });
  app.run(`
    preferences.uiLocale = 'ru';
    preferences.contentProtection = true;
    dashboard = {
      getContentBounds: () => ({ x: 100, y: 120, width: 920, height: 670 }),
      isVisible: () => true,
    };
  `);
  await app.action('dashboard-menu');
  await app.action('more');
  assert.equal(menus[0].window, app.run('dashboard'));
  assert.equal(menus[0].items[0].label, 'О программе Artёmio');
  assert.equal(menus[1].window, app.run('fakeWin'));
  for (const { items } of menus) {
    assert.equal(items.at(-2).type, 'separator');
    assert.equal(items.at(-1).role, 'quit');
    assert.equal(items.at(-1).label, 'Завершить Artёmio');
  }
});

test('the dashboard menu stays below the button when the window moves or zooms', async () => {
  const menus = [];
  const app = scenario({ menu: {
    buildFromTemplate: items => ({ popup: options => menus.push({ items, ...options }) }),
  } });
  app.run(`
    preferences.uiLocale = 'ru';
    dashboard = {
      getContentBounds: () => ({ x: 140, y: 128, width: 760, height: 560 }),
      webContents: { getZoomFactor: () => 1 },
    };
  `);
  await app.action('dashboard-menu', { x: 732, y: 37 });
  app.run(`
    dashboard.getContentBounds = () => ({ x: -940, y: 42, width: 920, height: 670 });
    dashboard.webContents.getZoomFactor = () => 1.25;
  `);
  await app.action('dashboard-menu', { x: 708.5, y: 37 });
  assert.deepEqual(menus.map(({ x, y }) => [x, y]), [[732, 45], [886, 55]]);
  assert.equal(menus[0].window, app.run('dashboard'));
  assert.equal(menus[0].items[0].label, 'О программе Artёmio');
  assert.deepEqual(Array.from(menus[0].items.slice(1, 3), item => item.label), ['Рабочие пространства', 'Фоновые задачи']);
  assert.equal(menus[0].items.at(-2).type, 'separator');
  assert.equal(menus[0].items.at(-1).role, 'quit');
});

function fixture(platform, contentProtection) {
  const trays = [];
  const electron = {
    Menu: { buildFromTemplate: items => items, setApplicationMenu() {} },
    nativeImage: { createFromPath: () => ({ resize() { return this; } }) },
    Tray: class {
      constructor() { trays.push(this); }
      setToolTip(label) { this.label = label; }
      setContextMenu(items) { this.items = items; }
      destroy() { assert.ok(!this.destroyed); this.destroyed = true; }
    },
  };
  const filename = require.resolve('../src/main/window-menus.cjs');
  const load = createRequire(filename);
  const module = { exports: {} };
  vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module'], { filename })(
    name => name === 'electron' ? electron : load(name), module,
  );
  const preferences = { contentProtection, shortcuts: {} };
  const menus = module.exports.createWindowMenus({ root: '.', [platform]: true }, {
    answers: {}, providers: {}, recording: {}, sessions: {}, windows: {},
    settings: { state: { preferences } }, presentation: { ui: label => label },
  }, {});
  return { menus, preferences, trays };
}

test('macOS never creates a menu-bar icon at private startup and restores it once per exit from privacy', () => {
  const { menus, preferences, trays } = fixture('macOS', true);
  menus.initialize();
  menus.updateTray();
  assert.equal(trays.length, 0);

  for (const count of [1, 2]) {
    preferences.contentProtection = false;
    menus.updateTray();
    menus.updateTray();
    assert.equal(trays.length, count);
    assert.equal(trays.at(-1).label, 'Artёmio');
    assert.equal(trays.at(-1).items[0].label, 'Open Dashboard');
    preferences.contentProtection = true;
    menus.updateTray();
    menus.updateTray();
    assert.equal(trays.at(-1).destroyed, true);
  }
  menus.dispose();
  preferences.contentProtection = false;
  menus.updateTray();
  assert.equal(trays.length, 2);
});

test('privacy keeps the tray and its checked menu item on Windows and Linux', () => {
  for (const platform of ['windows', 'linux']) {
    const { menus, preferences, trays } = fixture(platform, false);
    menus.initialize();
    preferences.contentProtection = true;
    menus.updateTray();
    assert.equal(trays.length, 1);
    assert.ok(!trays[0].destroyed);
    assert.equal(trays[0].items.find(item => item.label === 'Privacy mode').checked, true);
    menus.dispose();
    assert.equal(trays[0].destroyed, true);
  }
});
