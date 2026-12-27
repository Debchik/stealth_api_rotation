const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/workflow-harness.cjs');
const testDirectory = require('./helpers/test-directory.cjs');
const { HistoryStore } = require('../src/main/history-store.cjs');
const { readHistory } = require('../src/main/history-database.cjs');
const { restorePreferences } = require('../src/main/preferences.cjs');

const region = {
  kind: 'region', displayId: '23', rotation: 0, size: { width: 2560, height: 1440 },
  rect: { x: 41, y: 13, width: 320, height: 200 },
};

function fixture() {
  const BrowserWindow = { getAllWindows: () => [{ getMediaSourceId: () => 'window:9:1' }] };
  const app = harness({ platform: 'win32', BrowserWindow });
  const display = { id: 23, size: { ...region.size }, bounds: { x: -2560, y: -300, ...region.size } };
  app.electron.screen.getAllDisplays = () => [display];
  const decoded = [];
  const decode = app.electron.nativeImage.createFromBuffer;
  app.electron.nativeImage.createFromBuffer = bytes => { decoded.push(bytes.toString()); return decode(bytes); };
  const thumbnail = text => ({ ...decode(), toPNG: () => Buffer.from(text) });
  return { ...app, display, decoded, thumbnail };
}

test('a region is cropped in the actual thumbnail before the attachment is stored', async () => {
  const { run, electron, display, decoded, thumbnail } = fixture();
  const crops = [];
  run('preferences.screenshotTarget=' + JSON.stringify(region));
  electron.desktopCapturer.getSources = async options => {
    assert.deepEqual([...options.types], ['screen']);
    assert.deepEqual(options.thumbnailSize, display.size);
    return [
      { display_id: '1', thumbnail: thumbnail('other') },
      { display_id: '23', thumbnail: { ...thumbnail('whole'),
        crop(rect) { crops.push(rect); return thumbnail('inside'); },
      } },
    ];
  };
  await run("action('screen')");
  assert.deepEqual(crops, [{ x: 31, y: 10, width: 239, height: 149 }]);
  assert.deepEqual(decoded, ['inside']);
  display.size.width = 1920;
  await assert.rejects(run('captureScreen()'), /selected region is unavailable/);
  assert.equal(run('active().attachments.length'), 1);
  assert.equal(run('capturing'), false);
});

test('a disappearing display never substitutes the first screen or adds an image to a typed question', async () => {
  const { run, electron, display, decoded, thumbnail, calls } = fixture();
  run('preferences.screenUse=true;preferences.screenshotTarget=' + JSON.stringify(region));
  electron.desktopCapturer.getSources = async () => [{ display_id: '1', thumbnail: thumbnail('other') }];
  await assert.rejects(run('captureScreen(true)'), /Could not capture this display/);
  electron.desktopCapturer.getSources = async () => {
    display.rotation = 180;
    return [{ display_id: '23', thumbnail: thumbnail('rotated') }];
  };
  await assert.rejects(run("action('ask',{text:'What is visible?'})"), /selected region is unavailable/);
  assert.deepEqual(decoded, []);
  assert.deepEqual(calls, []);
});

test('the window picker excludes Artёmio and uses source IDs even for identical or changing titles', async () => {
  const { run, electron, ipc, decoded, thumbnail, snapshot } = fixture();
  const items = ['screen:1:0', 'window:9:0', 'window:10:1', 'window:11:0', 'window:12:0']
    .map(id => ({ id, name: 'Report', thumbnail: thumbnail(id) }));
  electron.desktopCapturer.getSources = async options => {
    assert.deepEqual([...options.types], ['window']);
    return items;
  };
  const handler = ipc.get('action');
  assert.equal((await handler({ sender: {} }, 'capture-windows')).ok, false);
  const result = await handler({ sender: run('win.webContents') }, 'capture-windows');
  assert.deepEqual(result.value.map(item => item.id), ['window:11:0', 'window:12:0']);
  const select = id => run("action('select-capture-target', {scope:'screenshot',kind:'window',id:'" + id + "'})");
  await assert.rejects(select('window:9:0'), /unavailable/);
  await select('window:12:0');
  const chosen = items.pop();
  chosen.name = 'New tab';
  items.unshift(chosen);
  await run('captureScreen()');
  assert.deepEqual(decoded, ['window:12:0']);
  items.shift();
  await assert.rejects(run('captureScreen(true)'), /selected window is unavailable/);
  items.push(chosen);
  await assert.rejects(run('captureScreen()'), /selected window is unavailable/);
  assert.equal(snapshot().attachments.length, 1);
  await run("action('widget-preferences',{displayId:'23'})");
  assert.equal(snapshot().preferences.screenshotTarget, null);
});

