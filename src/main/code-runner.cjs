const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { UiError } = require('../shared/errors.cjs');

const MAX_BYTES = 64 * 1024;
// A local image is required. Never pull, mount host files or honor a remote Docker context.
const containers = {
  python: ['python:3.13-slim', 'python -IBSu -'],
  javascript: ['node:22-bookworm', 'node -'],
  typescript: ['node:22-bookworm', 'node --disable-warning=ExperimentalWarning --experimental-transform-types --input-type=commonjs-typescript -'],
  ruby: ['ruby:3.4-slim', 'ruby --disable-gems -'],
  perl: ['perl:5-slim', 'perl -'],
  bash: ['bash:5', 'bash --noprofile --norc -s'],
  php: ['php:8-cli-alpine', 'php'],
  c: ['gcc:14', 'gcc -x c - -o main && ./main'],
  cpp: ['gcc:14', 'g++ -std=c++20 -x c++ - -o main && ./main'],
  java: ['eclipse-temurin:21-jdk', 'cat > Main.java && java -Xmx192m Main.java'],
  go: ['golang:1.27.4-trixie', 'cat > main.go && go run main.go'],
  rust: ['rust:1-slim', 'rustc - -o main && ./main'],
  swift: ['swift:6.2', 'swift -'],
  csharp: ['mcr.microsoft.com/dotnet/sdk:8.0', [
    'set -e',
    'echo "global using System; global using System.Linq; global using System.Collections.Generic; global using System.Threading.Tasks;" > Imports.cs',
    'cat > Program.cs',
    'for ref in /usr/share/dotnet/packs/Microsoft.NETCore.App.Ref/8.*/ref/net8.0/*.dll; do echo "-r:$ref"; done > refs',
    'dotnet /usr/share/dotnet/sdk/8.*/Roslyn/bincore/csc.dll -nologo -out:main.dll @refs Imports.cs Program.cs',
    'echo \'{"runtimeOptions":{"tfm":"net8.0","framework":{"name":"Microsoft.NETCore.App","version":"8.0.0"}}}\' > main.runtimeconfig.json',
    'dotnet main.dll',
  ].join('\n')],
  haskell: ['haskell:9-slim', 'cat > main.hs && runghc main.hs'],
  r: ['r-base:4.6.2', 'Rscript -'],
};

function containerRuntime(language, source, limitMiB) {
  const [image, program] = containers[language];
  const windows = process.platform === 'win32';
  const candidates = windows
    ? [path.win32.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'resources', 'bin', 'docker.exe')]
    : ['/usr/bin/docker', '/usr/local/bin/docker', '/opt/homebrew/bin/docker', '/Applications/Docker.app/Contents/Resources/bin/docker'];
  const command = candidates.find(existsSync);
  if (!command || (!windows && !existsSync('/var/run/docker.sock'))) throw new UiError('No local sandbox available. Install Docker and prepare {image}.', { image });
  const host = windows ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
  const name = 'artemio-' + randomUUID();
  const options = { windowsHide: true, env: windows ? { SystemRoot: process.env.SystemRoot, Path: process.env.Path } : { PATH: '/usr/bin:/bin' } };
  // Fail closed on engines without memory accounting. Verify the cgroup
  // from inside the container before the interpreter reads any user input.
  const check = [
    'read -r cap < /sys/fs/cgroup/memory.max || read -r cap < /sys/fs/cgroup/memory/memory.limit_in_bytes || exit 125',
    `[ "$cap" -le ${limitMiB * 1048576} ] 2>/dev/null || exit 125`,
    program,
  ].join('\n');
  const createArgs = ['--host', host, 'create', '--name', name, '--rm', '-i', '--pull=never', '--network=none',
    '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=64', `--memory=${limitMiB}m`, `--memory-swap=${limitMiB}m`,
    '--cpus=1', '--user=65534:65534', '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=192m', '-w', '/tmp', '-e', 'HOME=/tmp',
    '--entrypoint=/bin/sh', image, '-c', check];
  function control(args, timeout) {
    return new Promise(resolve => {
      const child = spawn(command, args, { ...options, stdio: 'ignore', timeout });
      child.once('error', () => resolve(false));
      child.once('close', code => resolve(code === 0));
    });
  }
  return {
    command, options, image, input: source, timeout: 15000,
    create: () => control(createArgs, 15000),
    args: ['--host', host, 'start', '-ai', name],
    cleanup: () => control(['--host', host, 'rm', '-f', name], 3000),
  };
}

async function runCode(language, source, signal, { memoryKiB = 512 * 1024 } = {}) {
  if (typeof language !== 'string' || !Object.hasOwn(containers, language) ||
      typeof source !== 'string' || !source.trim()) throw new UiError('Choose a supported code block.');
  if (Buffer.byteLength(source) > MAX_BYTES) throw new UiError('Code must be smaller than 64 KB.');
  if (signal.aborted) return { status: 'cancelled' };
  const limit = Number.isSafeInteger(memoryKiB) ? Math.min(512, Math.max(6, Math.floor(memoryKiB / 1024))) : 512;
  const runtime = containerRuntime(language, source, limit);
  const started = Date.now();
  // Wait for creation to finish before cancelling. Otherwise removal can race
  // with the daemon and leave a container in the Created state.
  const created = await runtime.create();
  if (!created || signal.aborted) {
    await runtime.cleanup();
    if (signal.aborted) return { status: 'cancelled' };
    throw new UiError('No local sandbox available. Install Docker and prepare {image}.', { image: runtime.image });
  }
  return new Promise((resolve, reject) => {
    const child = spawn(runtime.command, runtime.args, runtime.options);
    let status, bytes = 0;
    const stdout = [], stderr = [];
    function stop(reason) {
      if (status) return;
      status = reason;
      child.kill('SIGKILL');
    }
    const cancel = () => stop('cancelled');
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => stop('timed-out'), Math.max(0, runtime.timeout - (Date.now() - started)));
    for (const [stream, output] of [[child.stdout, stdout], [child.stderr, stderr]]) {
      stream.on('data', chunk => {
        if (status) return;
        output.push(chunk.subarray(0, MAX_BYTES - bytes));
        bytes += chunk.length;
        if (bytes > MAX_BYTES) stop('output-limit');
      });
    }
    child.stdin.on('error', () => {}); // The interpreter may reject its input before EOF.
    child.on('error', () => reject(new UiError('Could not start the local sandbox.')));
    child.on('close', async code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (status || code === null || code === 125) await runtime.cleanup();
      if (!status && code === 125) {
        reject(new UiError('No local sandbox available. Install Docker and prepare {image}.', { image: runtime.image }));
        return;
      }
      resolve({ status: status || (code === 0 ? 'success' : code === 137 ? 'memory-limit' : 'failed'), executionTimeMs: Date.now() - started,
        stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() });
    });
    child.stdin.end(runtime.input);
  });
}

module.exports = { runCode, runnableLanguages: Object.keys(containers) };
