const { app, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { APP_NAME, BUNDLE_ID } = require('../shared/branding.cjs');
const { desktopPage, linkStartMenuShortcut } = require('./desktop-actions.cjs');
const { importLegacyHistory } = require('./history-migration.cjs');
const { resolveLocale } = require('../shared/i18n.js');
const { errorNotice } = require('../shared/errors.cjs');
const { startRestartMonitor } = require('./restart-monitor.cjs');

function createLifecycle(environment, parts) {
  const { applicationAudio, dataDir, importFrom, root, uiFixture } = environment;
  const lifecycleState = parts.lifecycle.state;
  const settingsState = parts.settings.state;
  let historyReady = false;
  let windowsReady = false;
  let stopMonitor;
  let cliServer;
  let initialPage = desktopPage(process.argv);

  Object.assign(lifecycleState, {
    quitting: false,
    readyToQuit: false,
  });

  function bindEvents() {
    parts.answers.bindProviderEvents();
    parts.recording.bindRecordingEvents();
  }

  async function startReady() {
    if (environment.windows && app.isPackaged) linkStartMenuShortcut(shell, environment.appDataDir, process.execPath);
    const systemLocale = resolveLocale(...(app.getPreferredSystemLanguages?.() || []), app.getLocale?.());
    settingsState.preferences.uiLocale = systemLocale;
    if (!app.isPackaged) app.dock?.setIcon(path.join(root, 'assets', 'artemio.png'));
    if (importFrom) await importLegacyHistory(path.resolve(importFrom), dataDir);
    for (const folder of ['images', 'workspace']) {
      await fs.mkdir(path.join(dataDir, folder), { recursive: true });
    }
    await parts.providers.loadApiSettings();
    await parts.persistence.restoreHistory({ applicationAudio, systemLocale });
    if (lifecycleState.quitting) return;
    historyReady = true;
    parts.recording.preparePermissionOnboarding();
    await parts.materials.loadMaterials();
    parts.windows.initializeTheme();
    parts.providers.initializeProvider(parts.sessions.restoreActiveSession());
    parts.recording.initializeAudio();
    bindEvents();
    await parts.windows.initializeWindows();
    if (lifecycleState.quitting) return;
    windowsReady = true;
    parts.screenContext.initialize();
    if (uiFixture) parts.windows.showWindow();
    else {
      const restored = parts.recovery.startRecovery();
      if (!restored) parts.windows.openInitialWindow(initialPage);
      else if (initialPage) parts.windows.openDashboard(initialPage);
      stopMonitor = startRestartMonitor({ app, environment, onShutdown: parts.recovery.finishRecovery });
      parts.persistence.save();
    }
    await parts.shortcuts.initializeShortcuts();

    if (uiFixture) {
      parts.providers.usePreviewConnection();
      parts.sessions.seedPreview();
      parts.presentation.update();
    } else if (!parts.recording.state.permissionsOnboarding) activateServices();
    // Only the initial launch can opt in. A second instance cannot enable
    // terminal access to a running profile.
    if (!lifecycleState.quitting && process.argv.includes('--enable-cli')) {
      const { startServer } = require('../cli/connection.cjs');
      const { runCommand } = require('./cli-commands.cjs');
      cliServer = startServer(dataDir, (argv, signal) => runCommand(parts, argv, signal))
        .catch(error => { console.error('Could not start Artёmio CLI.', error.code); });
    }
  }

  function activateServices() {
    if (!historyReady || uiFixture || lifecycleState.quitting || lifecycleState.activated) return;
    lifecycleState.activated = true;
    parts.updates.start();
    if (settingsState.preferences.speechToText !== 'codex') void parts.actions.action('download-speech-model');
    const connection = parts.providers.connect();
    void parts.recording.recoverPendingAudio();
    void parts.recovery.resumeMedia(connection).catch(parts.presentation.report);
  }

  let finishingEdits = false;
  async function requestQuit({ interactive = true } = {}) {
    if (lifecycleState.quitting || finishingEdits) return false;
    if (windowsReady) {
      finishingEdits = true;
      try {
        if (!await parts.ipc.flushEdits()) {
          if (!interactive) return false;
          const { ui } = parts.presentation;
          const { response } = await dialog.showMessageBox({
            type: 'warning', message: ui('Some changes could not be saved. Quit anyway?'),
            buttons: [ui('Cancel'), ui('Quit Artёmio')], defaultId: 0, cancelId: 0,
          });
          if (response !== 1) return false;
        }
      } finally {
        finishingEdits = false;
      }
    }
    stopMonitor?.();
    parts.recovery.finishRecovery();
    const installOnExit = parts.updates.onExit();
    lifecycleState.quitting = true;

    parts.updates.stop();
    parts.screenContext.reset();
    parts.presentation.cancelPendingUpdate();
    parts.attachments.clearFileMentionSearch();
    parts.tracker.reset();
    parts.answers.closeAnswerWork();
    const live = parts.live.endLive();
    parts.shortcuts.closeShortcuts();
    const windowLog = parts.windows.closeWindowResources();
    const audio = parts.recording.closeRecording();
    const materials = parts.materials.closeMaterials();
    const finishChat = async () => {
      let timeout;
      try {
        await Promise.race([live, new Promise(resolve => { timeout = setTimeout(resolve, 2000); })]);
      } finally {
        clearTimeout(timeout);
        await parts.providers.disconnectProvider();
      }
      try { return historyReady && await parts.persistence.flush(); }
      finally { await parts.persistence.closeHistory(); }
    };
    void Promise.allSettled([finishChat(), windowLog, audio, materials]).then(async results => {
      // Keep the connection alive long enough to acknowledge a CLI quit.
      const closeCli = await cliServer;
      if (closeCli) await closeCli().catch(() => {});
      if (installOnExit) {
        const saved = Boolean(results[0].value && results.every(result => result.status === 'fulfilled'));
        // Even a failed shutdown must discard a staged Mac bundle.
        await installOnExit(saved).catch(() => {});
      }
    }).finally(() => {
      lifecycleState.readyToQuit = true;
      if (lifecycleState.installUpdate) parts.updates.restart();
      else app.quit();
    });
    return true;
  }

  function start() {
    if (app.requestSingleInstanceLock()) {
      if (environment.windows && app.isPackaged) app.setAppUserModelId(BUNDLE_ID);
      app.on('second-instance', (_event, argv) => {
        if (argv.includes('--artemio-restarted')) return;
        const page = desktopPage(argv);
        if (windowsReady) parts.windows.openDashboard(page);
        else if (page) initialPage = page;
      });
      app.whenReady().then(startReady).catch(error => {
        dialog.showErrorBox(APP_NAME, parts.presentation.ui('Could not open Artёmio. {detail}', { detail: errorNotice(error) }));
        app.quit();
      });
    } else app.quit();

    parts.ipc.registerHandlers();
    app.on('activate', () => { if (windowsReady) parts.windows.openDashboard(); });
    app.on('before-quit', event => {
      if (lifecycleState.readyToQuit) return;
      event.preventDefault();
      return requestQuit();
    });
    app.on('window-all-closed', () => app.quit());
  }

  return {
    bindEvents, start, activateServices, requestQuit,
  };
}

module.exports = { createLifecycle };