test('a restart preserves regions but never restores a window handle or falls back to a monitor', async t => {
  const dir = await testDirectory(t, 'capture-target');
  const store = new HistoryStore(dir);
  t.after(() => store.close());
  const target = { kind: 'window', id: 'window:17:0', name: 'Private title' };
  const preferences = { screenshotTarget: target, contextTarget: target, contextDisplays: ['23'] };
  await store.write({ preferences });
  assert.doesNotMatch(JSON.stringify(readHistory(dir)), /Private title|window:17:0/);
  assert.equal(target.id, 'window:17:0');
  const saved = (await store.load()).preferences;
  assert.deepEqual(saved.contextTarget, { kind:'window' });
  assert.deepEqual(saved.contextDisplays, []);
  assert.deepEqual(saved.screenshotTarget, { kind:'window' });
  const { run, captures } = fixture();
  run('preferences=' + JSON.stringify(saved));
  await assert.rejects(run('captureScreen()'), /selected window is unavailable/);
  assert.equal(captures(), 0);
  await store.write({ preferences: { screenshotTarget: region, contextTarget: region } });
  const restored = (await store.load()).preferences;
  assert.deepEqual(restored.screenshotTarget, region);
  assert.deepEqual(restored.contextTarget, region);
  const invalid = { ...region, rect: { ...region.rect, x: -1 } };
  assert.deepEqual(restorePreferences({ screenshotTarget: invalid }).screenshotTarget, { kind:'region' });
});

test('removing a region keeps the previous disconnected monitor without capturing a different screen', async () => {
  const { run, snapshot, captures } = fixture();
  run("preferences.displayId='42';preferences.screenshotTarget=preferences.contextTarget=" + JSON.stringify(region));
  await run("action('widget-preferences',{displayId:'99'})");
  assert.deepEqual(snapshot().preferences.screenshotTarget, region);
  await run("action('widget-preferences',{displayId:'42'})");
  const { preferences } = snapshot();
  assert.equal(preferences.screenshotTarget, null);
  assert.equal(preferences.displayId, '42');
  assert.deepEqual(preferences.contextTarget, region);
  await assert.rejects(run('captureScreen()'), /selected monitor is disconnected/);
  assert.equal(captures(), 0);
});

test('named screen regions survive switching sources and a restart with independent active crops', async t => {
  const { application, snapshot } = fixture();
  const { state } = application.settings;
  const change = (operation, fields, scope = 'screenshot') =>
    application.actions.action('saved-region', { operation, scope, ...fields });
  let refreshes = 0;
  t.mock.method(application.screenContext, 'refresh', () => { refreshes++; });
  state.preferences.screenshotTarget = region;
  await change('save', { source: region, name: '  Editor  ' });
  const first = snapshot().preferences.screenshotTarget;
  const other = { ...region, rect: { ...region.rect, x: 440 } };
  state.preferences.screenshotTarget = other;
  await change('save', { source: other, name: 'Slides' });
  const second = snapshot().preferences.screenshotTarget;
  assert.notEqual(first.id, second.id);
  assert.deepEqual(snapshot().preferences.savedRegions.map(item => item.name), ['Editor', 'Slides']);

  await application.actions.action('widget-preferences', { displayId: '23' });
  assert.equal(snapshot().preferences.screenshotTarget, null);
  await change('select', { id: first.id });
  assert.equal(refreshes, 0);
  await change('select', { id: second.id }, 'context');
  assert.equal(refreshes, 1);
  const dir = await testDirectory(t, 'named-regions');
  const store = new HistoryStore(dir);
  t.after(() => store.close());
  await store.write({ preferences: state.preferences });
  state.preferences = (await store.load()).preferences;
  assert.deepEqual(snapshot().preferences.screenshotTarget, first);
  assert.deepEqual(snapshot().preferences.contextTarget, second);

  await change('select', { id: second.id });
  await change('rename', { id: second.id, name: 'Presentation' });
  assert.equal(snapshot().preferences.screenshotTarget.name, 'Presentation');
  assert.equal(snapshot().preferences.contextTarget.name, 'Presentation');
  await change('delete', { id: second.id }, 'context');
  assert.equal(refreshes, 2);
  assert.deepEqual(snapshot().preferences.screenshotTarget, other);
  assert.equal(snapshot().preferences.contextTarget, null);
  await store.write({ preferences: state.preferences });
  const restored = (await store.load()).preferences;
  assert.deepEqual(restored.savedRegions, [first]);
  assert.deepEqual(restored.screenshotTarget, other);
});

