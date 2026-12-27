const path = require('node:path');
const { APP_NAME, BUNDLE_ID } = require('../shared/branding.cjs');

// Shell menus can outlive a session. Only expose fixed actions, never chat names or user-supplied arguments.
const prefix = '--artemio-page=';
const desktopActions = [
  ['history', 'History'],
  ['modes', 'Modes'],
  ['settings', 'Settings'],
  ['new-chat', 'New chat'],
  ['start-recording', 'Start recording'],
  ['choose-mode', 'Choose mode'],
].map(([page, label]) => ({ page, label, argument: prefix + page }));

function desktopPage(argv) {
  const flags = argv.filter(arg => arg.startsWith(prefix));
  if (flags.length === 1) return desktopActions.find(action => action.argument === flags[0])?.page;
}

const isCommand = page => ['new-chat', 'start-recording', 'choose-mode'].includes(page);

function createDesktopDispatcher(parts, dialog) {
  let recordingPrompt = false;
  return async page => {
    const state = parts.recording.state;
    const { ui } = parts.presentation;
    if (!isCommand(page) || parts.lifecycle.state.quitting) return;
    if (state.permissionsOnboarding) return parts.windows.openDashboard();
    const session = parts.sessions.active();
    if (page === 'new-chat') {
      if (state.listening || state.sessionRunning || state.audioBusy || parts.live.liveStatus()) return parts.windows.showWindow();
      return parts.actions.action('start', { newChat: true });
    }
    if (page === 'choose-mode') {
      parts.windows.showWindow();
      return parts.actions.action('choose-mode');
    }
    parts.windows.showWindow();
    // An OS launcher can also be invoked by another process. A repeated
    // request must never toggle an existing recording off or start silently.
    if (recordingPrompt || state.listening || state.audioBusy || parts.live.liveStatus()) return;
    recordingPrompt = true;
    try {
      const result = await dialog.showMessageBox({
        type: 'question', message: ui('Start recording in this chat?'),
        buttons: [ui('Cancel'), ui('Start recording')], defaultId: 0, cancelId: 0,
      });
      if (result.response === 1 && session === parts.sessions.active() && !state.listening && !state.audioBusy &&
          !parts.lifecycle.state.quitting && !parts.live.liveStatus()) await parts.actions.action('listen');
    } finally { recordingPrompt = false; }
  };
}

function windowsTasks(executable, ui) {
  return desktopActions.map(({ label, argument }) => ({
    program: executable, arguments: argument, title: ui(label), description: ui(label),
    iconPath: executable, iconIndex: 0,
  }));
}

function linkStartMenuShortcut(shell, appDataDir, executable) {
  // Match the installer shortcut to the running app's Jump List. Portable
  // copies must not create or repoint the installed app's Start menu entry.
  const link = path.join(appDataDir, 'Microsoft', 'Windows', 'Start Menu', 'Programs', APP_NAME + '.lnk');
  try {
    const { target, args, appUserModelId } = shell.readShortcutLink(link);
    if (target === executable && !args && !appUserModelId) {
      shell.writeShortcutLink(link, 'update', { target, appUserModelId: BUNDLE_ID });
    }
  } catch {
    // Missing or read-only shortcut. Taskbar actions are still available.
  }
}

module.exports = { isCommand, createDesktopDispatcher, desktopActions, desktopPage, windowsTasks, linkStartMenuShortcut };
