const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { parseHTML } = require('linkedom');
const { pickRegion } = require('../src/main/windows/region-picker.cjs');

function picker() {
  const displays = [
    { id: 21, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 },
    { id: 33, bounds: { x: -1920, y: -120, width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 42, bounds: { x: 1440, y: 0, width: 1280, height: 720 }, scaleFactor: 1 },
  ];
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => displays,
    getCursorScreenPoint: () => ({ x: 90, y: 30 }),
    getDisplayNearestPoint: () => displays[0],
  });
  const ipcMain = new EventEmitter();
  const windows = [];
  class Overlay extends EventEmitter {
    constructor(options) {
      super();
      this.bounds = options;
      this.webContents = Object.assign(new EventEmitter(), { setIgnoreMenuShortcuts() {} });
      windows.push(this);
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    removeMenu() {}
    setContentProtection() {}
    async loadFile() {}
    show() {}
    focus() { this.focusCount = (this.focusCount || 0) + 1; }
    showInactive() {}
    getContentBounds() { return this.bounds; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const controller = new AbortController();
  const result = pickRegion({ BrowserWindow: Overlay, ipcMain, screen, root: __dirname, hint:'Drag', signal:controller.signal });
  function checkClosed() {
    assert.ok(windows.every(window => window.isDestroyed()));
    assert.deepEqual(screen.eventNames(), []);
    assert.deepEqual(ipcMain.eventNames(), []);
  }
  return { windows, ipcMain, screen, result, controller, checkClosed };
}

test('only the selecting overlay identifies the display and coordinates stay local in DIP', async () => {
  const { windows, ipcMain, result, checkClosed } = picker();
  ipcMain.emit('region-selected', { sender: {} }, null);
  const second = windows[1];
  second.bounds.y += 24;
  const rect = { x: 32, y: 51, width: 1200, height: 600 };
  ipcMain.emit('region-selected', { sender: second.webContents }, { ...rect, displayId: 21 });
  assert.deepEqual(await result, { displayId: 33, rect: { ...rect, y: 75 } });
  checkClosed();
});

test('invalid rectangles, cancellation, display changes and closed overlays never select a region', async () => {
  for (const stop of [
    ({ screen }) => screen.emit('display-metrics-changed'),
    ({ screen }) => screen.emit('display-removed'),
    ({ windows }) => windows[1].destroy(),
    ({ windows }) => windows[0].webContents.emit('render-process-gone'),
    ({ controller }) => controller.abort(),
    ...[null, { x: 0, y: 0, width: 1441, height: 900 }, { x: -1, y: 0, width: 10, height: 10 }]
      .map(value => ({ ipcMain, windows }) => ipcMain.emit('region-selected', { sender: windows[0].webContents }, value)),
  ]) {
    const state = picker();
    stop(state);
    assert.equal(await state.result, null);
    state.checkClosed();
  }
});

test('only the picker overlays can cycle focus between the available monitors', async () => {
  const { windows, ipcMain, result, controller, checkClosed } = picker();
  const move = (sender, step) => ipcMain.emit('region-switch-display', { sender }, step);
  move({}, 1);
  move(windows[0].webContents, 2);
  move(windows[0].webContents, -1);
  move(windows[2].webContents, 1);
  move(windows[0].webContents, 1);
  assert.deepEqual(windows.map(window => window.focusCount), [1, 1, 1]);
  controller.abort();
  assert.equal(await result, null);
  checkClosed();
});

function overlay() {
  const source = file => readFileSync(require.resolve('../src/renderer/region-picker/' + file), 'utf8');
  const { document } = parseHTML(source('index.html'));
  const window = Object.assign(new EventEmitter(), {
    addEventListener: EventEmitter.prototype.on, innerWidth: 1000, innerHeight: 600, location: { search:'?hint=Drag' },
  });
  document.body.setPointerCapture = () => {};
  const sent = [];
  const ipcRenderer = { send: (channel, value) => sent.push([channel, value && typeof value === 'object' ? { ...value } : value]) };
  runInNewContext(source('preload.cjs'), { window, document, URLSearchParams, require: () => ({ ipcRenderer }) });
  window.emit('DOMContentLoaded');
  const pointer = (kind, clientX, clientY) => window.emit(kind, { button:0, pointerId:1, clientX, clientY });
  const key = (key, flags) => {
    let handled = false;
    window.emit('keydown', { key, ...flags, preventDefault() { handled = true; } });
    return handled;
  };
  window.emit('focus');
  return { window, document, sent, pointer, key };
}

test('keyboard selection moves and resizes, including fine adjustments, without losing the monitor draft', () => {
  const { document, window, sent, key } = overlay();
  const selection = document.getElementById('selection');
  assert.equal(selection.hidden, false);
  assert.equal(key('ArrowLeft', { isComposing: true }), false);
  assert.equal(key('ArrowRight', { metaKey: true }), false);
  assert.equal(key('ArrowRight'), true);
  key('ArrowUp', { altKey: true });
  key('ArrowLeft', { shiftKey: true });
  key('ArrowDown', { shiftKey: true, altKey: true });
  assert.equal(selection.style.left, '260px');
  assert.equal(selection.style.top, '149px');
  assert.equal(selection.style.width, '490px');
  assert.equal(selection.style.height, '301px');
  key('Tab');
  window.emit('blur');
  assert.equal(selection.hidden, true);
  window.emit('focus');
  assert.equal(selection.style.left, '260px');
  key('Tab', { shiftKey: true });
  key('Enter', { repeat: true });
  key('Enter');
  assert.deepEqual(sent, [['region-switch-display', 1], ['region-switch-display', -1],
    ['region-selected', { x: 260, y: 149, width: 490, height: 301 }]]);
});

test('the keyboard rectangle stays inside the display, with a minimum size of one point', () => {
  const { sent, key, document } = overlay();
  for (let i = 0; i < 120; i++) {
    key('ArrowLeft', { shiftKey: true });
    key('ArrowDown', { shiftKey: true });
    key('ArrowUp');
    key('ArrowRight');
  }
  const selection = document.getElementById('selection');
  assert.equal(selection.style.width, '1px');
  assert.equal(selection.style.height, '600px');
  assert.equal(selection.style.left, '999px');
  assert.equal(selection.style.top, '0px');
  key('Escape');
  assert.deepEqual(sent, [['region-selected', null]]);
});

test('the picker retries empty clicks, supports reverse drags and clamps to the starting monitor', () => {
  const { document, sent, pointer, key } = overlay();
  pointer('pointerdown', 57, 97);
  pointer('pointerup', 57, 97);
  assert.equal(document.querySelector('output').textContent, 'Drag');
  pointer('pointerdown', 171, 199);
  key('ArrowDown');
  key('Tab');
  key('Enter');
  pointer('pointermove', -31, 620);
  assert.equal(document.querySelector('output').textContent, '171 × 401');
  pointer('pointerup', -45, 796);
  assert.deepEqual(sent, [['region-selected', { x: 0, y: 199, width: 171, height: 401 }]]);
  key('Escape');
  assert.deepEqual(sent.at(-1), ['region-selected', null]);
});
