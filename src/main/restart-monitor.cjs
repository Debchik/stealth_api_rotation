const { spawn } = require('node:child_process');

const RESTARTED = '--artemio-restarted';

// Runs in a separate Node process. Only the main process holds the other end
// of the pipe. A crash closes it even when no JS shutdown handler can run.
function watchParent() {
  const { spawn } = require('node:child_process');
  process.stdin.on('error', () => {}); // A broken pipe can also signal close on Windows.
  process.stdin.once('close', () => {
    // Let the OS release the single-instance lock before starting Electron.
    setTimeout(() => {
      delete process.env.ELECTRON_RUN_AS_NODE;
      const app = spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore' });
      app.on('error', () => {}); // The executable may no longer be present.
      app.unref();
    }, 500);
  });
  process.stdin.resume();
}

function startRestartMonitor({ app, environment, onShutdown, electron }) {
  if (environment.uiFixture || process.type !== 'browser' || process.env.NODE_TEST_CONTEXT ||
      !app.hasSingleInstanceLock()) return;

  const { powerMonitor, BrowserWindow } = electron || require('electron');
  let child, stopped = false;
  function arm() {
    // Only the trusted development app path is needed. Do not replay shell
    // actions, open-file arguments or debug switches from the first launch.
    const args = app.isPackaged ? [] : [environment.root];
    try {
      // The inline entry point also works when this file lives inside app.asar.
      child = spawn(environment.launcherPath || process.execPath, ['-e', `(${watchParent})()`, '--', ...args, RESTARTED], {
        detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      child.on('error', () => {});
      child.stdin?.on('error', () => {});
      child.stdin?.unref();
      child.unref();
    } catch { /* Missing process resources must not prevent startup. */ }
  }

  // Don't restart a crashing build indefinitely. A recovered instance must
  // first finish startup and then run for a full minute before rearming.
  const timer = process.argv.includes(RESTARTED) ? setTimeout(arm, 60_000).unref() : undefined;
  if (!timer) arm();
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    child?.kill();
    powerMonitor.removeListener('shutdown', shutdown);
    app.removeListener('browser-window-created', observe);
    for (const win of BrowserWindow.getAllWindows()) win.removeListener('session-end', shutdown);
  }

  // Windows can end the desktop session without sending before-quit. Linux
  // and macOS report system shutdown via powerMonitor instead.
  function shutdown() {
    if (stopped) return;
    stop();
    onShutdown?.();
  }
  function observe(_event, win) {
    win.once('session-end', shutdown);
  }
  powerMonitor.once('shutdown', shutdown);
  for (const win of BrowserWindow.getAllWindows()) observe(null, win);
  app.on('browser-window-created', observe);
  return stop;
}

module.exports = { startRestartMonitor };
