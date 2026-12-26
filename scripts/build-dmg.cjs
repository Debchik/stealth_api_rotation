const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { APP_NAME, APP_ID, APP_VERSION, BUNDLE_ID } = require('../src/shared/branding.cjs');
const { run, verifyBundle } = require('./signing/macos-tools.cjs');

// pkgbuild compares bundle and payload paths byte for byte in decomposed form.
const app = APP_NAME.normalize('NFD') + '.app';
const command = APP_ID + '-cli';
const bin = 'usr/local/bin';
const launcher = 'Applications/' + app + '/Contents/Resources/' + command;
const target = path.relative(bin, launcher);

// Refuse a name collision before replacing the app. Check again at link creation.
// Keep shared directories and their permissions out of the package payload.
function installScript(createLink) {
  return `#!/bin/sh
set -eu
volume="$3"
[ -n "$volume" ] || exit 1
for dir in usr usr/local ${bin} "Applications/${app}"; do
  if [ -L "$volume/$dir" ]; then
    echo "Unexpected symlink at /$dir" >&2
    exit 1
  fi
done
cli="$volume/${bin}/${command}"
if [ -L "$cli" ]; then
  link=$(/usr/bin/readlink "$cli")
  if [ "$link" = "${target}" ] || [ "$link" = "/${launcher}" ] || [ "$cli" -ef "$volume/${launcher}" ]; then
    exit 0
  fi
elif [ ! -e "$cli" ]; then
  ${createLink ? `[ -x "$volume/${launcher}" ]
  /bin/mkdir -p "$volume/${bin}"
  /bin/ln -sh "${target}" "$cli"` : ''}
  exit 0
fi
echo "Another command already exists at /${bin}/${command}" >&2
exit 1
`;
}

function buildInstaller(bundle, stage, output, identity) {
  const root = path.join(stage, 'payload');
  const scripts = path.join(stage, 'scripts');
  const components = path.join(stage, 'components.plist');
  fs.accessSync(path.join(bundle, 'Contents', 'Resources', command), fs.constants.X_OK);
  fs.mkdirSync(root);
  run('/bin/cp', ['-cR', bundle, path.join(root, app)]);
  fs.mkdirSync(scripts);
  fs.writeFileSync(path.join(scripts, 'preinstall'), installScript(false), { mode: 0o755 });
  fs.writeFileSync(path.join(scripts, 'postinstall'), installScript(true), { mode: 0o755 });
  // Installer must not relocate this app to another copy (e.g. one in Downloads).
  fs.writeFileSync(components, JSON.stringify([{
    RootRelativeBundlePath: app, BundleIsRelocatable: false, BundleHasStrictIdentifier: true,
    BundleIsVersionChecked: true, BundleOverwriteAction: 'upgrade',
  }]));
  run('/usr/bin/plutil', ['-convert', 'xml1', components]);
  run('/usr/bin/pkgbuild', [
    '--root', root, '--install-location', '/Applications', '--component-plist', components,
    '--identifier', BUNDLE_ID + '.installer', '--version', APP_VERSION, '--scripts', scripts,
    ...(identity ? ['--sign', identity] : []), output,
  ]);
}

function buildDmg(bundle, destination) {
  verifyBundle(bundle);
  const version = run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(bundle, 'Contents/Info.plist')]);
  if (version.trim() !== APP_VERSION) throw new Error('Rebuild the macOS app before packaging this version.');
  fs.mkdirSync(destination, { recursive: true });
  const stage = fs.mkdtempSync(path.join(destination, '.dmg-'));
  const name = APP_ID + '-' + APP_VERSION + '-darwin-arm64.dmg';
  try {
    const disk = path.join(stage, 'disk');
    const image = path.join(stage, name);
    fs.mkdirSync(disk);
    const pkg = path.join(disk, APP_NAME + '.pkg');
    buildInstaller(bundle, stage, pkg, process.env.ARTEMIO_MAC_INSTALLER_IDENTITY);
    execFileSync(process.execPath, [path.join(__dirname, '../tests/smoke/mac-installer.cjs'), pkg], { stdio: 'inherit' });
    run('/usr/bin/hdiutil', ['create', '-volname', APP_NAME, '-srcfolder', disk, '-format', 'UDZO', image]);
    run('/usr/bin/hdiutil', ['verify', image]);
    fs.renameSync(image, path.join(destination, name));
    console.log('Built ' + path.join(destination, name));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const dir = path.resolve(__dirname, '../.build/package');
  const bundle = process.argv[2] || path.join(dir, APP_NAME + '-darwin-arm64', APP_NAME + '.app');
  buildDmg(path.resolve(bundle), path.resolve(process.argv[3] || dir));
}

