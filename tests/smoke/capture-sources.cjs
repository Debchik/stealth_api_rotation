// node_modules/.bin/electron tests/smoke/capture-sources.cjs [--capture]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, desktopCapturer, nativeImage, nativeTheme, screen } = require('electron');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-capture-'));
fs.mkdirSync(path.join(data, 'images'));
process.env.ARTEMIO_DATA_DIR = data;
app.setPath('userData', data);
app.dock?.hide();
process.argv.push('--ui-fixture');

// Exercise the actual picker and preload without showing any overlays or reading desktop pixels.
const errors = [];
app.on('browser-window-created', (_, win) => {
  win.show = win.showInactive = () => {};
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  win.on('show', () => errors.push('Window unexpectedly visible'));
});

async function smoke() {
  const size = { width: 960, height: 640 };
  const display = { id: 21, size, bounds: { x: 48, y: 64, ...size }, label: 'Studio' };
  screen.getAllDisplays = () => [display];
  const windows = [];
  const desktop = nativeImage.createFromBitmap(Buffer.alloc(1920 * 1280 * 4, 255), { width: 1920, height: 1280 });
  desktopCapturer.getSources = async ({ types }) => types[0] === 'window' ? windows : [{ display_id: '21', thumbnail: desktop }];
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.recording.capturePermissions.screenStatus = () => 'granted';
  const action = fixture.actions.action;
  fixture.actions.action = async (name, payload) => {
    if (name === 'sources') return { microphones: [] };
    if (name === 'live-voices') return { options: [{ voice: 'alloy', name: 'Alloy' }] };
    return action(name, payload);
  };
  fixture.ipc.registerHandlers();
  fixture.providers.usePreviewConnection();
  fixture.sessions.newSession();
  const prefs = fixture.settings.state.preferences;
  prefs.uiLocale = 'ru';
  nativeTheme.themeSource = 'dark';
  const panel = fixture.windows.state.win = new BrowserWindow({
    ...fixture.panelLayout.initialSize(), frame: false, show: false, transparent: true,
    webPreferences: { ...fixture.environment.webPreferences, backgroundThrottling: false },
  });
  const ui = code => panel.webContents.executeJavaScript(code);
  async function wait(code) {
    for (let i = 0; i < 120; i++) {
      const result = await (typeof code === 'function' ? code() : ui(code));
      if (result) return result;
      await delay(30);
    }
    throw new Error('Timed out waiting for ' + code + ' ' + JSON.stringify([fixture.presentation.snapshot().problem, errors]));
  }
  async function save(name) {
    if (!process.argv.includes('--capture')) return;
    await delay(180);
    const image = await panel.webContents.capturePage(undefined, { stayHidden: true });
    const dir = path.join(__dirname, '../../.build');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'capture-sources-' + name + '.png'), image.toPNG());
  }
  const choose = (value, id = 'quick-display') => ui(`$('${id}').value = '${value}'; $('${id}').dispatchEvent(new Event('change'))`);
  async function region(cancel) {
    await choose('region');
    const overlay = await wait(() => BrowserWindow.getAllWindows().find(win =>
      win.webContents.getURL().includes('/region-picker/') && !win.webContents.isLoading()));
    const web = overlay.webContents;
    web.debugger.attach();
    if (cancel) await web.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    else {
      for (const [type, x, y] of [['mousePressed', 472, 272], ['mouseMoved', 112, 72], ['mouseReleased', 112, 72]]) {
        await web.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount:1 });
      }
    }
    await wait(() => overlay.isDestroyed() && !fixture.attachments.state.capturing);
    await wait("!state.capturing && !$('quick-display').disabled");
  }
  async function attach(index, width, height) {
    await ui("$('screen').click()");
    await wait(`state.attachments.length === ${index + 1} && !state.capturing`);
    const file = fixture.sessions.active().attachments[index];
    assert.equal(file.source, 'screen');
    assert.deepEqual(nativeImage.createFromPath(file.path).getSize(), { width, height });
  }

  await panel.loadFile(path.join(fixture.environment.rendererDir, 'panel/index.html'));
  await wait('!!state && state.connected');
  await ui("$('quick-toggle').click()");
  await wait("!$('quick-settings').hidden");
  await region(false);
  assert.deepEqual(prefs.screenshotTarget.rect, { x:112, y:72, width:360, height:200 });
  await wait("$('quick-display').value === 'current' && $('screen').title.includes('360 × 200')");
  await ui("$('quick-display').scrollIntoView({block:'center'})");
  await save('region');
  const previous = prefs.screenshotTarget;
  await region(true);
  assert.equal(prefs.screenshotTarget, previous);
  await attach(0, 720, 400);

  for (const [index, title] of ['Запуск', 'Платформа', 'Ретроспектива'].entries()) {
    const preview = await ui(`(() => {
      const canvas = document.createElement('canvas');
      canvas.width = ${400 + index * 40}; canvas.height = 260;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = ['#18443c', '#353269', '#6a304a'][${index}];
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.fillStyle = 'white'; ctx.font = 'bold 32px system-ui'; ctx.fillText('${title}',32,68);
      for (let i = 0; i < 5; i++) ctx.fillRect(32,106 + i * 24, i === 4 ? 160 : canvas.width - 80, 5);
      return canvas.toDataURL();
    })()`);
    windows.push({ id: 'window:82000' + index + ':0', name: index === 2 ? 'Заметки' : 'План проекта', thumbnail: nativeImage.createFromDataURL(preview) });
  }
  windows.push({ id: panel.getMediaSourceId().replace(/:\d+$/, ':0'), name: 'Artёmio', thumbnail: desktop });
  await choose('window');
  await wait("$('capture-windows')?.open && document.querySelectorAll('.window-list img').length === 3");
  await save('window');
  await ui("document.querySelectorAll('.window-list button')[1].click()");
  await wait("state.preferences.screenshotTarget?.id === 'window:820001:0' && !$('capture-windows')");
  await attach(1, 440, 260);
  await ui("$('context-displays').open = true");
  await choose('window', 'context-source');
  await wait("document.querySelector('.window-list button') !== null");
  await ui("document.querySelector('.window-list button').click()");
  await wait("state.preferences.contextTarget?.id === 'window:820000:0' && !state.capturing");
  assert.equal(prefs.screenshotTarget.id, 'window:820001:0');
  await choose('', 'context-source');
  await choose('21');
  await wait("!state.preferences.contextTarget && !state.preferences.screenshotTarget && state.preferences.displayId === '21'");
  await attach(2, 1920, 1280);
  await fixture.persistence.closeHistory();
  assert.equal(fixture.presentation.snapshot().problem, '');
  assert.deepEqual(errors, []);
  console.log('Capture sources passed: region, Esc, window identity, independent context and full monitor.');
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error);
  finish(1);
});

function finish(code) {
  fs.rmSync(data, { recursive: true, force: true });
  app.exit(code);
}
