const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { APP_NAME, APP_VERSION } = require('../shared/branding.cjs');
const { baseURL, digest, downloadUpdate } = require('./update-feed.cjs');
const { createGitHubFeed, releasesURL } = require('./github-updates.cjs');
const { prepareMacUpdate } = require('./mac-update.cjs');

function createUpdates({ dataDir, uiFixture, runFile }, parts, { app, shell, autoUpdater, dialog }) {
  const state = { phase: 'disabled', version: APP_VERSION };
  const controller = new AbortController();
  const signal = ms => AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]);
  let config, timer, pending, nativeReady = false, started = false;
  let github, offer, lastCheck = 0, checking = false;
  const set = (phase, next = '') => {
    Object.assign(state, { phase, next });
    parts.presentation.update();
  };
  const error = () => set('error');
  function start() {
    if (uiFixture || started) return;
    started = true;
    try {
      const file = app.isPackaged && path.join(process.resourcesPath, 'updates.json');
      config = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8'))
        : { provider: 'github', kind: 'manual' };
      const { channel, kind, url } = config;
      if (kind !== 'manual' && channel !== [process.platform, process.arch, kind].join('-')) throw new Error();
      if (config.provider === 'github') {
        github = createGitHubFeed(kind, process.arch);
        state.github = true;
        state.manualChecks = !app.isPackaged;
      } else {
        const root = baseURL(url);
        if (kind === 'mac') startNative(new URL(channel + '.json', root).href);
      }
      state.kind = kind;
      set('idle');
      if (!app.isPackaged) return;
      timer = setInterval(automatic, github ? 5 * 60 * 1000 : 6 * 60 * 60 * 1000);
      timer.unref();
      automatic();
    } catch { config = undefined; set('disabled'); }
  }

  function startNative(url) {
    autoUpdater.on('error', error);
    autoUpdater.on('update-not-available', () => set('current'));
    autoUpdater.on('update-available', () => set('downloading'));
    autoUpdater.on('update-downloaded', (_event, _notes, version) => {
      nativeReady = true;
      set('ready', version);
    });
    autoUpdater.setFeedURL({ url, serverType: 'json' });
  }

  function automatic() {
    if (app.isPackaged && parts.settings.state.preferences.autoUpdates !== false) void check(true);
  }

  async function check(background = false) {
    if (!config || checking || parts.lifecycle.state.quitting) return;
    if (!['idle', 'error', 'install-error', 'current', 'available', 'manual'].includes(state.phase) && !(github && state.phase === 'ready')) return;
    checking = true;
    lastCheck = Date.now();
    const silent = background && github && state.phase !== 'idle';
    if (!silent) set('checking');
    const previousPhase = state.phase;
    try {
      if (github) {
        const result = await github.check(signal(20000));
        // A user may have accepted the previous offer during a background check.
        if (controller.signal.aborted || previousPhase !== state.phase) return;
        offer = result.artifact;
        if (!offer || pending?.sha256 !== offer.sha256 || pending?.version !== offer.version) pending = undefined;
        state.history = result.history;
        state.size = offer?.size;
        set(!result.version ? 'current' : pending ? 'ready' : offer ? 'available' : 'manual', result.version);
        return;
      }
      if (config.kind === 'mac') { autoUpdater.checkForUpdates(); return; }
      pending = await downloadUpdate(config, APP_VERSION, path.join(dataDir, 'updates'), signal(30 * 60 * 1000));
      set(pending ? 'ready' : 'current', pending?.version);
    } catch {
      if (!controller.signal.aborted && previousPhase === state.phase && !(silent && state.next)) error();
    } finally { checking = false; }
  }

  function locked() {
    return parts.lifecycle.state.quitting || parts.answers.state.busy || parts.answers.state.requesting ||
      parts.recording.state.sessionRunning || parts.recording.state.audioBusy || parts.recording.pendingAudio() ||
      parts.live.liveStatus() || parts.attachments.state.capturing;
  }
  function launchSetup(file, restart) {
    return new Promise((resolve, reject) => {
      const flags = ['/S', '/ARTEMIOUPDATE'];
      if (!restart) flags.push('/NORESTART');
      const child = spawn(file, flags, { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  }

  // Capture eligibility before shutdown resets recording and answer state.
  function onExit() {
    if (github || state.phase !== 'ready' || config?.kind !== 'setup' || !pending ||
        parts.settings.state.preferences.autoUpdates === false || locked()) return;
    const { file, sha256 } = pending;
    return async (saved = true) => {
      if (!saved) return;
      if (await digest(file) !== sha256) throw new Error('Damaged update.');
      await launchSetup(file, false);
    };
  }

  async function quitToInstall(apply, stage) {
    if (!await parts.persistence.flush()) throw new Error();
    const install = async saved => {
      try {
        if (!saved) throw new Error();
        await apply();
      } catch {
        dialog.showErrorBox(APP_NAME, parts.presentation.ui('Could not install the update. Try again from Settings.'));
        if (!stage) app.relaunch();
      } finally {
        if (stage) {
          app.relaunch();
          await stage.cleanup();
        }
      }
    };
    if (!locked() && await parts.lifecycle.requestQuit({ update: { locked, install } })) return true;
    if (!controller.signal.aborted) set('ready', state.next);
    return false;
  }

  async function installMac() {
    const stage = await prepareMacUpdate(pending, process.resourcesPath, runFile);
    let accepted = false;
    try {
      if (locked()) return set('ready', pending.version);
      if (stage.changedCertificate) {
        const { ui } = parts.presentation;
        const { response } = await dialog.showMessageBox(parts.windows.dialogParent(), {
          type: 'warning', buttons: [ui('Cancel'), ui('Restart and install')], defaultId: 0, cancelId: 0,
          message: ui('Install Artёmio {version} from GitHub?', { version: pending.version }),
          detail: ui('This release uses a different self-signed certificate. macOS may ask for microphone and screen permissions again.'),
        });
        if (response !== 1) return set('ready', pending.version);
      }
      accepted = await quitToInstall(async () => {
        await stage.replace();
        await fs.promises.unlink(pending.file).catch(() => {});
      }, stage);
    } finally {
      if (!accepted) await stage.cleanup();
    }
  }

  async function install(version) {
    if (!['ready', 'available'].includes(state.phase) || locked() || (version && version !== state.next)) return;
    try {
      if (state.phase === 'available') {
        state.progress = 0;
        set('downloading', state.next);
        pending = await github.download(offer, path.join(dataDir, 'updates'), signal(30 * 60 * 1000), percent => {
          if (state.progress === percent) return;
          state.progress = percent;
          parts.presentation.update();
        });
        if (locked()) return set('ready', pending.version);
      }
      set('installing', state.next);
      if (nativeReady) {
        await quitToInstall(() => { parts.lifecycle.state.installUpdate = true; });
        return;
      }
      if (!pending || await digest(pending.file) !== pending.sha256) throw new Error();
      if (locked()) return set('ready', state.next);
      if (config.kind === 'mac') {
        await installMac();
      } else if (config.kind === 'setup') {
        const { file, sha256 } = pending;
        await quitToInstall(async () => {
          if (await digest(file) !== sha256) throw new Error('Damaged update.');
          await launchSetup(file, true);
        });
      } else {
        if (config.kind === 'deb') {
          if (await shell.openPath(pending.file)) throw new Error();
        } else shell.showItemInFolder(pending.file);
        set('ready', pending.version);
      }
    } catch {
      if (controller.signal.aborted) return;
      pending = undefined;
      if (github && state.phase === 'installing') set('install-error', state.next);
      else error();
    }
  }
  return {
    state, start, automatic, onExit, stop() { clearInterval(timer); controller.abort(); },
    onFocus() { if (github && Date.now() - lastCheck >= 2 * 60 * 1000) automatic(); },
    restart: () => autoUpdater.quitAndInstall(),
    actions: {
      'check-updates': () => check(), 'install-update': install,
      'open-releases': () => shell.openExternal(releasesURL),
    },
  };
}

module.exports = { createUpdates };
