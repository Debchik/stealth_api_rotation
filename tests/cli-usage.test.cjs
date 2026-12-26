const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { test } = require('node:test');
const { CodexClient } = require('../src/providers/codex/client.cjs');
const { ClaudeClient } = require('../src/providers/claude/client.cjs');
const { ClaudeTurnStream } = require('../src/providers/claude/turn-stream.cjs');

function codex() {
  const client = new CodexClient(__dirname);
  const rpc = new EventEmitter();
  let turnId = 0;
  rpc.request = async method => method === 'thread/start'
    ? { thread: { id: 'thread' }, model: 'original' }
    : { turn: { id: String(++turnId) } };
  client.rpc = rpc;
  client.watch(rpc);
  const publish = (method, params) => rpc.emit('notification', {
    method, params: { threadId: 'thread', turnId: String(turnId), ...params },
  });
  const finish = async () => {
    const done = once(client, 'completed');
    publish('turn/completed', { turn: { id: String(turnId), status: 'completed' } });
    return (await done)[0];
  };
  const update = (tokenUsage, options) => publish('thread/tokenUsage/updated', { tokenUsage, ...options });
  return { client, publish, update, finish };
}

test('Codex reports only this turn’s calls, including a tool follow-up once and excluding earlier thread totals', async () => {
  const { client, publish, update, finish } = codex();
  await client.ask({ text: 'first' });
  publish('model/rerouted', { toModel: 'actual' });
  const first = {
    total: { totalTokens: 32876 }, modelContextWindow: 250000,
    last: { inputTokens: 100, cachedInputTokens: 30, outputTokens: 12, reasoningOutputTokens: 8, totalTokens: 112 },
  };
  update(first);
  update(first);
  const second = {
    total: { totalTokens: 33116 }, modelContextWindow: 250000,
    last: { inputTokens: 200, cachedInputTokens: 45, cacheWriteInputTokens: 8, outputTokens: 40, totalTokens: 240 },
  };
  update(second);
  update(second);
  update(first, { threadId: 'other' });
  update(first, { turnId: 'other' });
  assert.deepEqual((await finish()).usage, {
    model: 'actual', inputTokens: 300, cachedInputTokens: 75, cacheWriteTokens: 8, outputTokens: 52,
  });
  assert.equal(client.contextBudget({ threadId: 'thread' }).usedTokens, 240);
  await client.ask({ threadId: 'thread', text: 'next' });
  update(second); // A replay of the previous turn's final snapshot.
  assert.equal((await finish()).usage, undefined);
});

test('Codex retains a total-only report and ignores invalid or session-only counters', async () => {
  const { client, update, finish } = codex();
  await client.ask({ text: 'first' });
  update({ last: { totalTokens: 84 } });
  update({ last: { totalTokens: 84 } });
  assert.deepEqual((await finish()).usage, { model: 'original', totalTokens: 84 });
  await client.ask({ threadId: 'thread', text: 'next' });
  update({ last: { inputTokens: 100, outputTokens: -1 } });
  update({ last: { totalTokens: '84' } });
  update({ total: { totalTokens: 21054 } });
  assert.equal((await finish()).usage, undefined);
});

test('Claude reports per-turn usage and omits the running cost of resumed conversations', async t => {
  const frames = [
    { type: 'system', subtype: 'init', model: 'claude-example' },
    { type: 'assistant', message: { id: 'a', usage: { input_tokens: 8, output_tokens: 3 } } },
    {
      type: 'result', subtype: 'success', result: 'ok', total_cost_usd: 0.008,
      usage: { input_tokens: 2, output_tokens: 16, cache_creation_input_tokens: 17, cache_read_input_tokens: 232 },
      modelUsage: { 'claude-example': { inputTokens: 9999, outputTokens: 1500, contextWindow: 100000 } },
    },
  ];
  const output = JSON.stringify(frames.map(frame => JSON.stringify(frame)).join('\n'));
  const program = `process.stdin.resume(); process.stdin.on("end", () => console.log(${output}));`;
  const client = new ClaudeClient(__dirname, { command: process.execPath, prefix: ['-e', program, '--'] });
  client.connected = true;
  t.after(() => client.disconnect());
  const usage = { model: 'claude-example', inputTokens: 251, outputTokens: 16, cacheWriteTokens: 17, cachedInputTokens: 232 };
  const first = once(client, 'completed');
  const { threadId } = await client.ask({ text: 'test', instructions: 'short' });
  assert.deepEqual((await first)[0].usage, { ...usage, costUsd: 0.008 });
  assert.equal(client.contextBudget({ threadId, instructions: 'short' }).usedTokens, 11);
  const next = once(client, 'completed');
  await client.ask({ threadId, text: 'test' });
  assert.deepEqual((await next)[0].usage, usage);
});

test('Claude repeats assistant blocks but does not count them twice when result usage is absent', () => {
  const parser = new ClaudeTurnStream({});
  const assistant = { type: 'assistant', message: { id: 'a', model: 'claude-example', usage: { input_tokens: 5, output_tokens: 12 } } };
  parser.read(assistant);
  parser.read(assistant);
  parser.read({ type: 'assistant', message: { id: 'b', usage: { input_tokens: 4, output_tokens: 1 } } });
  const result = parser.read({ type: 'result', subtype: 'success', total_cost_usd: -1 });
  assert.deepEqual(result.find(([type]) => type === 'finish')[1].usage, { model: 'claude-example', inputTokens: 9, outputTokens: 13 });
});
