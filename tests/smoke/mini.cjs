// node_modules/.bin/electron tests/smoke/mini.cjs [--capture]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, nativeTheme } = require('electron');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-mini-'));
process.env.ARTEMIO_DATA_DIR = data;
app.setPath('userData', data);
app.dock?.hide();
process.argv.push('--ui-fixture');

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.ipc.registerHandlers();
  const provider = fixture.providers.state.codex = Object.assign(new EventEmitter(), {
    contextBudget: () => ({}), ask: async () => {},
  });
  fixture.providers.usePreviewConnection();
  fixture.sessions.newSession();
  fixture.recording.state.audio = Object.assign(new EventEmitter(), { pending: new Map() });
  fixture.lifecycle.bindEvents();
  const prefs = fixture.settings.state.preferences;
  Object.assign(prefs, { uiLocale: 'ru', screenUse: false, previewRequests: false, speakAnswers: false });
  nativeTheme.themeSource = 'dark';
  const win = fixture.windows.state.win = new BrowserWindow({
    ...fixture.panelLayout.initialSize(), frame: false, show: false, transparent: true, alwaysOnTop: true,
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    webPreferences: { ...fixture.environment.webPreferences, backgroundThrottling: false },
  });
  // Keep the entire test offscreen, including the answer's usual showWindow call.
  fixture.windows.showWindow = () => {};
  const web = win.webContents;
  const ui = code => web.executeJavaScript(code);
  const errors = [];
  web.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  await win.loadFile(path.join(fixture.environment.rendererDir, 'panel/index.html'));
  async function wait(code) {
    for (let i = 0; i < 80; i++) {
      if (await ui(code)) return;
      await delay(35);
    }
    throw new Error('Timed out waiting for ' + code + ' ' + JSON.stringify(errors));
  }
  async function check(name, width, height) {
    await web.capturePage(undefined, { stayHidden: true });
    await wait('innerWidth === ' + width + ' && innerHeight === ' + height);
    await delay(250);
    const image = await web.capturePage(undefined, { stayHidden: true });
    const pixels = image.toBitmap();
    const bottom = pixels.length - image.getSize().width * 4;
    assert.equal(pixels[bottom + 3], 0, name + ': bottom left corner');
    assert.equal(pixels.at(-1), 0, name + ': bottom right corner');
    assert.ok(pixels[bottom + 40 * 4 + 3] > 0, name + ': bottom edge');
    if (process.argv.includes('--capture')) {
      const folder = path.join(__dirname, '../../.build');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'mini-' + name + '.png'), image.toPNG());
    }
    const clipped = await ui(`[...document.querySelectorAll('.commandbar button, #ask-form button, #question, .toolbar button, #view-nav button')]
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.width && getComputedStyle(el).visibility === 'visible' &&
          (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight ||
            !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)));
      }).map(el => el.id)`);
    assert.deepEqual(clipped, [], name + ': ' + clipped);
  }
  await wait('!!state && state.connected');
  await ui('document.fonts.ready.then(() => true)');
  const original = win.getBounds();
  await check('full', 690, 500);
  const playStroke = () => ui("getComputedStyle(document.querySelector('#session-play path')).stroke");
  const fullPlayStroke = await playStroke();
  await ui("$('show-split').click(); $('mini-toggle').click()");
  await wait('state.mini && state.compact');
  await check('idle', 380, 104);
  assert.equal(await playStroke(), fullPlayStroke);
  assert.equal(await ui("document.querySelector('#mini-heading strong').textContent"), 'Artёmio');
  assert.equal(await ui("currentView"), 'chat');
  web.debugger.attach();
  await web.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  async function key(keyCode, selector) {
    web.sendInputEvent({ type: 'keyDown', keyCode });
    web.sendInputEvent({ type: 'keyUp', keyCode });
    await wait(`document.activeElement.matches('${selector}')`);
  }
  await ui('question.focus()');
  await key('F6', '.commandbar button');
  await key('F6', '#question');
  await key('F1', '#keyboard-help .keyboard-list');
  await wait("innerHeight >= 396 && $('keyboard-help').offsetHeight > 280");
  await key('Escape', '#question');
  await wait('state.compact && innerHeight === 104');
  web.debugger.detach();
  assert.equal(await ui("$('widget-resize').getAttribute('aria-label')"), 'Изменить размер виджета');
  web.sendInputEvent({ type: 'mouseDown', button: 'left', x: 369, y: 93, globalX: 869, globalY: 293, clickCount: 1 });
  await delay(65);
  web.sendInputEvent({ type: 'mouseMove', button: 'left', x: 335, y: 140, globalX: 835, globalY: 340, modifiers: ['leftButtonDown'] });
  await delay(80);
  web.sendInputEvent({ type: 'mouseUp', button: 'left', x: 335, y: 140, globalX: 835, globalY: 340, clickCount: 1 });
  await check('resized', 346, 151);
  await ui("question.value = 'Первая строка\\nВторая строка\\nТретья строка'");
  assert.ok(await ui('question.clientHeight >= 60'));
  await ui("question.value = ''; act('resize-widget', {width: 320, height: 96})");
  await check('smallest', 320, 96);
  await ui("$('compact-toggle').click()");
  await check('narrow-chat', 320, 396);
  await ui("$('compact-toggle').click()");
  await check('smallest-again', 320, 96);
  await ui("$('widget-resize').dispatchEvent(new MouseEvent('click', {detail:2}))");
  await check('reset', 380, 104);
  const prompt = 'Что решили по запуску?';
  prefs.previewRequests = true;
  fixture.sessions.active().attachments.push({ id: 'notes', kind: 'document', name: 'План.md', text: 'Тестовый план' });
  fixture.presentation.update();
  await wait("!$('attachment').hidden");
  await check('attachment', 380, 170);
  await ui("question.value = " + JSON.stringify(prompt) + "; $('ask-form').requestSubmit()");
  await wait("$('request-preview').open && innerHeight === 396");
  assert.equal(await ui("$('outgoing-content').textContent.includes('Тестовый план')"), true);
  assert.equal(await ui("document.activeElement.id"), 'outgoing-cancel');
  await ui("$('outgoing-confirm').click()");
  await wait('state.busy && !state.compact');
  provider.emit('delta', 'Договорились **начать с пилота** в понедельник.\n\n- Анна соберёт обратную связь.\n- Илья проверит метрики в пятницу.');
  provider.emit('completed', { status: 'completed' });
  await wait("!state.busy && $('messages').textContent.includes('пилота')");
  await check('reply', 380, 396);
  await ui("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await wait('state.compact');
  nativeTheme.themeSource = 'light';
  await wait("matchMedia('(prefers-color-scheme: light)').matches");
  assert.equal(await playStroke(), 'rgb(255, 255, 255)');
  Object.assign(fixture.recording.state, { sessionRunning: true, listening: true, captureStartedAt: Date.now() });
  prefs.contentProtection = true;
  fixture.presentation.update();
  await wait('state.listening');
  await check('recording', 380, 104);
  assert.equal(await ui("$('mini-private').hasAttribute('hidden')"), false);
  prefs.contextDisplays = ['fixture'];
  prefs.answerFontSize = 24;
  fixture.presentation.update();
  await wait('state.preferences.answerFontSize === 24');
  await check('context', 380, 104);
  prefs.contextDisplays = [];
  prefs.answerFontSize = 14;
  await ui("question.value = 'Черновик'; $('mini-toggle').click()");
  await wait('!state.mini && !state.compact');
  await check('restored', 690, 500);
  assert.deepEqual(win.getBounds(), original);
  assert.equal(await ui("currentView"), 'split');
  assert.equal(await ui("question.value"), 'Черновик');
  assert.equal(fixture.sessions.active().messages.length, 2);
  assert.deepEqual(errors, []);
  console.log('Mini passed: collapse, answer, recording, split view and draft restoration');
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error);
  finish(1);
});

function finish(code) {
  fs.rmSync(data, { recursive: true, force: true });
  app.exit(code);
}
