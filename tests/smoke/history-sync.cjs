// npm run locales:build && node_modules/.bin/electron tests/smoke/history-sync.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { EventEmitter, once } = require('node:events');
const { app, BrowserWindow } = require('electron');
const { syncServer } = require('../../scripts/sync-server.cjs');
const { unseal } = require('../../src/main/sync/vault.cjs');
const { createActions } = require('../../src/main/actions.cjs');
const { createSync } = require('../../src/main/sync/service.cjs');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-history-sync-'));
const snapshot = path.join(directory, 'snapshot.enc');
const token = randomBytes(32).toString('base64url');
const server = syncServer(snapshot, token);
app.setPath('userData', directory);
process.env.ARTEMIO_DATA_DIR = directory;
process.argv.push('--ui-fixture');
app.dock?.hide();
let review, fixture;
const errors = [];
app.on('browser-window-created', (_, window) => {
  window.show = window.focus = () => {};
  window.isVisible = () => true;
  window.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
  window.webContents.ipc.once('review-ready', () => { review = window; });
});

async function wait(condition) {
  for (let i = 0; i < 160; i++) {
    if (await condition()) return;
    await delay(50);
  }
  throw new Error(condition.toString() + ' timed out. ' + errors.join('\n'));
}

async function smoke() {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  fixture = require('../../src/main/application.cjs').createApplication();
  // Exercise the session-only credential path without touching the OS keychain.
  Object.assign(fixture.sync, createSync(fixture.environment, fixture, { BrowserWindow }));
  Object.assign(fixture.actions, createActions(fixture));
  fixture.ipc.registerHandlers();
  fixture.providers.state.codex = Object.assign(new EventEmitter(), { contextBudget: () => ({}) });
  fixture.providers.usePreviewConnection();
  fixture.recording.state.audio = Object.assign(new EventEmitter(), { pending: new Map() });
  const chat = fixture.sessions.newSession();
  chat.notes = 'first snapshot';
  const window = fixture.windows.state.dashboard = new BrowserWindow({
    show: false, width: 900, height: 720,
    webPreferences: { ...fixture.environment.webPreferences, backgroundThrottling: false },
  });
  const ui = code => window.webContents.executeJavaScript(code);
  await window.loadFile(path.join(fixture.environment.rendererDir, 'dashboard/index.html'));
  await wait(() => ui('!!state'));
  await ui("showPage('general'); $('sync-setup').click(); $('sync-generate').click()");
  await wait(() => ui("$('sync-key').value.length === 43"));
  assert.ok(await ui("!$('sync-scopes').querySelector(':checked')"));
  const key = await ui("$('sync-key').value");
  await ui(`
    $('sync-url').value = 'http://127.0.0.1:${server.address().port}/sync';
    $('sync-token').value = '${token}';
    for (const check of $('sync-scopes').querySelectorAll('input')) check.click();
    $('sync-saved').click();
    $('sync-form').requestSubmit();
  `);
  await wait(() => !!review);
  assert.equal(fs.existsSync(snapshot), false);
  const prompt = await review.webContents.executeJavaScript('document.body.innerText');
  assert.match(prompt, /127\.0\.0\.1/);
  assert.ok(!prompt.includes(token) && !prompt.includes(key));
  await review.webContents.executeJavaScript("document.getElementById('apply').click()");
  await wait(() => ui("state.historySync.enabled && !state.historySync.busy && !$('sync-now').hidden"));
  assert.ok(await ui("$('sync-form').hidden && !$('sync-key').value && !$('sync-token').value"));
  assert.deepEqual(await ui('state.historySync.scopes.sort()'), ['attachments', 'materials', 'settings', 'workspaces']);
  const read = () => new Map(unseal(fs.readFileSync(snapshot), key).history).get(chat.id);
  assert.equal(read().notes, 'first snapshot');
  chat.notes = 'manual sync';
  await ui("$('sync-now').click()");
  await wait(() => read().notes === 'manual sync');
  await ui("$('sync-disable').click()");
  await wait(() => ui("!state.historySync.enabled && !$('sync-setup').hidden"));
  assert.equal(read().notes, 'manual sync');
  assert.equal(fs.existsSync(path.join(directory, 'sync.json')), false);
  assert.deepEqual(errors, []);
  console.log('PASS: encrypted sync confirmation, upload, manual refresh, secret removal and disconnection');
}

async function finish(code) {
  await fixture?.sync.stopSync();
  server.close();
  server.closeAllConnections();
  await fixture?.persistence.closeHistory();
  fs.rmSync(directory, { recursive: true, force: true });
  app.exit(code);
}
app.whenReady().then(smoke).then(() => finish(0), error => {
  console.error(error, errors);
  return finish(1);
});
