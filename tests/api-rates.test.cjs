const test = require('node:test');
const assert = require('node:assert/strict');
const { standardCostUsd } = require('../src/conversation/api-rates.cjs');

test('standard rates price cached input and cache writes once, retaining sub-cent costs', () => {
  const usage = { inputTokens: 1000, outputTokens: 200, cachedInputTokens: 500, cacheWriteTokens: 100 };
  assert.equal(standardCostUsd('claude', 'claude-sonnet-4-6[1m]', usage), 0.004725);
  assert.equal(standardCostUsd('anthropic', 'claude-haiku-4-5-20251001', usage), 0.001575);
  assert.equal(standardCostUsd('codex', 'gpt-6.1-sol', usage), 0.0031);
  assert.equal(standardCostUsd('openai', 'gpt-4o-mini-2024-07-18', { inputTokens: 1, outputTokens: 0 }), 0.00000015);
});

test('long-context thresholds use all input tokens and change the rates for the entire request', () => {
  const cost = (provider, model, inputTokens) => standardCostUsd(provider, model, {
    inputTokens, cachedInputTokens: 1000, outputTokens: 1000,
  });
  assert.equal(cost('codex', 'gpt-5.4', 272_000), 0.69275);
  assert.equal(cost('codex', 'gpt-5.4', 272_001), 1.378005);
  assert.equal(cost('gemini', 'models/gemini-3.1-pro-preview', 200_000), 0.4102);
  assert.equal(cost('gemini', 'gemini-3.1-pro-preview', 200_001), 0.814404);
  assert.equal(cost('anthropic', 'claude-haiku-5-5', 100_000), 0.01041);
  assert.equal(cost('anthropic', 'claude-haiku-5-5', 100_001), 0.0520505);
  assert.equal(cost('openai', 'gpt-5.4-mini', 300_000), 0.228825);
});

test('scheduled Gemini rates follow the answer date', () => {
  const usage = { inputTokens: 1000, outputTokens: 100 };
  const change = Date.UTC(2027, 0, 1) / 1000;
  assert.equal(standardCostUsd('gemini', 'gemini-3.8-flash', usage, change - 1), 0.001125);
  assert.equal(standardCostUsd('gemini', 'gemini-3.8-flash', usage, change), 0.00225);
});

test('no cost is inferred for unmatched models, third-party routes or incomplete breakdowns', () => {
  const usage = { inputTokens: 1, outputTokens: 1 };
  for (const [provider, model] of [['custom', 'gpt-5.4'], ['openrouter', 'gpt-5.4'], ['claude', 'sonnet'],
    ['codex', 'gpt-5.4-extra'], ['openai', 'gpt-5.4-2099-12-10'], ['openai', 'claude-opus-5-6'], ['openai', 'constructor']]) {
    assert.equal(standardCostUsd(provider, model, usage), undefined);
  }
  for (const bad of [{ totalTokens: 42 }, { ...usage, cachedInputTokens: 2 }, { ...usage, outputTokens: NaN },
    { ...usage, inputTokens: -1 }, { ...usage, cacheWriteTokens: 1 }]) {
    assert.equal(standardCostUsd('openai', 'gpt-5.4', bad), undefined);
  }
});
