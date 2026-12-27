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

test('model families and dated aliases price a thousand input and a thousand output tokens', () => {
  const usage = { inputTokens: 1000, outputTokens: 1000 };
  const estimates = {
    openai: {
      'gpt-6.3-astra': 0.048, 'gpt-6.1-terra': 0.006, 'gpt-6-astra': 0.06, 'gpt-6-sol': 0.012,
      'gpt-6-luna': 0.0006, 'gpt-5.6-sol': 0.035, 'gpt-5.6-terra': 0.014, 'gpt-5.6-luna': 0.0014,
      'gpt-5.5-2026-04-23': 0.035, 'gpt-5.4-pro': 0.21, 'gpt-5.4-nano': 0.00145,
      'gpt-5.3-codex': 0.01575, 'gpt-5.2-pro': 0.189, 'gpt-5.1-codex-max': 0.01125,
      'gpt-5-mini': 0.00225, 'gpt-5-nano': 0.00045, 'gpt-4.1': 0.01, 'gpt-4.1-mini': 0.002,
      'gpt-4.1-nano': 0.0005, 'gpt-4o-2024-11-20': 0.0125,
    },
    anthropic: {
      'claude-fable-5-2': 0.048, 'claude-mythos-5-1': 0.06, 'claude-fable-5': 0.06,
      'claude-opus-5-6': 0.024, 'claude-opus-4-5-20251101': 0.03,
      'claude-sonnet-5-6': 0.012, 'claude-sonnet-5': 0.012,
    },
    gemini: {
      'models/gemini-4-carbon': 0.024, 'gemini-4-neon': 0.018, 'gemini-helium': 0.009,
      'gemini-3.5-flash-lite': 0.0028, 'gemini-3.1-flash-lite': 0.00175,
      'gemini-3-flash-preview': 0.0035, 'gemini-2.5-flash-lite': 0.0005,
    },
  };
  for (const [provider, models] of Object.entries(estimates)) {
    for (const [model, cost] of Object.entries(models)) {
      assert.equal(standardCostUsd(provider, model, usage), cost, model);
    }
  }
  assert.equal(standardCostUsd('gemini', 'gemini-3.6-flash', usage, Date.UTC(2027, 0, 1) / 1000), 0.009);
});

test('only a provider-specific prefix or suffix at the correct end of a model ID is stripped', () => {
  const usage = { inputTokens: 1, outputTokens: 1 };
  assert.equal(standardCostUsd('claude', 'claude[1m]-sonnet-5', usage), undefined);
  assert.equal(standardCostUsd('gemini', 'gemini-models/4-carbon', usage), undefined);
  assert.equal(standardCostUsd('custom', 'gemini-4-carbon', usage), undefined);
});

test('fully cached requests are billable only with a read rate and valid token counts', () => {
  const usage = { inputTokens: 1000, cachedInputTokens: 1000, outputTokens: 0 };
  assert.equal(standardCostUsd('openai', 'gpt-5.4', usage), 0.00025);
  assert.equal(standardCostUsd('openai', 'gpt-5.4-pro', usage), undefined);
  assert.equal(standardCostUsd('openai', 'gpt-5.4', { ...usage, outputTokens: -1 }), undefined);
});
