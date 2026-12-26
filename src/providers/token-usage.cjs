const isTokenCount = value => Number.isSafeInteger(value) && value >= 0;

// Keep cache reads and writes as subsets of the input, never extra tokens.
function tokenCounts(inputTokens, outputTokens, cached, written) {
  cached ??= 0;
  written ??= 0;
  if (![inputTokens, outputTokens, cached, written].every(isTokenCount)) return;
  const total = inputTokens + outputTokens;
  if (!Number.isSafeInteger(total) || total === 0 || cached + written > inputTokens) return;
  const counts = { inputTokens, outputTokens };
  if (cached) counts.cachedInputTokens = cached;
  if (written) counts.cacheWriteTokens = written;
  return counts;
}

function anthropicUsage(usage) {
  if (!isTokenCount(usage?.input_tokens)) return;
  const cached = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  if (!isTokenCount(cached) || !isTokenCount(written)) return;
  // Anthropic reports only uncached, non-write input in input_tokens.
  return tokenCounts(usage.input_tokens + cached + written, usage.output_tokens, cached, written);
}

function sumTokenCounts(calls) {
  let total = 0, input = 0, output = 0, cached = 0, written = 0;
  for (const call of calls) {
    // Missing data for a call makes the entire breakdown unreliable.
    if (!call) return;
    total += call.totalTokens ?? (call.inputTokens + call.outputTokens);
    input += call.inputTokens || 0;
    output += call.outputTokens || 0;
    cached += call.cachedInputTokens || 0;
    written += call.cacheWriteTokens || 0;
  }
  if (!Number.isSafeInteger(total) || total <= 0) return;
  return total === input + output ? tokenCounts(input, output, cached, written) : { totalTokens: total };
}

module.exports = { tokenCounts, anthropicUsage, sumTokenCounts };
