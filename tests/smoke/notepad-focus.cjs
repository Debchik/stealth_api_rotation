// macOS, with a graphical session. Run node scripts/compile-window-focus.cjs and npm run locales:build first.
// node_modules/.bin/electron tests/smoke/notepad-focus.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-focus-'));
app.setPath('userData', root);
process.env.ARTEMIO_DATA_DIR = root;
process.argv.push('--ui-fixture');
app.dock?.hide();
app.on('browser-window-created', (_, window) => window.setOpacity(0));

async function wait(check, where) {
  for (let i = 0; i < 80; i++) {
    if (await check()) return;
    await delay(25);
  }
  throw new Error('Focus did not reach ' + where);
}

async function testWindow() {
  const window = new BrowserWindow({ show: false, width: 360, height: 330 });
  await window.loadURL('data:text/html,<input autofocus>');
  return window;
}

// A separate app with two windows. Check which window receives focus without
// sending any system keystrokes or interacting with the user's own apps.
async function peer() {
  const windows = [await testWindow(), await testWindow()];
  process.on('message', index => {
    if (index === 'quit') return finish(0);
    if (index === 'focused') return process.send(windows.findIndex(window => window.isFocused()));
    windows[index].show();
    app.focus({ steal: true });
    windows[index].focus();
  });
  process.once('disconnect', () => finish(0));
  process.send('ready');
}

async function smoke() {
  const fixture = require('../../src/main/application.cjs').createApplication();
  fixture.sessions.newSession();
  const panel = fixture.windows.state.win = await testWindow();
  const toggle = fixture.windows.detached.toggleNotepad;
  const editor = () => fixture.windows.detached.tabs.get('notepad').window;
  const other = spawn(process.execPath, [__filename, '--peer'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const reply = () => new Promise(resolve => other.once('message', resolve));
  const remoteFocused = async index => {
    other.send('focused');
    return await reply() === index;
  };
  const escape = async () => {
    const window = editor();
    await wait(() => window.isFocused(), 'editor');
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait(() => !window.isVisible(), 'hidden editor');
  };
  try {
    assert.equal(await reply(), 'ready');
    panel.show();
    await wait(() => panel.isFocused(), 'panel');
    await toggle();
    await escape();
    await wait(() => panel.isFocused(), 'original panel');
    for (const index of [0, 1]) {
      if (index === 1) panel.hide();
      other.send(index);
      await wait(() => remoteFocused(index), 'meeting window');
      await toggle();
      await escape();
      await wait(() => remoteFocused(index), 'original meeting window ' + index);
      assert.equal(panel.isVisible(), index === 0);
    }
    await toggle();
    await wait(() => editor().isFocused(), 'editor before switching away');
    other.send(0);
    await wait(() => remoteFocused(0), 'another meeting window');
    await toggle();
    await delay(120);
    assert.ok(await remoteFocused(0), 'hiding unfocused notes must not switch apps');
    console.log('PASS: Escape restores the panel and the previously focused window of a separate app');
  } finally {
    other.send('quit');
  }
}

function finish(code) {
  fs.rmSync(root, { force: true, recursive: true });
  app.exit(code);
}
setTimeout(() => finish(1), 15000).unref();
app.whenReady().then(process.argv.includes('--peer') ? peer : () => smoke().then(() => finish(0))).catch(error => {
  console.error(error);
  finish(1);
});
