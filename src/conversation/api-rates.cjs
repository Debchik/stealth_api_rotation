// Standard API estimates in USD per million tokens, checked 2026-12-26.
// Each row lists exact model IDs, input, output, cache read and optional short-lived cache write.
function rates(rows) {
  return new Map(rows.flatMap(([ids, ...prices]) => ids.split(' ').map(id => [id, prices])));
}

// https://developers.openai.com/api/docs/pricing.md
// https://developers.openai.com/api/docs/models/gpt-5.3-codex
// These models have long-context rates. Cache writes assume the 30-minute option.
const tieredOpenAI = rates([
  ['gpt-6.3-astra gpt-6.2-astra', 8, 40, 0.4, 10],
  ['gpt-6.2-sol gpt-6.1-sol', 2, 10, 0.1, 2.5],
  ['gpt-6.1-terra', 1, 5, 0.05, 1.25],
  ['gpt-6-astra', 10, 50, 1, 12.5],
  ['gpt-6-sol', 2, 10, 0.2, 2.5],
  ['gpt-6-luna', 0.1, 0.5, 0.01, 0.125],
  ['gpt-5.6-sol', 5, 30, 0.5, 6.25],
  ['gpt-5.6-terra', 2, 12, 0.2, 2.5],
  ['gpt-5.6-luna', 0.2, 1.2, 0.02, 0.25],
  ['gpt-5.5 gpt-5.5-2026-04-23', 5, 30, 0.5],
  ['gpt-5.4 gpt-5.4-2026-03-05', 2.5, 15, 0.25],
  ['gpt-5.5-pro gpt-5.4-pro', 30, 180],
]);
const openAI = rates([
  ['gpt-5.4-mini gpt-5.4-mini-2026-03-17', 0.75, 4.5, 0.075],
  ['gpt-5.4-nano gpt-5.4-nano-2026-03-17', 0.2, 1.25, 0.02],
  ['gpt-5.3-codex gpt-5.2-codex gpt-5.2 gpt-5.2-2025-12-11', 1.75, 14, 0.175],
  ['gpt-5.2-pro', 21, 168],
  ['gpt-5.1 gpt-5.1-2025-11-13 gpt-5.1-codex gpt-5.1-codex-max gpt-5-codex gpt-5 gpt-5-2025-08-07', 1.25, 10, 0.125],
  ['gpt-5.1-codex-mini gpt-5-mini gpt-5-mini-2025-08-07', 0.25, 2, 0.025],
  ['gpt-5-nano gpt-5-nano-2025-08-07', 0.05, 0.4, 0.005],
  ['gpt-4.1 gpt-4.1-2025-04-14', 2, 8, 0.5],
  ['gpt-4.1-mini gpt-4.1-mini-2025-04-14', 0.4, 1.6, 0.1],
  ['gpt-4.1-nano gpt-4.1-nano-2025-04-14', 0.1, 0.4, 0.025],
  ['gpt-4o gpt-4o-2024-08-06 gpt-4o-2024-11-20', 2.5, 10, 1.25],
  ['gpt-4o-mini gpt-4o-mini-2024-07-18', 0.15, 0.6, 0.075],
]);

// https://platform.claude.com/docs/en/about-claude/pricing (5-minute cache writes)
const claude = rates([
  ['claude-fable-5-2 claude-mythos-5-2', 8, 40, 0.2, 10],
  ['claude-fable-5-1 claude-mythos-5-1', 10, 50, 0.25, 12.5],
  ['claude-fable-5 claude-mythos-5', 10, 50, 1, 12.5],
  ['claude-opus-5-6 claude-opus-5-5', 4, 20, 0.2, 5],
  ['claude-opus-5 claude-opus-4-8 claude-opus-4-7 claude-opus-4-6 claude-opus-4-5 claude-opus-4-5-20251101', 5, 25, 0.5, 6.25],
  ['claude-sonnet-5-6 claude-sonnet-5-5', 2, 10, 0.1, 2.5],
  ['claude-sonnet-5', 2, 10, 0.2, 2.5],
  ['claude-sonnet-4-6 claude-sonnet-4-5 claude-sonnet-4-5-20250929 claude-sonnet-4-20250514', 3, 15, 0.3, 3.75],
  ['claude-haiku-4-5 claude-haiku-4-5-20251001', 1, 5, 0.1, 1.25],
]);

// https://ai.google.dev/gemini-api/docs/pricing (paid tier, text and images)
const gemini = rates([
  ['gemini-4-carbon', 4, 20, 0.2],
  ['gemini-4-neon', 3, 15, 0.15],
  ['gemini-helium gemini-4-hydrogen', 1.5, 7.5, 0.075],
  ['gemini-3.5-flash-lite', 0.3, 2.5, 0.03],
  ['gemini-3.1-flash-lite', 0.25, 1.5, 0.025],
  ['gemini-3-flash-preview', 0.5, 3, 0.05],
  ['gemini-2.5-flash-lite', 0.1, 0.4, 0.01],
]);

function modelRates(provider, model, inputTokens, completedAt) {
  if (typeof model !== 'string') return;
  if (provider === 'codex' || provider === 'openai') {
    const tiered = tieredOpenAI.get(model);
    if (!tiered) return openAI.get(model);
    if (inputTokens <= 272_000) return tiered;
    return tiered.map((price, i) => price * (i === 1 ? 1.5 : 2));
  }
  if (provider === 'claude' || provider === 'anthropic') {
    const id = model.replace(/\[1m\]$/, '');
    if (id === 'claude-haiku-5-5') return inputTokens > 100_000 ? [0.5, 2.5, 0.05, 0.625] : [0.1, 0.5, 0.01, 0.125];
    return claude.get(id);
  }
  if (provider === 'gemini') {
    const id = model.replace(/^models\//, '');
    if (id === 'gemini-3.1-pro-preview') return inputTokens > 200_000 ? [4, 18, 0.4] : [2, 12, 0.2];
    if (id === 'gemini-3.6-flash' || id === 'gemini-3.8-flash') {
      return completedAt >= Date.UTC(2027, 0, 1) / 1000 ? [1.5, 7.5, 0.15] : [0.75, 3.75, 0.075];
    }
    return gemini.get(id);
  }
}

function standardCostUsd(provider, model, usage, completedAt) {
  const { inputTokens, outputTokens, cachedInputTokens = 0, cacheWriteTokens = 0 } = usage || {};
  if (![inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  // Both cache counts are already included in the input total.
  const fresh = inputTokens - cachedInputTokens - cacheWriteTokens;
  const prices = modelRates(provider, model, inputTokens, completedAt);
  if (!prices || fresh < 0) return;
  const [input, output, read, write] = prices;
  if ((cachedInputTokens && read === undefined) || (cacheWriteTokens && write === undefined)) return;
  return (fresh * input + outputTokens * output + cachedInputTokens * (read || 0) + cacheWriteTokens * (write || 0)) / 1_000_000;
}

module.exports = { standardCostUsd };
