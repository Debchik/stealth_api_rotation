// npm run locales:build && node_modules/.bin/electron tests/smoke/window-locales.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { tabContent } = require('../../src/main/windows/detached-tabs.cjs');
const { translator } = require('../../src/shared/i18n.js');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-window-locales-'));
app.setPath('userData', data);
process.env.ARTEMIO_DATA_DIR = data;
process.argv.push('--ui-fixture');
app.dock?.hide();
app.on('window-all-closed', () => {});

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.sessions.newSession();
  fixture.settings.state.preferences.uiLocale = 'ru';
  const state = fixture.presentation.snapshot();
  const ui = translator('ru');
  const { rendererDir, webPreferences } = fixture.environment;
  const detached = { preload: path.join(rendererDir, 'detached/preload.cjs') };
  // Hold back the first state until the page could have painted its static labels.
  ipcMain.handle('snapshot', () => ({}));
  const failures = [];
  for (const [file, selector, label, content] of [
    ['panel/index.html', '#session-toggle', 'Start session', state],
    ['dashboard/index.html', '#dashboard-menu', 'Artёmio menu', state],
    ['detached/index.html', '#dock', 'Return to panel', tabContent('chat', state)],
    ['detached/toolbar.html', '#listen', 'Listen', { locale: 'ru' }],
  ]) {
    const tab = file.startsWith('detached/');
    const win = new BrowserWindow({ show: false, webPreferences: tab ? detached : webPreferences });
    const web = win.webContents;
    await win.loadFile(path.join(rendererDir, file));
    const visibleLabel = () => web.executeJavaScript(`(() => {
      const button = document.querySelector('${selector}');
      if (button.checkVisibility({ visibilityProperty: true })) return button.innerText.trim() || button.ariaLabel;
    })()`);
    if (await visibleLabel()) failures.push(file);
    web.send(tab ? 'tab-content' : 'state', content);
    for (let i = 0; i < 80 && !await visibleLabel(); i++) await delay(25);
    assert.equal(await visibleLabel(), ui(label), file);
    win.destroy();
  }

  const win = new BrowserWindow({ show: false });
  const web = win.webContents;
  session.defaultSession.setUserAgent(web.getUserAgent(), 'ru');
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['file://*/*/locales.browser.js'] },
    (_, resume) => setTimeout(() => resume({}), 300));
  await win.loadFile(path.join(rendererDir, 'browser-extension/setup.html'));
  assert.equal(await web.executeJavaScript('document.title'), ui('extension.title'));
  // The setup script translates the page immediately before DOMContentLoaded.
  const earlyPaint = await web.executeJavaScript(`
    performance.getEntriesByName('first-contentful-paint').some(paint =>
      paint.startTime < performance.getEntriesByType('navigation')[0].domContentLoadedEventStart)
  `);
  if (earlyPaint) failures.push('browser-extension/setup.html');
  assert.deepEqual(failures, [], 'Windows exposed untranslated controls');
}

function finish(code) {
  // Chromium may still be releasing the temporary profile's cache files.
  try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 }); }
  catch (error) {
    console.error(error);
    code = 1;
  }
  app.exit(code);
}

app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error);
  finish(1);
});
