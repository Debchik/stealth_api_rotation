const { ClaudeClient } = require('../src/providers/claude/client.cjs');
const { CodexClient } = require('../src/providers/codex/client.cjs');
const { loadCodexAccount } = require('../src/providers/codex/account.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const harness = require('./helpers/workflow-harness.cjs');

test('Codex requests limits on demand and only exposes distinct usage windows and their reset times', async () => {
  const client = new CodexClient(__dirname);
  const rateLimits = {
    primary: { windowDurationMins: 300, usedPercent: 18, resetsAt: 1797791100 },
    secondary: { windowDurationMins: 10080, usedPercent: 100, resetsAt: null },
    credits: { balance: 'private' },
  };
  const response = { rateLimits, accountId: 'private' };
  client.rpc = { async request(method, params, timeout) {
    assert.equal(method, 'account/rateLimits/read');
    assert.deepEqual(params, {});
    assert.ok(timeout > 0 && timeout < 30000);
    return response;
  } };
  const expected = [
    { minutes: 300, usedPercent: 18, resetsAt: 1797791100000, name: '' },
    { minutes: 10080, usedPercent: 100, resetsAt: null, name: '' },
  ];
  assert.deepEqual(await client.readUsageLimits(), expected);
  response.rateLimitsByLimitId = {
    codex: rateLimits,
    extra: { limitName: 'Extra', primary: { usedPercent: 0 }, secondary: { usedPercent: null } },
  };
  assert.deepEqual(await client.readUsageLimits(), [...expected, { minutes: null, usedPercent: 0, resetsAt: null, name: 'Extra' }]);
});

test('limit requests are shared only within one connection and failures stay out of chat errors', async () => {
  const h = harness();
  const pending = Promise.withResolvers();
  let calls = 0;
  h.codex.readUsageLimits = () => { calls++; return pending.promise; };
  const read = () => h.run("action('usage-limits')");
  h.run("account = {type:'apiKey'}");
  assert.equal((await read()).length, 0);
  assert.equal(calls, 0);
  h.run("account = {type:'chatgpt'}");
  const first = read(), second = read();
  assert.equal(calls, 1);
  h.run("account = {type:'chatgpt'}");
  h.codex.readUsageLimits = async () => [{ usedPercent: 42 }];
  assert.deepEqual(await read(), [{ usedPercent: 42 }]);
  pending.resolve([{ usedPercent: 11 }]);
  assert.equal((await first).length, 0);
  assert.equal((await second).length, 0);
  h.codex.readUsageLimits = async () => { throw new Error('private CLI output'); };
  assert.equal(await read(), null);
  assert.equal(h.snapshot().problem, '');
  assert.equal(h.snapshot().connected, true);
});

test('a busy Codex turn wins over a disconnected RPC and invalid requests release the slot', async () => {
  const client = new CodexClient(__dirname);
  client.busy = true;
  await assert.rejects(client.ask({}), /Wait for the current answer/);
  assert.equal(client.busy, true);
  client.busy = false;
  for (const rpc of [null, { closed: true }]) {
    client.rpc = rpc;
    await assert.rejects(client.ask({}), /Connect to Codex first/);
    assert.equal(client.busy, false);
  }
  client.rpc = { closed: false };
  client.thread = 'previous';
  await assert.rejects(client.ask({ text: '   ' }), /Add a message/);
  assert.equal(client.thread, 'previous');
  assert.equal(client.busy, false);
  await assert.rejects(client.ask({ text: 'x', existingCodexChat: true, threadId: 'invalid' }), /Enter a Codex chat ID/);
  assert.equal(client.thread, null);
  assert.equal(client.busy, false);
});

test('each Codex connection has independent settings and leaves the source configuration unchanged', async () => {
  const servers = { first: { enabled: true }, second: { enabled: false } };
  const rpc = {
    async request(method) {
      if (method === 'account/read') return { account: { type: 'fixture' } };
      if (method === 'config/read') return { config: { mcp_servers: servers } };
      if (method === 'model/list') return { data: [{ model: 'one', isDefault: true }] };
      assert.fail('Unexpected RPC method');
    },
  };
  const first = await loadCodexAccount(rpc, __dirname);
  first.threadConfig.mcp_servers.first.enabled = true;
  first.threadConfig.features.memories = true;
  const { threadConfig, defaultModel } = await loadCodexAccount(rpc, __dirname);
  assert.equal(defaultModel, 'one');
  assert.deepEqual(threadConfig.mcp_servers, { first: { enabled: false }, second: { enabled: false } });
  assert.deepEqual(servers, { first: { enabled: true }, second: { enabled: false } });
  for (const field of ['features', 'memories', 'skills']) {
    assert.ok(Object.values(threadConfig[field]).every(flag => flag === false));
  }
  assert.equal(threadConfig.project_doc_max_bytes, 0);
});

test('a missing Claude executable and invalid auth responses produce distinct errors', async () => {
  const missing = new ClaudeClient(__dirname, { command: path.join(__dirname, 'missing-claude-fixture'), env: {} });
  await assert.rejects(missing.connect(), /Claude Code is not installed/);
  assert.equal(missing.connected, false);
  for (const [status, body, expected] of [
    [0, 'not json', SyntaxError],
    [1, 'not json', /Could not check the Claude Code sign-in/],
    [1, '{"loggedIn":false}', { code: 'PROVIDER_SIGN_IN_REQUIRED' }],
  ]) {
    const source = `process.stdout.write(${JSON.stringify(body)}); process.exitCode = ${status};`;
    const client = new ClaudeClient(__dirname, { command: process.execPath, prefix: ['-e', source], env: {} });
    await assert.rejects(client.connect(), expected);
    assert.equal(client.connected, false);
  }
});
