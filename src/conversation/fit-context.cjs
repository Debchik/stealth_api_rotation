const { estimateContext, estimateInputTokens, estimateTokens } = require('./context-budget.cjs');
const { routeSessionRequest } = require('./session-request.cjs');
const { linkedChatProvider, conversationHistory, withHistory } = require('../providers/chat-routing.cjs');

// A planning limit, not a claim about a particular endpoint. Some compatible
// servers return no metadata at all. Leave more headroom for those tokenizers.
const FALLBACK_WINDOW = 8192;
const VISION_FALLBACK_WINDOW = 16384;
const remaining = estimate => estimate.window - estimate.inputTokens - estimate.reserve;

function measure(request, budget, instructions, limit) {
  const known = Number.isSafeInteger(budget.window) && budget.window > 0;
  const fallback = request.images.length ? VISION_FALLBACK_WINDOW : FALLBACK_WINDOW;
  const window = Math.min(known ? budget.window : fallback, limit ?? Infinity);
  const estimate = estimateContext({ ...request, ...budget, window, instructions });
  if (!known || window !== budget.window) {
    estimate.assumed = true;
    if (!known) estimate.reserve = Math.max(estimate.reserve, Math.ceil(window / 8));
    estimate.exceeds = remaining(estimate) < 0;
  }
  return estimate;
}

// Keep recent exchanges intact. For earlier ones quote only original text,
// with omissions marked explicitly. Never synthesize instructions or facts.
function compact(history, available, direct) {
  let start = history.length;
  let left = available - (direct ? 0 : 80);
  while (start > 0) {
    let index = start - 1;
    while (index > 0 && history[index].role !== 'user') index--;
    const turn = history.slice(index, start);
    const cost = estimateInputTokens({ history:turn }) + (direct ? 0 : 16 * turn.length);
    if (cost > left) break;
    left -= cost;
    start = index;
  }
  const recent = history.slice(start);
  if (!start || left < 40) return { recent, start };
  const earlier = history.slice(0, start);
  // Preserve the opening request and the exchanges closest to the cut.
  const selected = earlier.length <= 8 ? earlier : [earlier[0], ...earlier.slice(-7)];
  const chars = Math.min(480, Math.max(24, Math.floor(left * 1.5 / selected.length)));
  const head = Math.ceil(chars / 2);
  const extracts = [];
  for (const { role, text } of selected) {
    if (!text) continue;
    const excerpt = text.length <= chars ? text : text.slice(0, head) + ' … ' + text.slice(-head);
    const cost = estimateTokens(excerpt) + (direct ? 4 : 20);
    if (cost > left) continue;
    extracts.push({ role, text: excerpt.toWellFormed(), images: [] });
    left -= cost;
  }
  return { recent: extracts.concat(recent), start };
}

function fitContext({ session, provider, prepared, instructions, routeOptions, extra, budgetFor, limit, refitSpeech }) {
  let { excerpts } = routeOptions;
  let observedWindow;
  function route(source, turn) {
    const { routed, history, replayTokens, context } = routeSessionRequest(source, provider, turn, { ...routeOptions, excerpts });
    routed.text += extra.text;
    routed.images.push(...extra.images);
    const budget = { ...budgetFor(routed) };
    // A provider can report the model limit only in its thread usage event.
    // Carry that limit across the replay, never the old thread's usage.
    if (Number.isSafeInteger(budget.window) && budget.window > 0) observedWindow = budget.window;
    else budget.window = observedWindow;
    const estimate = measure({ ...routed, history, replayTokens }, budget, instructions, limit);
    return { routed, context: { ...context }, estimate, budget, prepared: turn };
  }

  const original = route(session, prepared);
  if (!original.estimate.exceeds) return original;
  const direct = !!original.routed.history;
  const linked = linkedChatProvider(session);
  const history = linked ? [] : original.routed.history ||
    conversationHistory(session, prepared, routeOptions.acceptsImages, 0, true);
  // A remote conversation that cannot be reconstructed must remain attached.
  if (!linked && original.routed.threadId && !history.some(item => item.role === 'user')) return original;
  const fresh = linked ? session : { messages: [], incognito: session.incognito };
  let base = route(fresh, prepared);
  // Keep the most relevant matches. The source list is regenerated alongside
  // the prompt so removed results cannot appear as phantom citations.
  while (base.estimate.exceeds && excerpts.length) {
    excerpts = excerpts.slice(0, -1);
    base = route(fresh, prepared);
  }
  if (base.estimate.exceeds && refitSpeech && prepared.context.transcriptCount > 1) {
    const shortest = route(fresh, refitSpeech(0));
    if (!shortest.estimate.exceeds) {
      const room = Math.max(0, remaining(shortest.estimate) - 16);
      base = route(fresh, refitSpeech(room));
      if (base.estimate.exceeds) base = shortest;
    }
  }
  // An oversized current question, explicit attachment, reference or selection
  // needs the user's decision. Don't silently cut it, even on an automatic turn.
  if (base.estimate.exceeds) return original;
  if (excerpts.length < routeOptions.excerpts.length) base.context.omittedSources = routeOptions.excerpts.length - excerpts.length;
  if (!history.length) return base;
  const room = remaining(base.estimate);
  let available = room;
  for (let attempt = 0; attempt < 4; attempt++) {
    const { recent, start } = compact(history, available, direct);
    const routed = withHistory(base.routed, recent);
    // Recount the actual serialized payload. Escaping, prompt overrides and
    // image numbering can make managed history larger than the first pass.
    const estimate = measure(routed, base.budget, instructions, limit);
    if (!estimate.exceeds) {
      if (start) base.context.compactedMessages = start;
      if (original.routed.threadId) base.context.threadRestarted = true;
      return { ...base, routed, estimate, replayTokens: estimate.inputTokens - base.estimate.inputTokens };
    }
    available = attempt === 2 ? 0 : Math.max(0, available + remaining(estimate) - 32);
  }
  return original;
}

module.exports = { fitContext };