test('saved regions reject stale selections, duplicate names and arbitrary renderer coordinates', async () => {
  const { application, ipc, snapshot, display, captures, run } = fixture();
  const prefs = application.settings.state.preferences;
  prefs.screenshotTarget = region;
  const save = (name, source = region) => application.actions.action('saved-region', { operation: 'save', scope: 'screenshot', name, source });
  assert.equal((await ipc.get('action')({ sender: {} }, 'saved-region', {})).ok, false);
  assert.equal(await save('Changed', { ...region, displayId: '99' }), false);
  for (const name of ['', '   ', 'x'.repeat(65)]) await assert.rejects(save(name), /another name/);
  assert.deepEqual(snapshot().preferences.savedRegions, []);
  await save('Код');
  const { id } = prefs.screenshotTarget;
  prefs.screenshotTarget = region;
  await assert.rejects(save('  код '), /another name/);
  const select = id => application.actions.action('saved-region', { operation: 'select', scope: 'screenshot', id });
  const edit = () => application.actions.action('select-capture-target', { scope:'screenshot', kind:'region', id });
  await assert.rejects(edit(), /unavailable/);
  await assert.rejects(select('missing'), /unavailable/);
  assert.deepEqual(snapshot().preferences.screenshotTarget, region);
  display.size.width = 1000;
  await select(id);
  await assert.rejects(edit(), /unavailable/);
  assert.equal(snapshot().capturing, false);
  assert.deepEqual(prefs.savedRegions[0].rect, region.rect);
  await assert.rejects(run('captureScreen()'), /selected region is unavailable/);
  assert.equal(captures(), 0);
  assert.deepEqual(restorePreferences({
    savedRegions: [null, { kind:'window', id:'window:1:0' }, { ...region, id, name:'Code' }, ...prefs.savedRegions],
    screenshotTarget: { ...region, id, rect: { ...region.rect, width: 130 } },
  }).screenshotTarget, { ...region, rect: { ...region.rect, width: 130 } });
});

test('stopping screen context cancels a late window selection', async () => {
  const { run, electron, snapshot } = fixture();
  const pending = Promise.withResolvers();
  electron.desktopCapturer.getSources = () => pending.promise;
  const choice = run("action('select-capture-target', {scope:'context',kind:'window',id:'window:12:0'})");
  assert.equal(snapshot().capturing, true);
  await run("action('widget-preferences',{contextDisplays:[]})");
  pending.resolve([{ id: 'window:12:0', name: 'Report' }]);
  await choice;
  assert.equal(snapshot().preferences.contextTarget, null);
  assert.equal(snapshot().screenContext, undefined);
  assert.equal(snapshot().capturing, false);
});

test('global screenshots omit the dashboard and preserve a user hide during capture', async () => {
  const { run, electron, thumbnail } = fixture();
  run(`win.isVisible = () => false;
    dashboard = { ...win, visible:true, isVisible() {return this.visible},
      show(){this.visible=true}, hide(){this.visible=false} }`);
  electron.desktopCapturer.getSources = async () => {
    assert.equal(run('dashboard.visible'), false);
    return [{ display_id: '1', thumbnail: thumbnail('desktop') }];
  };
  await run('captureScreen()');
  assert.equal(run('dashboard.visible'), true);
  const pending = run('captureScreen()');
  await run("action('hide-windows')");
  await pending;
  assert.equal(run('dashboard.visible'), false);
});

test('Wayland uses the system picker even after an X11 session had a window selected', async () => {
  const { run, electron, snapshot } = harness({ platform:'linux', env:{ WAYLAND_DISPLAY:'wayland-0' } });
  const image = electron.nativeImage.createFromBuffer();
  electron.desktopCapturer.getSources = async options => {
    assert.deepEqual([...options.types], ['screen']);
    return [{ display_id:'', thumbnail:image }];
  };
  run("preferences.screenshotTarget={kind:'window'}");
  await run('captureScreen()');
  assert.equal(snapshot().attachments.length, 1);
  assert.equal(snapshot().preferences.screenshotTarget.kind, 'window');
});
