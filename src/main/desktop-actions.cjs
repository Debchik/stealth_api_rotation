const path = require('node:path');
const { APP_NAME, BUNDLE_ID } = require('../shared/branding.cjs');

// Shell menus can outlive a session. Only expose fixed dashboard destinations.
const prefix = '--artemio-page=';
const desktopActions = [
  ['history', 'History'],
  ['modes', 'Modes'],
  ['settings', 'Settings'],
].map(([page, label]) => ({ page, label, argument: prefix + page }));

function desktopPage(argv) {
  const flags = argv.filter(arg => arg.startsWith(prefix));
  if (flags.length === 1) return desktopActions.find(action => action.argument === flags[0])?.page;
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

module.exports = { desktopActions, desktopPage, windowsTasks, linkStartMenuShortcut };
