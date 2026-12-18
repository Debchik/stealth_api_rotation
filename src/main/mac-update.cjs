const fs = require('node:fs');
const path = require('node:path');
const { APP_NAME, BUNDLE_ID, CAPTURE_BINARY } = require('../shared/branding.cjs');

// The public workflow signs both executables with a fresh personal certificate.
// Never silently change that certificate or cross over from a Developer ID build.
async function personalCertificate(bundle, runFile) {
  const { stdout } = await runFile('/usr/bin/codesign', ['-d', '-r-', bundle]);
  const leaf = /designated => identifier "local\.artemio" and certificate leaf = H"([0-9a-f]{40})"\s*$/i.exec(stdout)?.[1];
  if (!leaf) throw new Error('Expected a personal Artёmio signature.');
  return leaf;
}

async function prepareMacUpdate({ file, version }, resources, runFile) {
  const target = fs.realpathSync(path.resolve(resources, '../..'));
  const name = APP_NAME + '.app';
  if (path.basename(target).normalize() !== name.normalize()) throw new Error('Unexpected app location.');
  const stage = await fs.promises.mkdtemp(path.join(path.dirname(target), '.artemio-update-'));
  const incoming = path.join(stage, name);
  const previous = path.join(stage, 'previous.app');
  const cleanup = async () => {
    // Preserve the original bundle if even the rollback failed.
    if (!fs.existsSync(previous)) await fs.promises.rm(stage, { recursive: true, force: true });
  };
  try {
    await runFile('/usr/bin/ditto', ['-x', '-k', file, stage]);
    const entries = await fs.promises.readdir(stage);
    if (entries.length !== 1 || !(await fs.promises.lstat(incoming)).isDirectory()) throw new Error('Unexpected app archive.');
    const leaf = await personalCertificate(incoming, runFile);
    const verify = (id, executable, flags = []) => runFile('/usr/bin/codesign', [
      '--verify', '--strict', ...flags, '-R', `=identifier "${id}" and certificate leaf = H"${leaf}"`, executable,
    ]);
    await verify(BUNDLE_ID, incoming, ['--deep']);
    await verify(CAPTURE_BINARY, path.join(incoming, 'Contents', 'Resources', CAPTURE_BINARY));
    const { stdout } = await runFile('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw',
      path.join(incoming, 'Contents', 'Info.plist')]);
    if (stdout.trim() !== version) throw new Error('Unexpected app version.');
    const current = await personalCertificate(target, runFile);
    const original = fs.statSync(target);
    return {
      changedCertificate: current !== leaf,
      cleanup,
      async replace() {
        // Both renames stay on the same filesystem. Only replace the running copy.
        if (fs.statSync(target).ino !== original.ino) throw new Error('Installed app changed.');
        fs.renameSync(target, previous);
        try {
          fs.renameSync(incoming, target);
        } catch (error) {
          fs.renameSync(previous, target);
          throw error;
        }
        await fs.promises.rm(previous, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

module.exports = { prepareMacUpdate };
