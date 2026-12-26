// Run explicitly against the local engine with preloaded images (see docs/meeting-tools.md).
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { runCode, runnableLanguages } = require('../../src/main/code-runner.cjs');

const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
function jobs() {
  return execFileSync('docker', ['--host', host, 'ps', '-a', '--filter', 'name=artemio-', '--format', '{{.Names}}'],
    { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
}
const run = (language, code, signal = new AbortController().signal) => runCode(language, code, signal);
const python = (code, signal) => run('python', code, signal);

async function main() {
  const prior = new Set(jobs());
  const samples = {
    python: 'print(6 * 7)',
    javascript: 'console.log(6 * 7)',
    typescript: 'const value: number = 42; console.log(value)',
    ruby: 'puts 6 * 7',
    perl: 'print 6 * 7;',
    bash: 'echo $((6 * 7))',
    php: '<?php echo 6 * 7;',
    c: '#include <stdio.h>\nint main(void) { printf("%d", 6 * 7); }',
    cpp: '#include <iostream>\nint main() { std::cout << 6 * 7; }',
    java: 'class Main { public static void main(String[] args) { System.out.println(42); } }',
    go: 'package main\nimport "fmt"\nfunc main(){fmt.Println(6 * 7)}',
    rust: 'fn main(){println!("{}", 6 * 7);}',
    swift: 'print(6 * 7)',
    csharp: 'System.Console.WriteLine(6 * 7);',
    haskell: 'main = print (6 * 7)',
    r: 'cat(6 * 7)',
  };
  assert.deepEqual(Object.keys(samples).sort(), [...runnableLanguages].sort());
  const languages = process.argv.slice(2);
  for (const language of languages.length ? languages : runnableLanguages) {
    const result = await run(language, samples[language]);
    assert.equal(result.status, 'success', language + ' ' + result.stderr);
    assert.equal(result.stdout.trim(), '42', language);
    console.log(language, result.executionTimeMs);
  }
  if (languages.length) return;
  for (const delay of [0, 0, 0, 0.2]) {
    const source = 'import time\nbuf = bytearray(12 * 1024 * 1024)' + (delay ? '\ntime.sleep(' + delay + ')' : '');
    const oom = await runCode('python', source, new AbortController().signal, { memoryKiB: 8192 });
    assert.equal(oom.status, 'memory-limit', JSON.stringify(oom));
  }
  console.log('immediate and delayed over-limit allocations stopped');
  const limits = await python([
    'import os, socket',
    'assert os.getuid() == 65534',
    'assert os.getcwd() == "/tmp"',
    'assert os.statvfs("/").f_flag & os.ST_RDONLY',
    'assert not open("/proc/net/route").read().splitlines()[1:]',
    'assert all(name == "lo" or open("/sys/class/net/" + name + "/operstate").read().strip() == "down" for _, name in socket.if_nameindex())',
    'assert open("/sys/fs/cgroup/memory.max").read().strip() == "536870912"',
    'assert open("/sys/fs/cgroup/pids.max").read().strip() == "64"',
    'quota, period = map(int, open("/sys/fs/cgroup/cpu.max").read().split())',
    'assert quota == period',
    'assert not os.path.exists(' + JSON.stringify(__filename) + ')',
    'print("Привет")',
  ].join('\n'));
  assert.equal(limits.status, 'success', limits.stderr);
  assert.equal(limits.stdout.trim(), 'Привет');
  console.log('isolation and limits passed');
  const error = await python('raise ValueError("fixture")');
  assert.equal(error.status, 'failed');
  assert.match(error.stderr, /ValueError: fixture/);
  const output = await python('print("x" * 80000)');
  assert.equal(output.status, 'output-limit');
  assert.equal(output.stdout.length, 65536);
  const sleep = 'import time\ntime.sleep(30)';
  for (const delay of [50, 800]) {
    const controller = new AbortController();
    const running = python(sleep, controller.signal);
    await wait(delay);
    controller.abort();
    assert.equal((await running).status, 'cancelled');
    assert.deepEqual(jobs().filter(name => !prior.has(name)), []);
  }
  console.log('errors, output cap and cancellation passed');
  assert.equal((await python(sleep)).status, 'timed-out');
  for (let attempt = 0; attempt < 30 && jobs().some(name => !prior.has(name)); attempt++) await wait(100);
  assert.deepEqual(jobs().filter(name => !prior.has(name)), []);
  console.log('timeout and container removal passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
