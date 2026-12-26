const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { Marked } = require('marked');
const createPanelDOM = require('./helpers/panel-dom.cjs');
const { setTimeout: wait } = require('node:timers/promises');
const runner = require('../src/main/code-runner.cjs');
const scenario = require('./helpers/app-scenario.cjs');

// Integration runs are opt-in. The smoke suite exercises all images.
const integration = process.env.ARTEMIO_TEST_DOCKER === '1';

const run = (language, source, signal = new AbortController().signal) => runner.runCode(language, source, signal);

test('rejects invalid language and code, measures input in bytes, and never starts cancelled jobs', async () => {
  for (const [language, code] of [
    ['__proto__', '42'], ['constructor', '42'], ['python -c', '42'], ['python', []], ['javascript', ' \n '],
  ]) {
    await assert.rejects(run(language, code), /supported code block/);
  }
  await assert.rejects(run('python', 'я'.repeat(32769)), /64 KB/);
  assert.deepEqual(await run('javascript', 'console.log(42)', AbortSignal.abort()), { status: 'cancelled' });
});

test('isolated Python preserves Unicode and reports unsuccessful exit status', { skip: !integration }, async () => {
  const result = await run('python', 'print("Привет, мир 🌎")');
  assert.equal(result.status, 'success', result.stderr);
  assert.equal(result.stdout, 'Привет, мир 🌎\n');
  assert.equal(result.stderr, '');
  assert.ok(Number.isFinite(result.executionTimeMs) && result.executionTimeMs >= 0);
  const error = await run('python', 'raise ValueError("ошибка")');
  assert.equal(error.status, 'failed');
  assert.equal(error.stdout, '');
  assert.match(error.stderr, /ValueError: ошибка/);
});

test('isolated JavaScript separates stderr from exceptions and preserves Unicode', { skip: !integration }, async () => {
  const result = await run('javascript', 'console.log("Привет", 42, "🌎");\nconsole.error("предупреждение")');
  assert.equal(result.status, 'success', result.stderr);
  assert.equal(result.stdout, 'Привет 42 🌎\n');
  assert.equal(result.stderr, 'предупреждение\n');
  const error = await run('javascript', 'throw new Error("ошибка")');
  assert.equal(error.status, 'failed');
  assert.match(error.stderr, /ошибка/);
  const invalid = await run('javascript', 'const value = ;');
  assert.equal(invalid.status, 'failed');
  assert.match(invalid.stderr, /SyntaxError/);
});

test('isolated Python cannot open the project manifest or connect to a loopback socket', { skip: !integration }, async () => {
  const manifest = JSON.stringify(require.resolve('../package.json'));
  for (const source of [
    'open(' + manifest + ', "rb")',
    'import socket\nwith socket.socket() as sock:\n    sock.settimeout(1)\n    sock.connect(("127.0.0.1", 9))',
  ]) {
    const result = await run('python', source);
    assert.equal(result.status, 'failed');
    assert.match(result.stderr, /FileNotFoundError|ConnectionRefusedError|PermissionError/);
    assert.equal(result.stdout, '');
  }
});

test('cancellation stops a running Python job', { skip: !integration }, async () => {
  const controller = new AbortController();
  const result = run('python', 'import time\ntime.sleep(10)', controller.signal);
  await wait(50);
  controller.abort();
  assert.equal((await result).status, 'cancelled');
});

test('isolated output limits apply to stdout and stderr together', { skip: !integration }, async () => {
  const result = await run('python', 'import sys\nsys.stdout.write("x"*40000)\nsys.stderr.write("y"*40000)');
  assert.equal(result.status, 'output-limit');
  assert.equal(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr), 64 * 1024);
});

function execution(t, runCode = async () => ({ status: 'success', stdout: '42\n', stderr: '' })) {
  // Exercise the real IPC and message selection on all platforms without running a container.
  const sandbox = t.mock.method(runner, 'runCode', runCode);
  const app = scenario();
  const panel = { sender: app.run('fakeWin.webContents') };
  const dashboard = { sender: app.run('(dashboard = {...fakeWin, webContents: {send() {}}}).webContents') };
  const action = app.ipc.get('action');
  const target = {
    sessionId: app.chat().id, messageIndex: 0, fenceIndex: 0, version: 0,
    language: 'javascript', code: 'console.log(42)',
  };
  const message = { role: 'assistant', state: 'completed', text: '```javascript\n' + target.code + '\n```' };
  app.chat().messages.push(message);
  const invoke = async (name, payload) => {
    const result = await action(panel, name, payload);
    assert.ok(result.ok, result.error);
    return result.value;
  };
  const execute = values => invoke('run-code', { ...target, ...values });
  const select = version => invoke('select-code-version', { ...target, version });
  return { app, sandbox, dashboard, target, action, message, invoke, execute, select };
}

