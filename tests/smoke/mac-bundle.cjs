// Run against the finished .app, with no working directory or Python path from the build.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { APP_NAME, APP_ID } = require('../../src/shared/branding.cjs');
const { verifyBundle } = require('../../scripts/signing/macos-tools.cjs');

const bundle = path.resolve(process.argv[2] || path.join('.build', 'package', APP_NAME + '-darwin-arm64', APP_NAME + '.app'));
const resources = path.join(bundle, 'Contents', 'Resources');
const app = path.join(resources, 'app');
const runtime = path.join(resources, 'python');
const python = path.join(runtime, 'bin', 'python3.12');
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'artemio-bundle-'));
try {
  assert.ok(!fs.existsSync(path.join(app, 'runtime.json')), 'Build machine reference in packaged app');
  fs.accessSync(path.join(resources, 'ArtemioDiarize'), fs.constants.X_OK);
  fs.accessSync(path.join(app, 'node_modules/diarization-js/dist/index.js'));
  const help = execFileSync(path.join(resources, APP_ID + '-cli'), ['--help'], {
    cwd, timeout: 30000, encoding: 'utf8', env: { HOME: cwd, PATH: '/usr/bin:/bin' },
  });
  assert.match(help, /artemio-cli/);
  const executable = path.join(bundle, 'Contents', 'MacOS', APP_ID);
  execFileSync(executable, ['-e', [
    'const load = require("node:module").createRequire(process.argv[1])',
    'const assert = require("node:assert/strict")',
    'assert.equal(typeof load("sherpa-onnx-node").OfflineRecognizer, "function")',
    'assert.equal(typeof load("onnxruntime-node").InferenceSession, "function")',
    'assert.equal(typeof load("../ArtemioWindowFocus.node").rememberApplication, "function")',
  ].join('\n'), path.join(app, 'package.json')], {
    cwd, timeout: 30000, env: { HOME: cwd, PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' },
  });
  const run = args => execFileSync(python, ['-EsB', ...args], {
    cwd, timeout: 120000, encoding: 'utf8', env: { HOME: cwd, PATH: '/usr/bin:/bin', HF_HUB_OFFLINE: '1', NUMBA_CACHE_DIR: cwd },
  });
  // MLX initializes a Metal device on import. Hosted VMs may have no GPU.
  const noMetal = process.env.RUNNER_ENVIRONMENT === 'github-hosted' && execFileSync('/usr/bin/xcrun', [
    'swift', '-e', 'import Metal; print(MTLCreateSystemDefaultDevice() == nil)',
  ], { encoding: 'utf8' }).trim() === 'true';
  const speechCheck = noMetal ? [
    'from importlib.util import find_spec',
    'for module in ("parakeet_mlx", "mlx_whisper", "mlx.core"):',
    '    assert find_spec(module).origin and pathlib.Path(find_spec(module).origin).is_file(), module',
    'for name in ("libmlx.dylib", "mlx.metallib"):',
    '    assert (packages / "mlx/lib" / name).stat().st_size > 0, name',
  ] : [
    // Exercise both feature extractors, including librosa's lazy imports, without model downloads.
    'import mlx.core as mx',
    'from mlx_whisper.audio import log_mel_spectrogram',
    'from parakeet_mlx.audio import PreprocessArgs, get_logmel',
    'audio = mx.zeros((16000,))',
    'config = PreprocessArgs(16000, "per_feature", 0.025, 0.01, "hann", 128, 512, 0.00001)',
    'for mel in (get_logmel(audio, config), log_mel_spectrogram(audio, n_mels=128)):',
    '    assert mel.shape[-1] == 128 and mx.all(mx.isfinite(mel)).item(), mel.shape',
  ];
  if (noMetal) console.warn('::warning::No Metal GPU on this runner. Check speech recognition on an Apple Silicon Mac before publishing.');
  const result = run(['-c', [
    'import sys, pathlib, sysconfig',
    'root = pathlib.Path(sys.prefix).resolve()',
    'assert root.samefile(sys.argv[1]), sys.prefix',
    'for key, folder in (("prefix", root), ("BINDIR", root / "bin"), ("LIBDIR", root / "lib")):',
    '    assert folder.samefile(sysconfig.get_config_var(key)), key',
    'packages = pathlib.Path(sysconfig.get_path("purelib"))',
    'assert not (packages / "torch").exists()',
    'assert not (packages / "mlx_whisper/torch_whisper.py").exists()',
    'assert (packages / "mlx_whisper/assets/mel_filters.npz").is_file()',
    'assert not any(packages.glob("*.dist-info/direct_url.json"))',
    'for record in packages.glob("*.dist-info/RECORD"):',
    '    assert ".dist-info/direct_url.json," not in record.read_text(encoding="utf-8"), record',
    'import pypdf',
    ...speechCheck,
    'assert all(not p or pathlib.Path(p).resolve().is_relative_to(root) for p in sys.path), sys.path',
  ].join('\n'), runtime]);
  assert.equal(result.trim(), '');
  const sample = path.join(cwd, 'sample.txt');
  fs.writeFileSync(sample, 'Пример текста');
  const document = JSON.parse(run([path.join(app, 'src/knowledge/extract_document.py'), sample]));
  assert.equal(document.text, 'Пример текста');
  verifyBundle(bundle, execFileSync);
  console.log('PASS: Electron, ONNX, standalone Python, document worker and app signature');
  console.log(noMetal ? 'PASS: Speech package files' : 'PASS: Parakeet and Whisper audio preprocessing');
} finally {
  fs.rmSync(cwd, { force: true, recursive: true });
}
