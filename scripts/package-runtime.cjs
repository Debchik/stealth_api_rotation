const { execFileSync } = require('node:child_process');
const { access, cp, readFile, readdir, unlink, writeFile } = require('node:fs/promises');
const { basename, join } = require('node:path');
const { bundledClaude, copyNotices } = require('./package-notices.cjs');
const { name: APP_ID, bin } = require('../package.json');

// Windows and Linux can target a different OS or CPU from the build host.
// Install from the unmodified lockfile in a private staging directory.
async function stageRuntime(dir, platform, arch) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Run this build with npm run build:' + (platform === 'win32' ? 'windows' : 'linux') + '.');
  for (const entry of ['package.json', 'package-lock.json', 'src', 'assets']) {
    await cp(join(__dirname, '..', entry), join(dir, entry), {
      recursive: true, filter: file => basename(file) !== '.DS_Store',
    });
  }
  const args = [npm, 'ci', '--omit=dev', `--os=${platform}`, `--cpu=${arch}`];
  if (platform === 'linux') args.push('--libc=glibc');
  execFileSync(process.execPath, args, {
    cwd: dir, stdio: 'inherit', env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: 'skip' },
  });
  // Packager walks every dependency declared in the root manifest, including
  // dev tools that npm just omitted. Match the staging manifest to that install.
  const file = join(dir, 'package.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  delete manifest.devDependencies;
  await writeFile(file, JSON.stringify(manifest));
  return { dir, ...runtimeOptions(platform, arch) };
}

// The sqlite-vec loader resolves a platform package dynamically. Its package
// name uses "windows" while npm's target OS is "win32".
function vectorPackage(platform, arch) {
  return `sqlite-vec-${platform === 'win32' ? 'windows' : platform}-${arch}`;
}

// Packager matches paths relative to the app with a leading slash on every OS.
// Keep its default ignores and production dependency pruning on all targets.
function runtimeOptions(platform, arch) {
  const ort = '^/node_modules/onnxruntime-node/bin/[^/]+/';
  const ignore = [
    /^\/(?!(?:src|assets|node_modules|package\.json)(?:\/|$))/,
    /\/(?:\.DS_Store|__pycache__|[^/]+\.pyc)$/,
    bundledClaude,
    new RegExp(`^/node_modules/(?!${vectorPackage(platform, arch)}(?:/|$))sqlite-vec-`),
    new RegExp(ort + `(?!${platform}(?:/|$))`),
    new RegExp(ort + `${platform}/(?!${arch}(?:/|$))`),
    /^\/node_modules\/.*\.(?:map|d\.[cm]?ts)$/,

    // context-budget.cjs uses the CommonJS o200k_base entry. Its ranks are
    // embedded in JS. Preserve encodingParams, package metadata and licences.
    /^\/node_modules\/gpt-tokenizer\/(?:src|esm|cjs\/(?:fixtures|model))(?:\/|$)/,
    /^\/node_modules\/gpt-tokenizer\/data\/(?:.*\.tiktoken|TestPlans\.txt)$/,
    /^\/node_modules\/gpt-tokenizer\/cjs\/bpeRanks\/(?!o200k_base\.js$).*\.js$/,

    // The renderer loads these distributions directly. Keep all font files,
    // icons, Prism grammars and shared chunks, and Highlight.js ES modules.
    /^\/node_modules\/prism-code-editor\/dist\/(?:languages|extensions|client|setups|ssr|themes)(?:\/|$)/,
    /^\/node_modules\/@highlightjs\/cdn-assets\/(?:languages|styles|highlight(?:\.min)?\.js)(?:\/|$)/,
    /^\/node_modules\/material-icon-theme\/dist(?:\/|$)/,
    /^\/node_modules\/dompurify\/dist\/purify\.(?!min\.js$).+$/,
    /^\/node_modules\/katex\/(?:src|contrib|dist\/contrib)(?:\/|$)/,
    /^\/node_modules\/katex\/dist\/katex(?!\.min\.(?:css|js)$).*$/,

    // The platform icon is embedded separately by Packager. Windows uses the
    // .ico a second time for the tray, macOS uses the two template PNGs.
    /^\/assets\/artemio\.icns$/,
  ];
  if (platform !== 'win32') ignore.push(/^\/assets\/artemio\.ico$/);
  if (platform !== 'darwin') ignore.push(/^\/assets\/artemioTrayTemplate(?:@2x)?\.png$/);
  return { platform, arch, prune: true, ignore, afterCopy: [copyNotices, prepareNativeModules, writeCliLauncher] };
}

// Use the bundled Electron runtime, including on machines without Node or npm.
// Write relative paths before the app is renamed, signed or moved into a package.
async function writeCliLauncher({ buildPath, platform }) {
  const command = APP_ID + '-cli';
  const entry = bin[command];
  await access(join(buildPath, entry));
  if (platform === 'win32') {
    const script = [
      '@setlocal DisableDelayedExpansion',
      '@set "ELECTRON_RUN_AS_NODE=1"',
      `@"%~dp0${APP_ID}.exe" "%~dp0resources\\app\\${entry.replaceAll('/', '\\')}" %*`,
      '@exit /b %errorlevel%',
      '',
    ].join('\r\n');
    await writeFile(join(buildPath, '../..', command + '.cmd'), script);
    return;
  }
  const mac = platform === 'darwin';
  const launcher = join(buildPath, mac ? '..' : '../..', command);
  const executable = mac ? '../MacOS/' + APP_ID : APP_ID;
  const resources = mac ? 'app' : 'resources/app';
  const script = [
    '#!/bin/sh',
    'file=$(PATH=/usr/bin:/bin realpath "$0") || exit 1',
    'base=${file%/*}',
    'export ELECTRON_RUN_AS_NODE=1',
    `exec "$base/${executable}" "$base/${resources}/${entry}" "$@"`,
    '',
  ].join('\n');
  await writeFile(launcher, script, { mode: 0o755 });
}

async function prepareNativeModules({ buildPath, platform, arch }) {
  const modules = join(buildPath, 'node_modules');
  await access(join(modules, 'sqlite-vec', 'index.cjs'));
  // npm considers native packages optional, so fail the build if it silently
  // skipped a supported binary. Windows ARM64 uses the JavaScript fallback.
  if (platform !== 'win32' || arch !== 'arm64') {
    const extension = { darwin: 'dylib', linux: 'so', win32: 'dll' }[platform];
    await access(join(modules, vectorPackage(platform, arch), 'vec0.' + extension));
  }
  const sherpa = platform === 'win32' ? 'win' : platform;
  await access(join(modules, `sherpa-onnx-${sherpa}-${arch}`, 'sherpa-onnx.node'));
  const ort = join(modules, 'onnxruntime-node/bin/napi-v6', platform, arch);
  await access(join(ort, 'onnxruntime_binding.node'));
  const library = { darwin: 'libonnxruntime.1.dylib', linux: 'libonnxruntime.so.1', win32: 'onnxruntime.dll' };
  const runtime = join(ort, library[platform]);
  await access(runtime);
  if (platform !== 'darwin') return;

  // The binding links to @rpath/libonnxruntime.1.dylib. npm also ships the
  // same library under its full version. Only remove byte-identical copies.
  for (const name of await readdir(ort)) {
    if (!/^libonnxruntime\.1\.\d+\.\d+\.dylib$/.test(name)) continue;
    const file = join(ort, name);
    if ((await readFile(runtime)).equals(await readFile(file))) await unlink(file);
  }
}

module.exports = { runtimeOptions, stageRuntime, writeCliLauncher };
