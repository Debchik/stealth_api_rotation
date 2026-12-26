// Exercise the actual package without administrator access or touching the host install.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync, spawnSync } = require('node:child_process');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { APP_ID, APP_NAME, APP_VERSION } = require('../../src/shared/branding.cjs');
const { verifyBundle } = require('../../scripts/signing/macos-tools.cjs');

const pkg = resolve(process.argv[2]);
const temp = fs.mkdtempSync(join(tmpdir(), 'artemio installer '));
const volume = join(temp, 'Test Volume');
const expanded = join(temp, 'expanded');
const bin = join(volume, 'usr/local/bin');
const cli = join(bin, APP_ID + '-cli');
const env = { HOME: temp, PATH: '/usr/bin:/bin', ARTEMIO_DATA_DIR: join(temp, 'profile') };
const install = step => execFileSync(join(expanded, 'Scripts', step), [pkg, '/Applications', volume], { env, cwd: temp });
try {
  execFileSync('/usr/sbin/pkgutil', ['--expand-full', pkg, expanded]);
  const info = fs.readFileSync(join(expanded, 'PackageInfo'), 'utf8');
  assert.match(info, /install-location="\/Applications"/);
  assert.match(info, /relocatable="false"/);
  fs.mkdirSync(volume);
  install('preinstall');
  assert.ok(!fs.existsSync(bin));
  fs.renameSync(join(expanded, 'Payload'), join(volume, 'Applications'));
  const app = join(volume, 'Applications', APP_NAME + '.app');
  verifyBundle(app);
  install('postinstall');
  const link = fs.lstatSync(cli);
  assert.ok(link.isSymbolicLink());
  assert.equal(fs.statSync(cli).ino, fs.statSync(join(app, 'Contents/Resources', APP_ID + '-cli')).ino);
  install('preinstall');
  install('postinstall');
  assert.equal(fs.lstatSync(cli).ino, link.ino);

  for (const cwd of [temp, '/']) {
    const run = command => execFileSync('/bin/zsh', ['-f', '-c', command], {
      env: { ...env, PATH: bin + ':' + env.PATH }, cwd, timeout: 30000, encoding: 'utf8',
    });
    assert.equal(run('artemio-cli --version').trim(), APP_VERSION);
    assert.match(run('artemio-cli'), /Artёmio CLI/);
  }

  fs.unlinkSync(cli);
  for (const entry of ['file', 'symlink']) {
    if (entry === 'file') fs.writeFileSync(cli, 'other');
    else fs.symlinkSync('another-tool', cli);
    for (const step of ['preinstall', 'postinstall']) {
      const result = spawnSync(join(expanded, 'Scripts', step), [pkg, '/Applications', volume], { env, encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Another command already exists/);
    }
    assert.equal(entry === 'file' ? fs.readFileSync(cli, 'utf8') : fs.readlinkSync(cli), entry === 'file' ? 'other' : 'another-tool');
    fs.unlinkSync(cli);
  }
  console.log('PASS: macOS package, global CLI, repeat installation and name conflicts');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
