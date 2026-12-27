const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createBlur, linuxDesktop, watchAdwaita } = require('../src/main/windows/linux-desktop.cjs');
const scenario = require('./helpers/app-scenario.cjs');

test('only KDE with an X11 window receives the blur hint, including XWayland', async () => {
  const calls = [];
  const runFile = async (command, args) => calls.push([command, args]);
  const handle = Buffer.alloc(8);
  handle.writeUInt32LE(0xfc000001);
  const win = { getNativeWindowHandle: () => handle, isDestroyed: () => false };
  for (const [env, nativeWayland] of [[{}, false], [{ XDG_CURRENT_DESKTOP: 'GNOME' }, false],
    [{ KDE_FULL_SESSION: 'true' }, true], [{ XDG_CURRENT_DESKTOP: 'KDE:Plasma' }, false]]) {
    await createBlur({ desktop: linuxDesktop(env), nativeWayland, runFile })(win, true);
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/usr/bin/python3');
  assert.deepEqual(calls[0][1].slice(-3), ['blur', String(0xfc000001), 'on']);
  const blur = createBlur({ desktop: 'kde', runFile });
  for (const value of [undefined, Buffer.alloc(2), Buffer.alloc(4)]) {
    await blur({ ...win, getNativeWindowHandle: () => value }, true);
  }
  assert.equal(calls.length, 1);
});

test('KWin changes are ordered even if Xlib fails, and closing the panel drops pending calls', async () => {
  const calls = [];
  const wait = Promise.withResolvers();
  let destroyed = false;
  const win = { getNativeWindowHandle: () => Buffer.from([1, 0, 0, 0]), isDestroyed: () => destroyed };
  const blur = createBlur({
    desktop: 'kde',
    async runFile(_, args) {
      calls.push(args.at(-1));
      if (calls.length === 1) await wait.promise;
    },
  });
  const enable = blur(win, true);
  const disable = blur(win, false);
  await Promise.resolve();
  assert.deepEqual(calls, ['on']);
  wait.reject(new Error('Missing Xlib'));
  await Promise.all([enable, disable]);
  const late = blur(win, true);
  destroyed = true;
  await late;
  assert.deepEqual(calls, ['on', 'off']);
});

test('KDE blur pauses in a contrast theme and resumes afterwards', async () => {
  const calls = [];
  const app = scenario({
    platform: 'linux', env: { XDG_CURRENT_DESKTOP: 'KDE', DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0' },
    execFile(command, args, _, callback) {
      calls.push(args.slice(-3));
      callback(null, '');
    },
  });
  app.run('win.getNativeWindowHandle = () => Buffer.from([42, 0, 0, 0])');
  await app.action('kde-blur', true);
  await app.action('theme', 'high-contrast-dark');
  await app.action('theme', 'light');
  await app.action('kde-blur', false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['on', 'off', 'on', 'off'].map(value => ['blur', '42', value]));
});

test('Libadwaita events handle missing color preferences, bad data and helper exit', () => {
  assert.equal(linuxDesktop({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), 'gnome');
  const changes = [];
  let child;
  const start = () => {
    child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill() { this.emit('close'); } });
    return child;
  };
  const watch = () => watchAdwaita(event => changes.push(event), start);
  const dark = { dark: true, highContrast: false, accent: '#3584e4' };
  const high = { dark: null, highContrast: true, accent: '' };
  const line = value => child.stdout.write(JSON.stringify(value) + '\n');
  watch();
  for (const value of [dark, { ...dark, accent: 'red' }, { ...dark, dark: 1 }, {}, high]) line(value);
  child.emit('error', new Error('GTK 4 missing'));
  child.emit('close');
  assert.deepEqual(changes, [dark, high, undefined]);
  const stop = watch();
  stop();
  line(dark);
  assert.equal(changes.length, 3);
});

test('native Wayland mode keeps the portal even with DISPLAY and skips compositor-owned movement', async () => {
  const app = scenario({ platform: 'linux', env: { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0', ARTEMIO_WAYLAND: 'native' } });
  await app.register();
  const view = app.snapshot();
  assert.ok(view.wayland && view.nativeWayland);
  assert.equal(view.waylandMask, false);
  assert.ok(!app.shortcuts.has(view.preferences.shortcuts.moveLeft));
  const changes = [];
  const blur = createBlur({ nativeWayland: true, desktop: 'kde', panelSurface: { blur: (_, enabled) => changes.push(enabled) } });
  blur({}, true);
  blur({}, false);
  assert.deepEqual(changes, [true, false]);
});
