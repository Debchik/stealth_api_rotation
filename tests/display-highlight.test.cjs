const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const harness = require('./helpers/workflow-harness.cjs');

class Border extends EventEmitter {
  constructor(options) {
    super();
    this.bounds = options;
    this.webContents = { send: (channel, rect) => {
      assert.equal(channel, 'highlight-region');
      this.rect = rect;
    } };
    this.protected = false;
  }
  getContentBounds() { return this.bounds; }
  setIgnoreMouseEvents(value) { this.ignoresMouse = value; }
  setAlwaysOnTop() {}
  setContentProtection(value) { this.protected = value; }
  setVisibleOnAllWorkspaces() {}
  async loadFile() { this.emit('ready-to-show'); }
  showInactive() { this.visible = true; }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; }
}

test('region previews track saved bounds on the correct monitor without taking a screenshot or changing sources', async t => {
  const { run, electron, application, captures, snapshot, ipc } = harness({ BrowserWindow: Border });
  const size = { width: 1920, height: 1080 };
  const display = { id: 21, size, bounds: { x: -1920, y: -400, ...size }, scaleFactor: 2 };
  electron.screen.getAllDisplays = () => [display];
  const source = { kind: 'region', displayId: '21', size: { ...size }, rotation: 0 };
  const first = { ...source, name: 'Code', id: 'one', rect: { x: 144, y: 120, width: 660, height: 500 } };
  const second = { ...source, name: 'Line', id: 'two', rect: { x: 1917, y: 0, width: 3, height: 531 } };
  Object.assign(application.settings.state.preferences, { savedRegions: [first, second], screenshotTarget: second });
  const before = snapshot().preferences;
  const highlight = application.windows.displayHighlight;
  t.after(() => highlight.hide());
  const preview = hover => application.actions.action('preview-display', { hover });
  await preview('region:one');
  const border = highlight.window;
  assert.equal(border.bounds.x, -1920);
  assert.deepEqual(border.rect, first.rect);
  assert.equal(border.ignoresMouse, true);
  assert.equal(highlight.timer, undefined);
  await preview('region:two');
  assert.equal(highlight.window, border);
  assert.deepEqual(border.rect, second.rect);
  await preview('21');
  assert.equal(border.rect, null);
  border.getContentBounds = () => ({ ...display.bounds, y: -375 });
  await preview('region:one');
  assert.deepEqual(border.rect, { ...first.rect, y: 95 });
  await preview('region:missing');
  assert.equal(border.destroyed, true);
  display.rotation = 90;
  await preview('region:one');
  assert.equal(highlight.window, undefined);
  display.rotation = 0;
  run('win.isVisible = () => false; dashboard = { ...win, webContents: {}, isVisible: () => true }');
  const hover = sender => ipc.get('action')({ sender }, 'preview-display', { hover: 'region:one' });
  assert.equal((await hover({})).ok, false);
  assert.equal((await hover(run('dashboard.webContents'))).ok, true);
  assert.deepEqual(highlight.window.rect, first.rect);
  electron.screen.getAllDisplays = () => [];
  await preview('region:one');
  assert.equal(highlight.window, undefined);
  assert.equal(captures(), 0);
  assert.deepEqual(snapshot().preferences, before);
});

test('macOS hover is visible to USB display drivers and the border is destroyed before capture', async t => {
  const { run, electron } = harness({ BrowserWindow: Border });
  const display = { id: 21, bounds: { x: -1920, y: 0, width: 1920, height: 1200 }, size: { width: 1920, height: 1200 } };
  electron.screen.getAllDisplays = () => [display];
  t.after(() => run('displayHighlight.hide()'));
  await run("action('preview-display', '21')");
  const border = run('displayHighlight.window');
  assert.equal(border.visible, true);
  assert.equal(border.bounds.x, -1920);
  assert.equal(border.ignoresMouse, true);
  assert.equal(border.protected, false);
  await run("action('preview-display', { hover: '21' })");
  assert.equal(run('displayHighlight.timer'), undefined);
  const original = electron.desktopCapturer.getSources;
  electron.desktopCapturer.getSources = async () => {
    assert.equal(border.destroyed, true);
    return original();
  };
  await run('captureScreen()');
});

test('macOS selection follows the display UUID when the driver reuses a temporary ID', async () => {
  let identities = { 20: 'right', 21: 'left' };
  const { run, electron, snapshot } = harness({
    execFile: (_file, args, _options, done) => {
      assert.equal(args[0], '--displays');
      done(null, { stdout: JSON.stringify({ displays: identities }) });
    },
  });
  const size = { width: 1920, height: 1200 };
  electron.screen.getAllDisplays = () => Object.keys(identities).map(id => ({ id: Number(id), label: 'USB', size }));
  await run(`preferences.displayId='20';
    preferences.savedRegions=[{kind:'region',id:'code',name:'Editor',displayId:'21',rotation:0,
      size:{width:1920,height:1200},rect:{x:10,y:15,width:800,height:640}}];
    refreshDisplayIds()`);
  assert.equal(snapshot().preferences.displayId, snapshot().displays[0].id);
  await run("action('widget-preferences', { displayId: snapshot().displays[1].id })");
  identities = { 21: 'right', 29: 'left' };
  await run('refreshDisplayIds()');
  assert.equal(run('screenshotDisplay(preferences.displayId).id'), 29);
  assert.equal(run('screenshotDisplay(preferences.savedRegions[0].displayId).id'), 29);
  assert.equal(snapshot().preferences.displayId, snapshot().displays[1].id);
  let captured;
  electron.desktopCapturer.getSources = async () => ['21', '29'].map(id => ({
    display_id: id, thumbnail: { isEmpty: () => false, toPNG: () => { captured = id; return Buffer.from('ok'); } },
  }));
  await run('captureScreen()');
  assert.equal(captured, '29');
  identities = { 21: 'right' };
  await run('refreshDisplayIds()');
  await assert.rejects(run('captureScreen()'), /selected monitor is disconnected/);
});

test('automatic macOS capture never substitutes the first source for a missing panel display', async () => {
  const { run, electron } = harness();
  electron.screen.getDisplayMatching = () => ({ id: 21, size: { width: 1920, height: 1200 } });
  await assert.rejects(run('captureScreen()'), /selected monitor is disconnected/);
});

test('Windows retains capture exclusion for the border', async t => {
  const { run } = harness({ platform: 'win32', BrowserWindow: Border });
  t.after(() => run('displayHighlight.hide()'));
  await run("action('preview-display', { hover: '' })");
  assert.equal(run('displayHighlight.window.protected'), true);
  await run("action('preview-display', null)");
  assert.equal(run('displayHighlight.window'), undefined);
});

test('a display change while capturing discards the old source even if the ID was reused', async () => {
  const { run, electron } = harness({
    execFile: (_file, _args, _options, done) => done(null, { stdout: '{"displays":{"1":"replacement"}}' }),
  });
  const original = electron.desktopCapturer.getSources;
  electron.desktopCapturer.getSources = async () => {
    await run('refreshDisplayIds()');
    return original();
  };
  await assert.rejects(run('captureScreen()'), /selected monitor is disconnected/);
  assert.equal(run('active().attachments.length'), 0);
});
