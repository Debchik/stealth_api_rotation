// node tests/smoke/crash-recovery.cjs
// Two real, offscreen Electron launches. No accounts, audio, F-keys or updates.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

async function waitFor(condition) {
  for (let i = 0; i < 250; i++) {
    if (await condition()) return;
    await delay(50);
  }
  throw new Error('Timed out waiting for ' + condition);
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-smoke-recovery-'));
  const result = path.join(dir, 'result');
  try {
    const child = spawn(require('electron'), [__filename], {
      env: { ...process.env, ARTEMIO_RECOVERY_TEST: dir }, stdio: 'inherit',
    });
    const [, signal] = await once(child, 'exit');
    await waitFor(() => fs.existsSync(result));
    const report = JSON.parse(fs.readFileSync(result, 'utf8'));
    // Chromium finishes flushing its profile after will-quit.
    await waitFor(() => {
      try { process.kill(report.pid, 0); return false; }
      catch (error) { return error.code === 'ESRCH'; }
    });
    assert.equal(report.message, 'ok');
    if (process.platform !== 'win32') assert.equal(signal, 'SIGKILL');
    console.log('PASS: renderer reload, main restart, workspace, draft, transcript, simulated capture and clean exit.');
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

async function verify() {
  const { app, dialog } = require('electron');
  const dir = process.env.ARTEMIO_RECOVERY_TEST;
  assert.ok(dir && path.basename(dir).startsWith('artemio-smoke-recovery-'));
  const restarted = process.argv.includes('--artemio-restarted');
  process.env.ARTEMIO_DATA_DIR = dir;
  for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir);
  app.dock?.hide();
  app.commandLine.appendSwitch('mute-audio');
  const finish = message => fs.writeFileSync(path.join(dir, 'result'), JSON.stringify({ message, pid: process.pid }));
  const fail = error => {
    finish(error.stack || String(error));
    app.exit(1);
  };
  dialog.showErrorBox = (_, message) => fail(new Error(message));
  dialog.showMessageBox = async () => ({ response: 1 });
  setTimeout(() => fail(new Error('Electron startup timed out')), 20000).unref();
  const parts = require('../../src/main/application.cjs').createApplication();
  // Only the monitor reads this entry point at launch time. Never relaunch
  // the normal app in a smoke test, even when the first process crashes.
  parts.environment.root = __filename;
  const skip = () => {};
  Object.assign(parts.providers, {
    loadApiSettings: skip, initializeProvider() { parts.providers.state.codex = new EventEmitter(); },
    connect: async () => parts.providers.usePreviewConnection(), disconnectProvider: skip,
    refreshCodexProfiles: skip, refreshClaudeProfiles: skip,
  });
  parts.materials.loadMaterials = skip;
  parts.updates.start = skip;
  parts.windows.openInitialWindow = skip;
  parts.windows.openDashboard = skip;
  parts.recording.preparePermissionOnboarding = skip;
  let captures = 0;
  parts.recording.initializeAudio = () => {
    // Explicitly stub both the permission check and the input device.
    parts.recording.capturePermissions.microphoneStatus = () => 'granted';
    parts.recording.state.audio = Object.assign(new EventEmitter(), {
      pending: new Map(), close: skip, usesCodex: () => false, engineLabel: () => 'Local',
      async start() { captures++; this.emit('listening', true); },
    });
  };
  parts.shortcuts.initializeShortcuts = skip;
  parts.shortcuts.updateShortcutRegistration = async () => {};
  parts.lifecycle.start();
  try {
    await waitFor(() => parts.providers.state.connected);
    const panel = parts.windows.state.win;
    const ui = code => panel.webContents.executeJavaScript(code);
    await waitFor(() => ui('!!state?.session'));
    if (!restarted) {
      assert.equal(captures, 0);
      await parts.actions.action('listen');
      parts.recording.state.audio.emit('transcript', {
        sessionId: parts.sessions.active().id, source: 'Computer', at: 10, text: 'Ready to ship.',
      });
      await ui("showView('transcript'); question.value = 'Offline draft'; question.dispatchEvent(new Event('input')); true");
      await waitFor(() => parts.sessions.active().draft === 'Offline draft' &&
        parts.windows.recoverySnapshot().panel?.page === 'transcript');
      const loaded = once(panel.webContents, 'did-finish-load');
      panel.webContents.forcefullyCrashRenderer();
      await loaded;
      await waitFor(() => ui("currentView === 'transcript' && question.value === 'Offline draft'"));
      assert.equal(captures, 1);
      assert.equal(await parts.persistence.flush(), true);
      process.kill(process.pid, 'SIGKILL');
    } else {
      await waitFor(() => ui("currentView === 'transcript' && question.value === 'Offline draft'"));
      assert.equal(parts.sessions.active().transcript[0].text, 'Ready to ship.');
      assert.equal(captures, 1);
      assert.equal(parts.recording.state.listening, true);
      assert.equal(panel.isVisible(), false);
      app.once('will-quit', () => finish(fs.existsSync(path.join(dir, 'running-session')) ? 'Marker still armed' : 'ok'));
      app.quit();
    }
  } catch (error) { fail(error); }
}

void (process.versions.electron ? verify() : run()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
