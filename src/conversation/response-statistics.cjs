const { selectedAnswer } = require('./answer-versions.cjs');

function summary(values) {
  values.sort((a,b) => a - b);
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[mid] : Math.round((values[mid - 1] + values[mid]) / 2);
  const p95 = values[Math.ceil(values.length * 0.95) - 1];
  return {median, p95};
}

// Paint acknowledgements can arrive after completion. Store only milestones
// and derive the intervals when displayed. Streaming and display can overlap.
function responseStages(timing) {
  if (!Number.isFinite(timing?.preparationMs)) return;
  const { preparationMs, firstMs, totalMs, firstPaintMs, fullPaintMs, speechTotalMs, transcriptMs } = timing;
  const stages = {};
  function add(name, value) {
    if (Number.isFinite(value) && value >= 0) stages[name] = value;
  }
  add('transcript', transcriptMs);
  add('pause', speechTotalMs - totalMs - transcriptMs);
  for (const key of ['waitAudio', 'waitIntent', 'waitAnswer']) add(key, timing.wait?.[key]);
  add('preparation', preparationMs);
  add('provider', firstMs - preparationMs);
  if (timing.codex) {
    const { opened, resumed, reused, instructions, dispatched, accepted } = timing.codex;
    add('opened', opened);
    add('resumed', resumed);
    add('reused', reused);
    add('instructions', instructions - (opened ?? resumed ?? reused));
    add('accepted', accepted - dispatched);
    add('generation', firstMs - preparationMs - accepted);
  }
  add('firstDisplay', firstPaintMs - firstMs);
  add('voiceSentence', timing.voice?.queued - firstMs);
  add('voiceStart', timing.voice?.started - timing.voice?.queued);
  add('streaming', totalMs - firstMs);
  add('finalDisplay', fullPaintMs - totalMs);
  return stages;
}

function codexProfile(answer, context) {
  // Older chats can still have a mode and usage, even without RPC timings.
  const { codex } = answer.responseTiming;
  const profile = answer.responseTiming.profile || {};
  if (answer.provider !== 'codex' || !(profile.mode || context?.mode)) return;
  const tokens = answer.usage?.inputTokens ?? profile.inputTokens;
  if (!Number.isFinite(tokens) || tokens < 0) return;
  return {
    mode: profile.mode, name: context?.mode, defaultName: context?.modeDefaultName,
    effort: profile.effort, smart: profile.smart ?? context?.smart, quick: profile.quick,
    brief: profile.brief, fast: profile.tier === 'fast', spoken: profile.spoken,
    range: tokens < 4000 ? 0 : tokens < 16000 ? 4000 : 16000,
    phase: ['opened', 'resumed', 'reused'].find(key => Number.isFinite(codex?.[key])),
  };
}

// Keep manual requests separate so a user's pause does not affect hands-free latency.
function responseStatistics(sessions) {
  const groups = new Map();
  for (const session of sessions) {
    for (const [index, message] of session.messages.entries()) {
      const answer = selectedAnswer(message);
      if (answer.role !== 'assistant' || answer.state !== 'completed' || answer.live) continue;
      const timing = answer.responseTiming;
      if (!Number.isFinite(timing?.firstPaintMs) || !Number.isFinite(timing.fullPaintMs)) continue;
      const automatic = answer.kind === 'auto-reply';
      const offset = automatic ? timing.speechTotalMs - timing.totalMs : 0;
      if (!Number.isFinite(offset) || offset + timing.firstPaintMs < 0 || timing.firstPaintMs > timing.fullPaintMs) continue;
      const {provider, model} = answer;
      const profile = codexProfile(answer, session.messages[index - 1]?.context);
      const key = JSON.stringify([provider, model, automatic, profile]);
      if (!groups.has(key)) groups.set(key, {provider, model, automatic, ...(profile && { profile }), first:[], full:[], phases:new Map()});
      const group = groups.get(key);
      group.first.push(offset + timing.firstPaintMs);
      group.full.push(offset + timing.fullPaintMs);
      for (const [phase, value] of Object.entries(responseStages(timing) || {})) {
        if (!group.phases.has(phase)) group.phases.set(phase, []);
        group.phases.get(phase).push(value);
      }
    }
  }
  return Array.from(groups.values(), ({first,full,phases,...info}) => {
    const result = { ...info, count:first.length, first:summary(first), full:summary(full) };
    if (phases.size) result.stages = Object.fromEntries(Array.from(phases, ([name, values]) =>
      [name, { count: values.length, ...summary(values) }]));
    return result;
  });
}

module.exports = { responseStatistics, responseStages };
