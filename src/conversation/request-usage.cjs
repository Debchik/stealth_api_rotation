const { estimateTokens } = require('./context-budget.cjs');
const { tokenCounts } = require('../providers/token-usage.cjs');
const { standardCostUsd } = require('./api-rates.cjs');

const tokenCount = n => Number.isSafeInteger(n) && n >= 0;

// Count cache reads and writes once, as part of input. A provider may supply
// just a total. Preserve it without inventing an input/output breakdown.
function requestUsage(answer, reported, estimateInput) {
  const { inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, totalTokens, costUsd } = reported || {};
  const usage = tokenCounts(inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens) || {};
  if (usage.inputTokens !== undefined) {
    usage.totalTokens = inputTokens + outputTokens;
  } else if (tokenCount(totalTokens) && totalTokens > 0) {
    usage.totalTokens = totalTokens;
  } else {
    usage.inputTokens = estimateInput();
    usage.outputTokens = estimateTokens(answer.text);
    usage.totalTokens = usage.inputTokens + usage.outputTokens;
    usage.estimated = true;
  }
  if (Number.isFinite(costUsd) && costUsd >= 0) {
    usage.costUsd = costUsd;
    if (answer.provider === 'claude') usage.costEstimated = true;
  } else if (usage.inputTokens !== undefined) {
    const estimate = standardCostUsd(answer.provider, answer.model, usage, answer.completedAt);
    if (Number.isFinite(estimate) && estimate >= 0) {
      usage.costUsd = estimate;
      usage.costEstimated = true;
    }
  }
  return usage;
}

function totals() {
  return { requests: 0, totalTokens: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0,
    estimated: 0, priced: 0, costEstimated: false };
}

function add(group, usage) {
  group.requests++;
  group.totalTokens += usage.totalTokens;
  group.inputTokens += usage.inputTokens || 0;
  group.outputTokens += usage.outputTokens || 0;
  group.cachedInputTokens += usage.cachedInputTokens || 0;
  if (usage.estimated) group.estimated++;
  if (Number.isFinite(usage.costUsd) && usage.costUsd >= 0) {
    group.priced++;
    group.costUsd = (group.costUsd || 0) + usage.costUsd;
    if (usage.costEstimated) group.costEstimated = true;
  }
}

function usageStatistics(sessions, days, today = new Date()) {
  // Local calendar days, including today. Use the request date, not the chat's creation date.
  let since = 0;
  if ([1, 7, 30].includes(days)) {
    const start = new Date(today);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - days + 1);
    since = start.getTime() / 1000;
  }
  const total = totals();
  const models = new Map(), chats = [];
  for (const session of sessions) {
    const chat = { id: session.id, ...totals() };
    function record({ usage, provider, model, completedAt }) {
      if (!tokenCount(usage?.totalTokens) || (since && !(completedAt >= since))) return;
      const key = JSON.stringify([provider, model]);
      if (!models.has(key)) models.set(key, { provider, model, ...totals() });
      add(models.get(key), usage);
      add(total, usage);
      add(chat, usage);
    }
    function answer(message) {
      if (message.role === 'assistant' && message.state === 'completed' && !message.live) record(message);
    }
    // Changing the version on screen doesn't change the number of requests made.
    for (const message of session.messages) {
      for (const version of message.answerVersions || []) answer(version);
      answer(message);
    }
    for (const entry of session.additionalUsage || []) record(entry);
    if (chat.requests) chats.push(chat);
  }
  return { total, models: [...models.values()].sort((a, b) => b.totalTokens - a.totalTokens), chats };
}

module.exports = { requestUsage, usageStatistics };
