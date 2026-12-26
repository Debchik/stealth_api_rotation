// Use a disposable Linux desktop with XTest and xdotool. Never run on a user's display.
const { app, BrowserWindow, screen } = require('electron');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { createEnvironment } = require('../../src/main/environment.cjs');
const { createWindows } = require('../../src/main/window-manager.cjs');
const environment = createEnvironment();
const mouse = (...args) => execFileSync('xdotool', args.map(String), {
  env: { ...process.env, DISPLAY: process.env.ARTEMIO_TEST_OUTER_DISPLAY || process.env.DISPLAY },
});

async function main() {
  assert.equal(process.env.ARTEMIO_TEST_DESKTOP, '1', 'Use a disposable Linux desktop only');
  const parts = {};
  for (const key of ['answers', 'attachments', 'lifecycle', 'providers', 'recording', 'sessions',
    'settings', 'windows', 'panelLayout']) parts[key] = { state: {} };
  parts.presentation = { update() {} };
  const manager = createWindows(environment, parts);
  const win = parts.windows.state.win = new BrowserWindow({ frame: false, width: 520, height: 360 });
  parts.windows.state.canUnlock = true;
  await win.loadURL('data:text/html,<body>Window<script>window.hits=0;onclick=()=>hits++</script>');
  if (environment.nativeWayland) win.setFullScreen(true);
  await wait(600);
  const { x, y } = win.getContentBounds();
  const clicks = () => win.webContents.executeJavaScript('hits');
  const move = dx => mouse('mousemove', x + dx, y + 100);
  const click = async () => { mouse('click', 1); await wait(120); };
  console.log('backend', app.commandLine.getSwitchValue('ozone-platform'), win.getContentBounds());
  if (environment.nativeWayland) {
    assert.ok(process.env.ARTEMIO_TEST_OUTER_DISPLAY, 'Run native Wayland in nested Weston');
    mouse('mousemove', 420, 400, 'mousemove_relative', 10, 10);
  }
  else move(90);
  await wait(200);
  if (!environment.nativeWayland) console.log('cursor', screen.getCursorScreenPoint());
  await click();
  assert.equal(await clicks(), 1, 'initial click');
  const pointer = [];
  const send = win.webContents.send.bind(win.webContents);
  win.webContents.send = (name, data) => {
    if (name === 'command') {
      pointer.push(data.pointerAt);
      if (data.pointerAt?.[0] > 240) manager.actions['pointer-region'](false);
    }
    send(name, data);
  };
  manager.actions['toggle-click-through'](true);
  manager.actions['pointer-region'](true);
  await wait(600);
  await click();
  assert.equal(await clicks(), 1, 'stationary pass-through');
  if (environment.nativeWayland) manager.actions['restore-interaction']();
  else move(310);
  await wait(200);
  await click();
  assert.equal(await clicks(), 2, 'interactive button region');
  if (!environment.nativeWayland) assert.ok(pointer.length > 1);
  manager.actions['lock-interaction']();
  await wait(300);
  await click();
  assert.equal(await clicks(), 2);
  manager.actions['restore-interaction']();
  await wait(300);
  await click();
  assert.equal(await clicks(), 3);
  console.log('PASS stationary, lock, restore', environment.nativeWayland ? 'native' : 'interactive');
}
app.whenReady().then(main).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