test('only the panel can run the exact code of a completed response in the active chat', async t => {
  const { sandbox, dashboard, action, target, message, execute } = execution(t);
  assert.equal((await action(dashboard, 'run-code', target)).ok, false);
  for (const fields of [
    { sessionId: 'stale' }, { messageIndex: 1 }, { messageIndex: '0' },
    { fenceIndex: -1 }, { fenceIndex: 0.5 }, { fenceIndex: 1 }, { version: 1 }, { version: '0' },
    { language: 'python' }, { code: 'console.log(42); console.log(43)' },
  ]) assert.equal(await execute(fields), false);
  message.state = 'working';
  assert.equal(await execute(), false);
  message.state = 'completed';
  message.role = 'user';
  assert.equal(await execute(), false);
  assert.equal(sandbox.mock.callCount(), 0);
  message.role = 'assistant';
  assert.equal((await execute()).stdout, '42\n');
  assert.equal(sandbox.mock.callCount(), 1);
  assert.deepEqual(Array.from(sandbox.mock.calls[0].arguments).slice(0, 2), ['javascript', 'console.log(42)']);
});

test('code selection verifies version, source and language against the chosen stored version', async t => {
  const { message, sandbox, execute, select } = execution(t);
  const replacement = { language: 'python', code: 'print(42)' };
  const payload = { version: 1, ...replacement };
  message.codeVersions = { 0: { selected: 0, versions: [replacement] } };
  assert.equal(await execute(payload), false);
  assert.equal(await select(1), true);
  assert.equal(await execute(), false);
  assert.equal(await execute({ version: 1 }), false);
  assert.equal(await execute({ ...payload, code: 'print(43)' }), false);
  assert.equal(sandbox.mock.callCount(), 0);
  assert.equal((await execute(payload)).status, 'success');
  assert.deepEqual(Array.from(sandbox.mock.calls[0].arguments).slice(0, 2), ['python', 'print(42)']);
  assert.equal(await select(0), true);
  assert.equal(await execute(payload), false);
  assert.equal((await execute()).status, 'success');
  assert.equal(sandbox.mock.callCount(), 2);
});

test('an active run blocks concurrent IPC requests and only the panel can stop it', async t => {
  const { action, dashboard, invoke, execute, sandbox } = execution(t, (_language, _source, signal) =>
    new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true })));
  const result = execute();
  const signal = sandbox.mock.calls[0].arguments[2];
  assert.equal(await execute(), false);
  assert.equal((await action(dashboard, 'cancel-run-code')).ok, false);
  assert.equal(signal.aborted, false);
  await invoke('cancel-run-code');
  assert.equal(signal.aborted, true);
  assert.equal((await result).status, 'cancelled');
  assert.equal(sandbox.mock.callCount(), 1);
});

test('switching sessions cancels execution and discards late results', async t => {
  const pending = Promise.withResolvers();
  const { app, sandbox, execute } = execution(t, () => pending.promise);
  const result = execute();
  const signal = sandbox.mock.calls[0].arguments[2];
  await app.action('new');
  assert.equal(signal.aborted, true);
  pending.resolve({ status: 'success', stdout: 'stale' });
  assert.equal(await result, false);
});

test('common short fence names resolve to canonical runtime identifiers', async t => {
  const { message, sandbox, execute } = execution(t);
  for (const [alias, language, code] of [['js', 'javascript', 'console.log(42)'], ['py', 'python', 'print(42)']]) {
    message.text = '```' + alias + '\n' + code + '\n```';
    assert.equal((await execute({ language, code })).status, 'success');
    assert.equal(sandbox.mock.calls.at(-1).arguments[0], language);
  }
});

test('generating the first code revision while the original runs invalidates its late output', async t => {
  const pending = Promise.withResolvers();
  const { message, execute } = execution(t, () => pending.promise);
  const old = execute();
  message.codeVersions = { 0: { selected: 1, versions: [{ language: 'python', code: 'print(42)' }] } };
  pending.resolve({ status: 'success', stdout: 'stale' });
  assert.equal(await old, false);
});

