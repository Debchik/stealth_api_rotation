const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { APP_ID, BUNDLE_ID } = require('../src/shared/branding.cjs');
const { interfaceLocales, translator } = require('../src/shared/i18n.js');
const { desktopActions, isCommand } = require('../src/main/desktop-actions.cjs');

const source = path.resolve(__dirname, '../native/macos/DesktopIntents.swift');
const moduleName = 'ArtemioDesktop';
const target = 'arm64-apple-macosx15.0';
const run = (...args) => execFileSync('/usr/bin/xcrun', args, { stdio: 'inherit' });
const read = (...args) => execFileSync('/usr/bin/xcrun', args, { encoding: 'utf8' }).trim();

function compileLauncher(stage, frameworks) {
  const protocols = path.join(stage, 'protocols.json');
  fs.writeFileSync(protocols, JSON.stringify(['AppIntent']));
  const object = path.join(stage, 'DesktopIntents.o');
  const main = path.join(stage, 'DesktopMain.o');
  const binary = path.join(stage, APP_ID);
  run('swiftc', '-O', '-target', target, '-parse-as-library', '-module-name', moduleName,
    '-emit-const-values', '-Xfrontend', '-const-gather-protocols-file', '-Xfrontend', protocols,
    '-emit-object', source, '-o', object);
  run('clang++', '-O2', '-std=c++17', '-target', target, '-c', path.join(path.dirname(source), 'DesktopMain.cc'), '-o', main);
  run('swiftc', '-target', target, main, object, '-F', frameworks, '-framework', 'Electron Framework',
    '-Xlinker', '-rpath', '-Xlinker', '@executable_path/../Frameworks', '-o', binary);
  return binary;
}

function localizeActions(resources) {
  for (const { id } of interfaceLocales) {
    const folder = path.join(resources, id + '.lproj');
    fs.mkdirSync(folder, { recursive: true });
    const ui = translator(id);
    const strings = desktopActions.map(({ label, page }) => {
      const key = isCommand(page) ? label : 'Open ' + label;
      return JSON.stringify(key) + ' = ' + JSON.stringify(ui(key)) + ';';
    });
    fs.writeFileSync(path.join(folder, 'Localizable.strings'), strings.join('\n') + '\n');
  }
}

// Match Xcode's ExtractAppIntentsMetadata phase for a single Swift source.
// The stock Electron executable has no Swift intent types to resolve at runtime.
function installIntents(contents) {
  const tool = 'appintentsmetadataprocessor';
  if (spawnSync('/usr/bin/xcrun', ['--find', tool]).status !== 0) {
    const message = 'App Intents and Spotlight actions require full Xcode. Select Xcode with DEVELOPER_DIR.';
    if (process.env.GITHUB_ACTIONS || process.env.ARTEMIO_MAC_IDENTITY) throw new Error(message);
    console.warn(message + ' Keeping the standard Electron launcher.');
    return false;
  }
  const stage = fs.mkdtempSync(path.resolve('.build/intents-'));
  try {
    const binary = compileLauncher(stage, path.join(contents, 'Frameworks'));
    const resources = path.join(contents, 'Resources');
    const list = (name, entry) => {
      const file = path.join(stage, name);
      fs.writeFileSync(file, entry ? entry + '\n' : '');
      return file;
    };
    const toolchain = path.resolve(path.dirname(read('--find', 'swiftc')), '../..');
    const build = read('xcodebuild', '-version').match(/Build version (\S+)/)[1];
    run(tool, '--toolchain-dir', toolchain, '--module-name', moduleName,
      '--sdk-root', read('--sdk', 'macosx', '--show-sdk-path'), '--xcode-version', build,
      '--platform-family', 'macOS', '--deployment-target', '15.0', '--target-triple', target,
      '--bundle-identifier', BUNDLE_ID, '--output', resources, '--binary-file', binary,
      '--source-file-list', list('sources', source), '--metadata-file-list', list('dependencies'),
      '--static-metadata-file-list', list('static-dependencies'), '--compile-time-extraction',
      '--swift-const-vals-list', list('constants', path.join(stage, 'DesktopIntents.swiftconstvalues')));
    const metadata = path.join(resources, 'Metadata.appintents', 'extract.actionsdata');
    if (!fs.statSync(metadata).size) throw new Error('Empty App Intents metadata');
    localizeActions(resources);
    fs.renameSync(binary, path.join(contents, 'MacOS', APP_ID));
    return true;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { compileLauncher, installIntents, localizeActions };
