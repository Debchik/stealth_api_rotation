const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// FluidAudio v0.15.0. Pin a small source archive rather than cloning its model history.
const revision = 'b1c82cfbfd303698f330b6a347dbfadf093463e4';
const checksum = 'c5d2de76ed0880d72f88ef89cd3f1c2933635d3bed195b834ddec0b45bdbebc2';

function compileDiarize() {
  const root = path.resolve(__dirname, '../.build');
  fs.mkdirSync(root, { recursive: true });
  const archive = path.join(root, 'FluidAudio-' + revision + '.tar.gz');
  const source = path.join(root, 'FluidAudio');
  if (!fs.existsSync(archive) || createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== checksum) {
    execFileSync('/usr/bin/curl', ['-fsSL', '--retry', '2', '--max-time', '180', '-o', archive,
      'https://codeload.github.com/FluidInference/FluidAudio/tar.gz/' + revision], { stdio: 'inherit' });
    if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== checksum) throw new Error('FluidAudio checksum mismatch');
  }
  fs.mkdirSync(source, { recursive: true });
  execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', source, '--strip-components=1']);
  const scratch = path.join(root, 'swift-diarize');
  execFileSync('/usr/bin/swift', ['build', '--package-path', 'native/diarize', '--scratch-path', scratch,
    '-c', 'release', '--product', 'ArtemioDiarize'], { stdio: 'inherit' });
  const target = path.join(root, 'ArtemioDiarize');
  // SwiftPM includes absolute build paths in the release binary's debug map.
  execFileSync('/usr/bin/xcrun', ['strip', '-S', '-x', '-o', target, path.join(scratch, 'release/ArtemioDiarize')]);
  return target;
}

if (require.main === module) compileDiarize();
module.exports = { compileDiarize };