function codePanel(t, runCode) {
  const executionState = execution(t, runCode);
  const { app, message, invoke } = executionState;
  const { window, document } = createPanelDOM();
  const { codeLanguageId, codeLanguageName, highlightCode, renderCode } = require('../src/renderer/panel/code-highlighting.mjs');
  window.ArtemioCode = { languageId: codeLanguageId, languageName: codeLanguageName, highlight: highlightCode };
  const script = require.resolve('../src/renderer/panel/code-block-controls.js');
  runInNewContext(readFileSync(script, 'utf8'), { window, document }, { filename: script });
  const commands = [];
  const controls = window.createArtemioCodeBlockControls({
    $: id => document.getElementById(id),
    getState: app.snapshot, copyIcon: '', sanitize: html => html,
    t: (key, args) => key.replace('{time}', args?.time),
    act: async (name, payload) => {
      commands.push(structuredClone([name, payload]));
      return { ok: true, value: await invoke(name, payload) };
    },
  });
  const article = document.createElement('article');
  document.getElementById('messages').append(article);
  const markdown = document.createElement('div');
  article.append(markdown);
  markdown.innerHTML = new Marked({ renderer: { code: renderCode } }).parse(message.text);
  markdown.querySelector('code').dataset.artemioCodeIndex = '0';
  const refresh = () => controls.prepare(article, markdown, message.text, app.chat().id, 0, message, true);
  refresh();
  return {
    ...executionState, document, controls, refresh, commands,
    button: article.querySelector('.code-run'), output: article.querySelector('.code-result'),
  };
}

test('running a block renders literal output and only an explicit explanation sends the code and result', async t => {
  const stdout = '<script>example()</script> 42\n';
  const stderr = '<b>warning</b>';
  const { app, message, commands, button, output, refresh, target } = codePanel(t, async () =>
    ({ status: 'success', stdout, stderr, executionTimeMs: 17 }));
  message.state = 'working';
  refresh();
  assert.equal(button.hidden, true);
  await button.onclick();
  assert.equal(commands.length, 0);
  message.state = 'completed';
  refresh();
  assert.equal(button.hidden, false);
  await button.onclick();
  assert.deepEqual(commands, [['run-code', target]]);
  assert.equal(output.hidden, false);
  assert.match(output.textContent, /Execution completed · 17 ms/);
  assert.equal(output.querySelector('.code-stdout').textContent, stdout);
  assert.equal(output.querySelector('.code-stderr').textContent, stderr);
  assert.equal(output.querySelector('script, b'), null);
  const explain = output.querySelector('.code-explain');
  assert.equal(explain.textContent, 'Explain result');
  app.run('busy = true');
  await explain.onclick();
  assert.equal(app.calls.length, 0);
  app.run('busy = false');
  await explain.onclick();
  assert.equal(app.calls.length, 1);
  const [action, payload] = commands.at(-1);
  assert.equal(action, 'ask');
  assert.equal(payload.kind, 'assist');
  assert.deepEqual(JSON.parse(payload.text.split('\n\n').at(-1)), {
    language: 'javascript', code: 'console.log(42)', status: 'success', stdout, stderr,
  });
  assert.match(app.calls[0].text, /console\.log\(42\)/);
  app.complete();
});

test('rerunning a failing block replaces stale output and offers a fix only for failures', async t => {
  const results = [
    { status: 'failed', stderr: 'SyntaxError' },
    { status: 'cancelled' },
    { status: 'success', stdout: '42' },
  ];
  const { app, button, output } = codePanel(t, async () => results.shift());
  await button.onclick();
  assert.match(output.textContent, /SyntaxError/);
  assert.equal(output.querySelector('.code-explain').textContent, 'Fix code');
  await button.onclick();
  assert.match(output.textContent, /Execution cancelled/);
  assert.equal(output.querySelector('.code-explain'), null);
  assert.equal(output.querySelector('.code-stderr'), null);
  await button.onclick();
  assert.equal(output.querySelector('.code-stdout').textContent, '42');
  assert.doesNotMatch(output.textContent, /SyntaxError|cancelled/);
  assert.equal(app.calls.length, 0);
});

test('changing the visible code revision cancels the previous run and clears its result', async t => {
  const pending = Promise.withResolvers();
  const { button, sandbox, output, message, refresh, select, commands } = codePanel(t, () => pending.promise);
  message.codeVersions = { 0: { selected: 0, versions: [{ language: 'python', code: 'print(42)' }] } };
  refresh();
  const response = button.onclick();
  assert.equal(button.textContent, 'Cancel');
  assert.match(output.textContent, /Running code/);
  await select(1);
  refresh();
  assert.equal(commands.at(-1)[0], 'cancel-run-code');
  assert.equal(sandbox.mock.calls[0].arguments[2].aborted, true);
  pending.resolve({ status: 'success', stdout: 'obsolete' });
  await response;
  assert.equal(output.hidden, true);
  assert.equal(output.textContent, '');
  assert.equal(button.textContent, 'Run code');
  await button.onclick();
  assert.equal(commands.at(-1)[1].version, 1);
  assert.equal(commands.at(-1)[1].code, 'print(42)');
});

