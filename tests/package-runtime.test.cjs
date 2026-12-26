const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { runtimeOptions, writeCliLauncher } = require('../scripts/package-runtime.cjs');
const { estimateTokens } = require('../src/conversation/context-budget.cjs');

const root = path.join(__dirname, '..');
const targets = ['darwin/arm64', 'linux/x64', 'linux/arm64', 'win32/x64', 'win32/arm64'];
function included(target) {
  const { ignore } = runtimeOptions(...target.split('/'));
  return file => !ignore.some(pattern => pattern.test('/' + file));
}

test('only the target sqlite-vec extension is shipped alongside its loader', () => {
  const { packages } = require('../package-lock.json');
  const binaries = Object.keys(packages['node_modules/sqlite-vec'].optionalDependencies);
  for (const target of targets) {
    const keep = included(target);
    assert.ok(keep('node_modules/sqlite-vec/index.cjs'));
    const selected = binaries.filter(name => keep('node_modules/' + name));
    assert.equal(selected.length, target === 'win32/arm64' ? 0 : 1);
    for (const name of selected) {
      const { os, cpu } = packages['node_modules/' + name];
      assert.equal(os[0] + '/' + cpu[0], target);
    }
  }
});

test('each package keeps only its target ONNX binaries, including all acceleration libraries', async () => {
  const bin = 'node_modules/onnxruntime-node/bin/napi-v6';
  for (const target of targets) {
    const keep = included(target);
    for (const native of targets) {
      const directory = bin + '/' + native;
      const names = await fs.readdir(path.join(root, directory));
      assert.ok(names.includes('onnxruntime_binding.node'));
      for (const name of names) {
        assert.equal(keep(directory + '/' + name), native === target, target + ' ' + directory + '/' + name);
      }
    }
    assert.equal(keep('assets/artemio.ico'), target.startsWith('win32/'));
    assert.equal(keep('assets/artemioTrayTemplate@2x.png'), target.startsWith('darwin/'));
    for (const name of ['assets/artemio.png', 'assets/artemio.svg', 'src/main/index.cjs', 'src/cli/index.cjs',
      'src/speech/echo-search.wasm', 'src/speech/workers/speaker-runtime.cjs',
      'node_modules/katex/dist/katex.min.css', 'node_modules/katex/dist/katex.min.js',
      'node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2', 'node_modules/dompurify/dist/purify.min.js',
      'node_modules/material-icon-theme/icons/folder.svg', 'node_modules/gpt-tokenizer/data/Unicode-LICENSE.txt',
      'node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md']) assert.ok(keep(name), name);
    for (const name of ['.venv', '.build', '.git', 'tests', 'scripts', 'assets/artemio.icns',
      'node_modules/gpt-tokenizer/data/o200k_base.tiktoken', 'node_modules/gpt-tokenizer/esm/main.js',
      'node_modules/gpt-tokenizer/cjs/bpeRanks/cl100k_base.js', 'node_modules/katex/dist/katex.js',
      'node_modules/prism-code-editor/dist/index.d.ts', 'node_modules/marked/lib/marked.esm.js.map']) {
      assert.ok(!keep(name), name);
    }
  }
});

test('CLI launchers use bundled Electron from a symlink and preserve input and exit status', {
  skip: process.platform === 'win32',
}, async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'artemio-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const platform of ['darwin', 'linux']) {
    const mac = platform === 'darwin';
    const folder = path.join(dir, 'Сборки & tools', mac ? 'Artёmio.app/Contents' : 'artemio-linux');
    const buildPath = path.join(folder, mac ? 'Resources' : 'resources', 'app');
    const executable = path.join(folder, mac ? 'MacOS/artemio' : 'artemio');
    await fs.mkdir(path.join(buildPath, 'src/cli'), { recursive: true });
    await fs.mkdir(path.dirname(executable), { recursive: true });
    await fs.symlink(process.execPath, executable);
    await fs.writeFile(path.join(buildPath, 'src/cli/index.cjs'), [
      'console.log(JSON.stringify([process.env.ELECTRON_RUN_AS_NODE, ...process.argv.slice(2)]));',
      'process.exitCode = 17;',
    ].join('\n'));
    assert.ok(runtimeOptions(platform, 'arm64').afterCopy.includes(writeCliLauncher));
    await writeCliLauncher({ buildPath, platform });
    const link = path.join(dir, platform);
    await fs.symlink(path.join(folder, mac ? 'Resources/artemio-cli' : 'artemio-cli'), link);
    const args = ['ask', 'Привет "$HOME" & *', '', '--json'];
    const result = spawnSync(link, args, { cwd: dir, encoding: 'utf8', env: { PATH: dir } });
    assert.ifError(result.error);
    assert.equal(result.status, 17, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), ['1', ...args]);
  }
});

test('isolated package preserves token counts, code highlighting and Claude SDK entry points', async t => {
  const app = await fs.mkdtemp(path.join(tmpdir(), 'artemio-runtime-'));
  t.after(() => fs.rm(app, { recursive: true, force: true }));
  const keep = included('linux/x64');
  const panel = 'src/renderer/panel/code-highlighting.mjs';
  const budget = 'src/conversation/context-budget.cjs';
  const sdk = 'node_modules/@anthropic-ai/claude-agent-sdk';
  for (const entry of [panel, budget, sdk, 'node_modules/gpt-tokenizer', 'node_modules/prism-code-editor',
    'node_modules/@highlightjs/cdn-assets']) {
    await fs.cp(path.join(root, entry), path.join(app, entry), {
      recursive: true, filter: file => keep(path.relative(root, file).split(path.sep).join('/')),
    });
  }
  const packaged = require(path.join(app, budget));
  for (const text of ['Привет, 世界 👋', 'a <|endoftext|> b', 'const value = 42;\n'.repeat(100)]) {
    assert.equal(packaged.estimateTokens(text), estimateTokens(text));
  }
  const original = await import('../' + panel);
  const copy = await import(pathToFileURL(path.join(app, panel)));
  assert.deepEqual(copy.codeLanguageChoices, original.codeLanguageChoices);
  for (const [lang, text] of [['1c', 'Если Истина Тогда'], ['python', 'def hello(): pass']]) {
    assert.equal(copy.highlightCode(text, lang), original.highlightCode(text, lang));
  }
  const claude = await import(pathToFileURL(path.join(app, sdk, 'sdk.mjs')));
  for (const name of ['query', 'listSessions', 'getSessionInfo']) assert.equal(typeof claude[name], 'function');
});
