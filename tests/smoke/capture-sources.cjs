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
  async function save(name, window = panel) {
    if (!process.argv.includes('--capture')) return;
    await delay(180);
    const image = await window.webContents.capturePage(undefined, { stayHidden: true });
    const dir = path.join(__dirname, '../../.build');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'capture-sources-' + name + '.png'), image.toPNG());
  }
  const choose = (value, id = 'quick-display') => ui(`$('${id}').value = '${value}'; $('${id}').dispatchEvent(new Event('change'))`);
  async function openPicker(value, id) {
    await choose(value, id);
    const overlay = await wait(() => BrowserWindow.getAllWindows().find(win =>
      win.webContents.getURL().includes('/region-picker/') && !win.webContents.isLoading()));
    overlay.webContents.debugger.attach();
    return overlay;
  }
  async function waitClosed(overlay) {
    await wait(() => overlay.isDestroyed() && !fixture.attachments.state.capturing);
    await wait("!state.capturing && !$('quick-display').disabled");
  }
  async function region(cancel, id, right = 472) {
    const overlay = await openPicker('region', id);
    const web = overlay.webContents;
    if (cancel) await web.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    else {
      for (const [type, x, y] of [['mousePressed', right, 272], ['mouseMoved', 112, 72], ['mouseReleased', 112, 72]]) {
        await web.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount:1 });
      }
    }
    await waitClosed(overlay);
    if (cancel) assert.equal(await ui("!!$('region-name')"), false);
    else {
      await wait("$('region-name')?.open");
      assert.equal(await ui("document.activeElement === $('region-name').querySelector('input')"), true);
    }
  }
  async function editRegion(id, cancel) {
    const original = { ...prefs.screenshotTarget.rect };
    const overlay = await openPicker('edit-region', id);
    const web = overlay.webContents;
    const bounds = () => web.executeJavaScript(`(() => {
      const {x,y,width,height} = document.getElementById('selection').getBoundingClientRect();
      return {x,y,width,height};
    })()`);
    const mouse = (type, x, y) => web.debugger.sendCommand('Input.dispatchMouseEvent', {
      type, x, y, button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount:1,
    });
    async function drag(x, y, dx, dy) {
      await mouse('mousePressed', x, y);
      await mouse('mouseMoved', x + dx, y + dy);
      await mouse('mouseReleased', x + dx, y + dy);
    }
    assert.deepEqual(await bounds(), original);
    await drag(original.x + 50, original.y + 50, 40, 30);
    const moved = { ...original, x:original.x + 40, y:original.y + 30 };
    assert.deepEqual(await bounds(), moved);
    await drag(moved.x + moved.width, moved.y + moved.height, 30, 40);
    const resized = { ...moved, width:moved.width + 30, height:moved.height + 40 };
    assert.deepEqual(await bounds(), resized);
    assert.deepEqual(prefs.screenshotTarget.rect, original);
    if (cancel) await web.debugger.sendCommand('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape' });
    else {
      await save('edit', overlay);
      const [x,y] = await web.executeJavaScript(`(() => {
        const r = document.getElementById('save').getBoundingClientRect();
        return [r.x + 10, r.y + 10];
      })()`);
      await mouse('mousePressed', x, y);
      await mouse('mouseReleased', x, y);
    }
    await waitClosed(overlay);
    assert.equal(await ui("!!$('region-name')"), false);
    assert.deepEqual(prefs.screenshotTarget.rect, cancel ? original : resized);
    assert.equal(prefs.screenshotTarget, prefs.contextTarget);
    assert.equal(prefs.screenshotTarget.name, 'Код');
    assert.equal(prefs.savedRegions.length, 2);
  }
  async function skipName() {
    await ui("$('region-name').querySelector('[type=button]').click()");
    await wait("!$('region-name')");
    assert.equal(await ui("$('quick-settings').hidden"), false);
  }
  async function nameRegion(name, id = 'quick-display') {
    await wait("$('region-name')?.open");
    await ui(`(() => {
      const input = $('region-name').querySelector('input');
      input.value = ${JSON.stringify(name)};
      input.dispatchEvent(new Event('input'));
    })()`);
    await save('name');
    await ui("$('region-name').querySelector('[type=submit]').click()");
    await wait("!$('region-name')");
    await wait(`$('${id}').selectedOptions[0].textContent.includes(${JSON.stringify(name)})`);
  }
  async function attach(index, width, height) {
    await ui("$('screen').click()");
    await wait(`state.attachments.length === ${index + 1} && !state.capturing`);
    const file = fixture.sessions.active().attachments[index];
    assert.equal(file.source, 'screen');
    assert.deepEqual(nativeImage.createFromPath(file.path).getSize(), { width, height });
  }

  async function checkHover(window, id, editor, notes) {
    const web = window.webContents;
    const visible = window.isVisible;
    // Let the preview handler run for the hidden fixture. All native show methods are still stubbed.
    window.isVisible = () => true;
    web.debugger.attach();
    const highlight = fixture.windows.displayHighlight;
    try {
      await web.executeJavaScript(`$('${id}').scrollIntoView({block:'center'}); $('${id}').showPicker()`, true);
      async function point(value, expectedWidth) {
        const { x, y } = await web.executeJavaScript(`(() => {
          const option = [...$('${id}').options].find(item => item.value === '${value}');
          option.scrollIntoView({ block: 'nearest' });
          const r = option.getBoundingClientRect();
          return { x: r.x + 12, y: r.y + r.height / 2 };
        })()`);
        await web.debugger.sendCommand('Input.dispatchMouseEvent', { type:'mouseMoved', x, y });
        await wait(() => highlight.ready && highlight.rect?.width === expectedWidth);
        const overlay = highlight.window;
        const bounds = overlay.getContentBounds();
        await wait(() => overlay.webContents.executeJavaScript(`document.body.getBoundingClientRect().width === ${expectedWidth}`));
        const rect = await overlay.webContents.executeJavaScript('document.body.getBoundingClientRect().toJSON()');
        assert.deepEqual([bounds.x + rect.x, bounds.y + rect.y, rect.height], [display.bounds.x + 112, display.bounds.y + 72, 200]);
        assert.equal(highlight.timer, undefined);
        assert.equal(prefs.screenshotTarget.name, 'Заметки');
        assert.equal(prefs.contextTarget, null);
      }
      await point(editor, 360);
      if (id === 'quick-display') await save('highlight', highlight.window);
      if (id === 'screenshot-source') await save('dashboard', window);
      await point(notes, 200);
      if (id === 'context-source') {
        await web.debugger.sendCommand('Input.dispatchMouseEvent', { type:'mouseMoved', x:2, y:2 });
        await wait(() => !highlight.window);
      }
      await web.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await wait(() => !highlight.window);
      if (window === panel) assert.equal(await ui("$('quick-settings').hidden"), false);
    } finally {
      web.debugger.detach();
      window.isVisible = visible;
      highlight.hide();
    }
  }

  await panel.loadFile(path.join(fixture.environment.rendererDir, 'panel/index.html'));
  await wait('!!state && state.connected');
  await ui("$('quick-toggle').click()");
  await wait("!$('quick-settings').hidden");
  await choose('21');
  await wait("state.preferences.displayId === '21'");
  await region(false);
  assert.deepEqual(prefs.screenshotTarget.rect, { x:112, y:72, width:360, height:200 });
  assert.equal(await ui("$('region-name').querySelector('input').value"), 'Область экрана 1');
  await skipName();
  assert.equal(prefs.savedRegions.length, 0);
  await wait("$('quick-display').value === 'current' && $('screen').title.includes('360 × 200')");
  await ui("$('quick-display').scrollIntoView({block:'center'})");
  await save('region');
  const previous = prefs.screenshotTarget;
  await region(true);
  assert.equal(prefs.screenshotTarget, previous);
  await attach(0, 720, 400);
  await ui("$('context-displays').open = true");
  await region(false, 'context-source');
  await skipName();
  await wait("document.querySelectorAll('option[value=delete-region]').length === 2");
  await choose('delete-region');
  await wait("!state.preferences.screenshotTarget && $('quick-display').value === '21'");
  assert.equal(prefs.contextTarget.kind, 'region');
  assert.equal(await ui("$('screen').title.includes('360 × 200')"), false);
  await choose('delete-region', 'context-source');
  await wait("!state.preferences.contextTarget && !document.querySelector('option[value=delete-region]')");
  assert.deepEqual(prefs.contextDisplays, []);
  assert.equal(await ui("state.attachments.length"), 1);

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
  await choose('window', 'context-source');
  await wait("document.querySelector('.window-list button') !== null");
  await ui("document.querySelector('.window-list button').click()");
  await wait("state.preferences.contextTarget?.id === 'window:820000:0' && !state.capturing");
  assert.equal(prefs.screenshotTarget.id, 'window:820001:0');
  await choose('', 'context-source');
  await choose('21');
  await wait("!state.preferences.contextTarget && !state.preferences.screenshotTarget && state.preferences.displayId === '21'");
  await attach(2, 1920, 1280);
  await region(false);
  await nameRegion('Редактор');
  const editor = await ui("$('quick-display').value");
  await region(false, 'quick-display', 312);
  assert.match(await ui("$('region-description').textContent"), /200 × 200/);
  await ui(`(() => {
    const input = $('region-name').querySelector('input');
    input.value = ' редактор ';
    input.dispatchEvent(new Event('input'));
  })()`);
  assert.equal(await ui("$('region-name').querySelector('[type=submit]').disabled"), true);
  await skipName();
  assert.equal(prefs.savedRegions.length, 1);
  await choose('name-region');
  await nameRegion('Заметки');
  const notes = await ui("$('quick-display').value");
  assert.notEqual(notes, editor);
  await checkHover(panel, 'quick-display', editor, notes);
  await checkHover(panel, 'context-source', editor, notes);
  const dashboard = fixture.windows.state.dashboard = new BrowserWindow({
    width: 920, height: 670, frame: false, show: false, webPreferences: fixture.environment.webPreferences,
  });
  await dashboard.loadFile(path.join(fixture.environment.rendererDir, 'dashboard/index.html'));
  await wait(() => dashboard.webContents.executeJavaScript('!!state'));
  await dashboard.webContents.executeJavaScript("showPage('general'); $('context-displays').open = true");
  await checkHover(dashboard, 'screenshot-source', editor, notes);
  await checkHover(dashboard, 'context-source', editor, notes);
  fixture.windows.state.dashboard = undefined;
  dashboard.destroy();
  await choose(editor, 'context-source');
  await wait("state.preferences.contextTarget?.name === 'Редактор'");
  assert.equal(await ui("!!$('region-name')"), false);
  await choose('name-region', 'context-source');
  await nameRegion('Код', 'context-source');
  assert.equal(prefs.screenshotTarget.name, 'Заметки');
  await attach(3, 400, 400);
  await choose(editor);
  await wait("$('screen').title.includes('Код')");
  await attach(4, 720, 400);
  await editRegion('context-source', false);
  await wait("$('screen').title.includes('390 × 240')");
  await editRegion('quick-display', true);
  assert.equal(await ui("$('quick-display').value"), editor);
  await attach(5, 780, 480);
  await choose(notes);
  await wait("state.preferences.screenshotTarget?.name === 'Заметки'");
  await choose('delete-region');
  await wait("!state.preferences.screenshotTarget && state.preferences.savedRegions.length === 1");
  assert.equal(prefs.contextTarget.name, 'Код');
  assert.equal(await ui("$('quick-display').value"), '21');
  await fixture.persistence.closeHistory();
  assert.equal(fixture.presentation.snapshot().problem, '');
  assert.deepEqual(errors, []);
  console.log('Capture sources passed: naming, hover, moving, resizing, saving, switching, deletion, Esc, windows and full monitor.');
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error);
  finish(1);
});

function finish(code) {
  fs.rmSync(data, { recursive: true, force: true });
  app.exit(code);
}
