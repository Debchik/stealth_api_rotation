const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { watchRenderer } = require('../src/main/windows/workspace.cjs');
const scenario = require('./helpers/app-scenario.cjs');

class Window extends EventEmitter {
  constructor(bounds = { x: 25, y: 30, width: 920, height: 670 }) {
    super();
    this.bounds = bounds;
    this.visible = false;
    this.minimum = [760, 560];
    this.sent = [];
    this.webContents = Object.assign(new EventEmitter(), {
      send: (...args) => this.sent.push(args), setWindowOpenHandler() {},
    });
  }
  isDestroyed() { return false; }
  isVisible() { return this.visible; }
  show() { this.visible = true; this.emit('show'); }
  hide() { this.visible = false; this.emit('hide'); }
  focus() {}
  getBounds() { return { ...this.bounds }; }
  setBounds(bounds) { this.bounds = { ...bounds }; }
  getMinimumSize() { return this.minimum; }
  setMinimumSize(...values) { this.minimum = values; }
  setSize(width, height) { Object.assign(this.bounds, { width, height }); }
}

function fixture() {
  const app = scenario({ BrowserWindow: Window });
  app.electron.app.focus = () => {};
  const panel = new Window({ x: 75, y: 100, width: 830, height: 530 });
  panel.minimum = [690, 180];
  app.electron.app.panel = panel;
  app.run('win = app.panel; dashboard = createDashboard()');
  return { ...app, panel, dashboard: app.run('dashboard') };
}

test('recovery restores Mini, its reading position and the full panel, even if a monitor disappeared', () => {
  const first = fixture();
  first.run('setMini(true); showWindow()');
  first.panel.setBounds({ x: 2300, y: 800, width: 415, height: 104 });
  first.run("rememberWorkspace('panel', {page: 'transcript', transcriptTop: 437, password: 'ignored'})");
  const saved = JSON.stringify(first.run('recoverySnapshot()'));
  assert.ok(!saved.includes('ignored'));

  const next = fixture();
  assert.equal(next.run(`restoreWorkspace(${saved})`), true);
  assert.equal(next.panel.visible, true);
  assert.equal(next.dashboard.visible, false);
  assert.equal(next.snapshot().mini, true);
  assert.equal(next.snapshot().compact, true);
  assert.deepEqual(next.panel.bounds, { x: 1585, y: 800, width: 415, height: 104 });
  const [, { workspace }] = next.panel.sent.find(([channel]) => channel === 'navigate');
  assert.equal(workspace.page, 'transcript');
  assert.equal(workspace.transcriptTop, 437);
  next.run('setMini(false)');
  assert.deepEqual(next.panel.bounds, { x: 75, y: 100, width: 830, height: 530 });
});

test('hidden windows stay hidden until the user asks for them, restoring the dashboard settings section', () => {
  const first = fixture();
  first.run("openDashboard(); rememberWorkspace('dashboard', { page: 'shortcuts', top: 222 }); toggleAllWindows()");
  const saved = JSON.stringify(first.run('recoverySnapshot()'));
  const next = fixture();
  assert.equal(next.run(`restoreWorkspace(${saved})`), true);
  assert.ok(!next.panel.visible && !next.dashboard.visible);
  next.run('toggleAllWindows()');
  assert.equal(next.dashboard.visible, true);
  const [, { workspace }] = next.dashboard.sent.find(([channel]) => channel === 'navigate');
  assert.deepEqual(workspace, { page: 'shortcuts', top: 222 });
});

test('renderer recovery waits for the replacement document, limits repeated crashes and stops on quit', async () => {
  const win = new Window();
  let quitting = false;
  const events = [];
  win.loadFile = async file => { events.push(file); };
  watchRenderer(win, 'local.html', {
    quitting: () => quitting, onGone: () => events.push('gone'),
    onReady: () => events.push('restored'), onFailure: () => events.push('failed'),
  });
  const crash = () => win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  crash();
  assert.deepEqual(events, ['gone']);
  await settle();
  assert.deepEqual(events, ['gone', 'local.html', 'restored']);
  for (let i = 0; i < 3; i++) {
    crash();
    await settle();
  }
  assert.equal(events.filter(item => item === 'local.html').length, 3);
  assert.equal(events.at(-1), 'failed');
  quitting = true;
  crash();
  await settle();
  assert.equal(events.at(-1), 'failed');
});
