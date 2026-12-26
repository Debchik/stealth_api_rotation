// Only send the display fields to the renderer. Reset times are in milliseconds.
function limit(usedPercent, minutes, resetsAt, name) {
  if (!Number.isFinite(usedPercent) || usedPercent < 0) return [];
  return [{
    usedPercent: Math.min(100, usedPercent),
    minutes: Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null,
    resetsAt: resetsAt > 0 && Number.isFinite(new Date(resetsAt).getTime()) ? resetsAt : null,
    name: typeof name === 'string' ? name : '',
  }];
}

function codexLimits({ rateLimits, rateLimitsByLimitId }) {
  // The legacy snapshot usually mirrors the codex bucket.
  const buckets = new Map(Object.entries(rateLimitsByLimitId || {}));
  const id = rateLimits?.limitId || 'codex';
  if (rateLimits && !buckets.has(id)) buckets.set(id, rateLimits);
  return [...buckets].flatMap(([key, bucket]) => {
    const name = key === 'codex' ? '' : bucket?.limitName || key;
    return [bucket?.primary, bucket?.secondary].flatMap(window =>
      limit(window?.usedPercent, window?.windowDurationMins, window?.resetsAt * 1000, name));
  });
}

function claudeLimits({ rate_limits: limits }) {
  if (!limits) return [];
  const weekly = 7 * 24 * 60;
  const read = (window, minutes, name) => limit(window?.utilization, minutes, Date.parse(window?.resets_at), name);
  return [
    ...read(limits.five_hour, 5 * 60),
    ...read(limits.seven_day, weekly),
    ...read(limits.seven_day_opus, weekly, 'Opus'),
    ...read(limits.seven_day_sonnet, weekly, 'Sonnet'),
    ...(limits.model_scoped || []).flatMap(window => read(window, weekly, window.display_name)),
  ];
}

module.exports = { codexLimits, claudeLimits };
