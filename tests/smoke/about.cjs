// npm run locales:build && node_modules/.bin/electron tests/smoke/about.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, session } = require('electron');
const { APP_NAME, APP_VERSION } = require('../../src/shared/branding.cjs');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-about-'));
app.setPath('userData', data);
process.env.ARTEMIO_DATA_DIR = data;
process.argv.push('--ui-fixture');
app.dock?.hide();

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.sessions.newSession();
  fixture.settings.state.preferences.uiLocale = 'ru';
  // Give Chromium time to paint the English template before the catalog arrives.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['file://*/*/locales.browser.js'] },
    (_, resume) => setTimeout(() => resume({}), 300));
  const first = Promise.withResolvers();
  app.once('browser-window-created', (_, window) => {
    // Sample the frame at show() without taking focus or waiting for the page to finish loading.
    window.show = () => {
      const title = window.getTitle();
      first.resolve(window.webContents.mainFrame.executeJavaScript(`[
        document.documentElement.lang, document.querySelector('.tagline').textContent,
        document.getElementById('app-version').textContent, document.getElementById('app-author').textContent,
      ]`).then(fields => [title, ...fields]));
    };
  });
  await fixture.windows.actions['open-about']();
  const ui = fixture.presentation.ui;
  assert.deepEqual(await first.promise, [
    ui('About {app}', { app: APP_NAME }), 'ru', ui('Open-source AI assistant'),
    ui('Version {version}', { version: APP_VERSION }), ui('Created by {author}', { author: 'Artem Vasilyev' }),
  ]);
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

setTimeout(() => {
  console.error('About did not open within 10 seconds');
  finish(1);
}, 10000);
app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error);
  finish(1);
});
