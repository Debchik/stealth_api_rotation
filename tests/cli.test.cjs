const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFile } = require('node:child_process');
const { APP_VERSION } = require('../src/shared/branding.cjs');
const { startServer, request } = require('../src/cli/connection.cjs');
const { CliError, validateCommand } = require('../src/cli/commands.cjs');

async function profile(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'artemio cli '));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function cli(dir, argv, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [require.resolve('../src/cli/index.cjs'), ...argv], {
      env: { ...process.env, ARTEMIO_DATA_DIR: dir }, timeout: 10000,
    }, (error, stdout, stderr) => {
      if (error && !Number.isInteger(error.code)) reject(error);
      else resolve({ code: error?.code ?? 0, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

test('help, version, bad arguments and an unavailable app work without creating a profile', async t => {
  const dir = await profile(t);
  const help = await cli(dir, ['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /artemio-cli/);
  assert.match(help.stdout, /record start\|pause\|stop/);
  assert.equal((await cli(dir, ['-v'])).stdout.trim(), APP_VERSION);
  for (const args of [['--typo'], ['launch', 'arg'], ['record'], ['ask', ' '], ['ask', '-'], ['show', 'other']]) {
    const { code, stdout, stderr } = await cli(dir, args);
    assert.equal(code, 2);
    assert.equal(stdout, '');
    assert.match(stderr, /artemio-cli/);
  }
  const offline = await cli(dir, ['status', '--json']);
  assert.equal(offline.code, 1);
  assert.equal(offline.stdout, '');
  assert.match(JSON.parse(offline.stderr).error, /launch/);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('the client and desktop reject arbitrary actions, missing or surplus arguments and oversized questions', () => {
  for (const invalid of [null, [], ['__proto__'], ['constructor'], ['delete-history'], ['configure-api'],
    ['resolve-request-preview'], ['status', 'x'], ['record', 'toggle'], ['model', {}], ['chat', null],
    ['mode'], ['ask', 'x', 'y'], ['ask', 'a\0b'], ['ask', 'Я'.repeat(32769)], ['open', '../../history']]) {
    assert.throws(() => validateCommand(invalid), CliError);
  }
});

test('CLI round trip preserves multiline stdin and JSON, with clean errors and no terminal escapes', async t => {
  const dir = await profile(t);
  const file = join(dir, 'artemio-cli.json');
  const sent = [];
  const close = await startServer(dir, argv => {
    validateCommand(argv);
    sent.push(argv);
    if (argv[0] === 'chats') return [{ id: 'id-1', title: 'Meeting\nnotes', active: true }];
    if (argv[0] === 'chat') throw new CliError('Chat not found.');
    if (argv[0] !== 'ask') throw new Error('private data');
    return { text: argv[1] };
  });
  try {
    if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    const question = 'Решение\n' + '📝'.repeat(16000);
    const reply = await cli(dir, ['--json', 'ask', '-'], question + '\n');
    assert.equal(reply.code, 0);
    assert.equal(reply.stderr, '');
    assert.deepEqual(JSON.parse(reply.stdout), { text: question });
    assert.deepEqual(sent[0], ['ask', question]);
    assert.equal((await cli(dir, ['ask', '-'], 'x'.repeat(65537))).code, 2);
    assert.equal((await cli(dir, ['ask', '--', '--json'])).stdout, '--json\n');
    assert.equal((await cli(dir, ['ask', '-'], '\x1b[2Jtext')).stdout, 'text\n');
    assert.equal((await cli(dir, ['chats'])).stdout, '* id-1\tMeeting notes\n');
    const missing = await cli(dir, ['chat', 'bad', '--json']);
    assert.equal(missing.code, 1);
    assert.equal(missing.stdout, '');
    assert.deepEqual(JSON.parse(missing.stderr), { error: 'Chat not found.' });
    await assert.rejects(request(dir, ['status']), /The command failed/);
    await assert.rejects(request(dir, ['delete-history']), /Invalid command/);
    assert.equal(sent.length, 6);
  } finally { await close(); }
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
});

test('another profile or a stale credential cannot authorize a command', async t => {
  const first = await profile(t);
  const second = await profile(t);
  const calls = [];
  const close = await startServer(first, argv => { calls.push(argv); return 'first'; });
  const stop = await startServer(second, () => 'second');
  try {
    const load = async dir => JSON.parse(await fs.readFile(join(dir, 'artemio-cli.json'), 'utf8'));
    const a = await load(first);
    const b = await load(second);
    for (const wrong of [{ ...a, clientSecret: b.clientSecret }, { ...a, publicKey: b.publicKey }, { ...a, id: '../bad' }]) {
      await fs.writeFile(join(second, 'artemio-cli.json'), JSON.stringify(wrong));
      await assert.rejects(request(second, ['ask', 'private question']), /unavailable/);
    }
    assert.deepEqual(calls, []);
    assert.equal(await request(first, ['status']), 'first');
  } finally { await Promise.all([close(), stop()]); }
});