test('run and explain shortcuts ignore typing, repeats, IME composition and unrelated modifiers', async t => {
  const { app, document, controls, commands } = codePanel(t);
  const composer = document.getElementById('question');
  function shortcut(flags = {}) {
    let prevented = false;
    const handled = controls.runShortcut({
      target: document.body, code: 'KeyG', metaKey: true, preventDefault() { prevented = true; }, ...flags,
    });
    assert.equal(prevented, handled);
    return handled;
  }
  for (const flags of [
    { target: composer }, { repeat: true }, { isComposing: true }, { metaKey: false, ctrlKey: true },
    { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { code: 'KeyR' },
  ]) assert.equal(shortcut(flags), false);
  assert.equal(commands.length, 0);
  assert.equal(shortcut(), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(commands[0][0], 'run-code');
  assert.equal(shortcut({ target: composer, shiftKey: true }), false);
  assert.equal(app.calls.length, 0);
  assert.equal(shortcut({ shiftKey: true }), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(commands[1][0], 'ask');
  assert.equal(app.calls.length, 1);
  app.complete();
});

function simulatedDocker(platform, available = true) {
  const calls = [];
  const { EventEmitter } = require('node:events');
  const filename = require.resolve('../src/main/code-runner.cjs');
  const load = require('node:module').createRequire(filename);
  function spawn(command, args, options) {
    const child = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin.end = source => { child.input = source; };
    child.kill = () => child.emit('close', null);
    if (args[2] === 'rm' || args[2] === 'create') queueMicrotask(() => child.emit('close', 0));
    calls.push({ command, args, options, child });
    return child;
  }
  const module = { exports: {} };
  runInNewContext(readFileSync(filename, 'utf8'), {
    Buffer, module, setTimeout, clearTimeout, process: { platform, env: { DOCKER_HOST: 'unused', SECRET: 'not forwarded' } },
    require(name) {
      if (name === 'node:child_process') return { spawn };
      if (name === 'node:fs') return { existsSync: () => available };
      return load(name);
    },
  });
  return { calls, ...module.exports };
}

test('Docker jobs pass source only through stdin, with no network, downloads, credentials or host mounts', async () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const runner = simulatedDocker(platform);
    const source = 'int main() { return 0; }';
    const result = runner.runCode('cpp', source, new AbortController().signal);
    await new Promise(resolve => setImmediate(resolve));
    const [{ command, args, options, child: create }, { child, args: start }] = runner.calls;
    assert.equal(args[2], 'create');
    assert.equal(create.input, undefined);
    assert.deepEqual(Array.from(start).slice(2), ['start', '-ai', args[args.indexOf('--name') + 1]]);
    assert.ok(command.endsWith(platform === 'win32' ? 'docker.exe' : '/docker'));
    assert.equal(args[1], platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock');
    for (const expected of ['--pull=never', '--network=none', '--rm', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--memory=512m', '--user=65534:65534', 'gcc:14']) {
      assert.ok(args.includes(expected), expected);
    }
    assert.ok(!args.some(arg => arg.includes(source) || arg === '-v' || arg.startsWith('--mount')));
    assert.equal(options.env.SECRET, undefined);
    assert.equal(options.env.DOCKER_HOST, undefined);
    assert.equal(child.input, source);
    child.emit('close', 0);
    assert.equal((await result).status, 'success');
  }
});

test('cancelling Docker removes only the named job and missing runtimes never fall back to a host interpreter', async () => {
  const runner = simulatedDocker('linux');
  const controller = new AbortController();
  const result = runner.runCode('java', 'class Main {}', controller.signal);
  controller.abort();
  assert.equal((await result).status, 'cancelled');
  const [job, cleanup] = runner.calls;
  assert.deepEqual(Array.from(cleanup.args).slice(2), ['rm', '-f', job.args[job.args.indexOf('--name') + 1]]);
  const missing = simulatedDocker('linux', false);
  await assert.rejects(missing.runCode('python', 'print(42)', new AbortController().signal), /python:3.13/);
  assert.equal(missing.calls.length, 0);
});

test('code actions use only the displayed version and never run an unverified response', async t => {
  const { app, message, document, commands, refresh } = codePanel(t, () => assert.fail('unexpected execution'));
  message.codeVersions = { 0: { selected: 1, versions: [{ language: 'python', code: 'print(7)' }] } };
  refresh();
  for (const [selector, pattern] of [['.code-tests', /runnable tests/], ['.code-optimize', /Optimize/]]) {
    const button = document.querySelector(selector);
    app.run('busy = true');
    await button.onclick();
    app.run('busy = false');
    const before = commands.length;
    await button.onclick();
    assert.equal(commands.length, before + 1);
    const [action, payload] = commands.at(-1);
    assert.equal(action, 'code-task');
    assert.equal(payload.version, 1);
    assert.equal(payload.code, 'print(7)');
    assert.equal(payload.language, 'python');
    assert.match(app.calls.at(-1).text, pattern);
    app.complete({ text: 'Example.' });
    refresh();
  }
  assert.equal(commands.length, 2);
});

test('cgroup memory limits apply independently of timeout and output', { skip: !integration }, async () => {
  const result = await runner.runCode('python', 'import time\nbuf = bytearray(48 * 1024 * 1024)\ntime.sleep(10)',
    new AbortController().signal, { memoryKiB: 32 * 1024 });
  assert.equal(result.status, 'memory-limit', result.stderr);
  assert.ok(result.executionTimeMs < 5000);
});

test('only a requested, closed and matching code block can trigger an isolated test run', async t => {
  const { app, sandbox, action, dashboard, target, document } = codePanel(t);
  const tests = document.querySelector('.code-tests');
  assert.equal((await action(dashboard, 'code-task', { ...target, action: 'tests' })).ok, false);
  for (const text of ['```js\nno closing fence', '```py\nprint(7)\n```',
    '```js\nfirst()\n```\n\n```js\nsecond()\n```']) {
    await tests.onclick();
    app.complete({ text });
    assert.equal(sandbox.mock.callCount(), 0);
    assert.equal(app.snapshot().session.messages.at(-1).codeEvaluation.status, 'not-run');
  }
  const text = '```js\nconsole.assert(1 + 1 === 2)\n```';
  await app.send({ text: 'Show tests' });
  app.complete({ text });
  assert.equal(sandbox.mock.callCount(), 0);
  await tests.onclick();
  app.complete({ text });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sandbox.mock.callCount(), 1);
  assert.equal(sandbox.mock.calls[0].arguments[1], 'console.assert(1 + 1 === 2)');
  assert.equal(app.snapshot().session.messages.at(-1).codeEvaluation.status, 'success');
  assert.equal(app.chat().messages.at(-1).codeEvaluation, undefined);
});

test('optimization alternates original and candidate and compares medians only for matching output', async t => {
  const times = [120, 45, 50, 110, 125, 35];
  let mismatch = false;
  const { app, document, sandbox } = codePanel(t, async (_, source) => ({
    status: 'success', stdout: mismatch ? source : '42', stderr: '', executionTimeMs: times.shift(),
  }));
  const optimize = document.querySelector('.code-optimize');
  for (mismatch of [false, true]) {
    await optimize.onclick();
    app.complete({ text: 'Fewer operations.\n\n```javascript\nconsole.log(6 * 7)\n```' });
    await new Promise(resolve => setImmediate(resolve));
    const result = app.snapshot().session.messages.at(-1).codeEvaluation;
    if (mismatch) {
      assert.equal(result.status, 'different-output');
      assert.equal(result.before, undefined);
    } else {
      assert.equal(result.status, 'success');
      assert.equal(result.before, 120);
      assert.equal(result.after, 45);
      assert.equal(sandbox.mock.callCount(), 6);
    }
  }
});

test('changing either block during a generated run cancels it and releases the sandbox', async t => {
  const { app, document, sandbox, invoke, target, message, refresh } = codePanel(t, (_lang, _code, signal) =>
    new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true })));
  message.codeVersions = { 0: { selected: 0, versions: [{ language: 'python', code: 'print(42)' }] } };
  refresh();
  app.codex.generateText = async () => '```python\nprint(7)\n```';
  for (const candidate of [true, false]) {
    await document.querySelector('.code-tests').onclick();
    app.complete({ text: '```javascript\nconsole.log(42)\n```' });
    const signal = sandbox.mock.calls.at(-1).arguments[2];
    assert.equal(signal.aborted, false);
    if (candidate) {
      const messageIndex = app.chat().messages.length - 1;
      assert.equal(await invoke('regenerate-code', { ...target, messageIndex, language: 'python' }), true);
    } else assert.equal(await invoke('select-code-version', { ...target, version: 1 }), true);
    assert.equal(signal.aborted, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.notEqual(app.snapshot().session.messages.at(-1).codeEvaluation?.status, 'running');
  }
  assert.equal(sandbox.mock.callCount(), 2);
});
