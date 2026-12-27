const IMAGE_TOKEN_ESTIMATE = 4096;
const MAX_REPLY_RESERVE = 4096;
const COUNT_AS_PLAIN_TEXT = { disallowedSpecial: new Set() };
const historyCounts = new WeakMap();
let tokenizer;

function estimateTokens(text) {
  if (!text) return 0;
  tokenizer ??= require('gpt-tokenizer/encoding/o200k_base');
  return tokenizer.countTokens(text, COUNT_AS_PLAIN_TEXT);
}

// Loading the vocabulary is synchronous. Let the first window start up and
// skip speculative work if capture or a request has already begun.
function scheduleTokenizerWarmup(idle) {
  const timer = setTimeout(() => {
    if (!idle()) return;
    try { estimateTokens(' '); }
    catch { /* Let the request path report any tokenizer failure. */ }
  }, 1000);
  timer.unref?.();
}

// A provider gets a fresh projection per request. Share only the lazy text
// count with the selected message version, without serializing cache data.
function historyCount(message) {
  let record = historyCounts.get(message);
  if (!record) {
    record = {};
    historyCounts.set(message, record);
  }
  return record;
}

function shareHistoryCount(message, entry) {
  historyCounts.set(entry, historyCount(message));
}

function historyTextTokens(message) {
  const text = message.prompt || message.text;
  if (!text) return 0;
  const cached = historyCount(message);
  if (cached.text !== text) {
    cached.tokens = estimateTokens(text);
    cached.text = text;
  }
  return cached.tokens;
}

function estimateInputTokens({ usedTokens, instructionsIncluded = false, history = [], text, instructions, instructionTokens, images = [], replayTokens = 0 }) {
  const historyTokens = usedTokens ?? history.reduce((total, message) => total + 4
    + historyTextTokens(message) + (message.images?.length || 0) * IMAGE_TOKEN_ESTIMATE, replayTokens);
  return historyTokens + estimateTokens(text) + images.length * IMAGE_TOKEN_ESTIMATE
    + (instructionsIncluded ? 0 : instructionTokens ?? estimateTokens(instructions));
}

function estimateContext(request) {
  const { window } = request;
  if (!Number.isSafeInteger(window) || window <= 0) return;
  const inputTokens = estimateInputTokens(request);
  const reserve = Math.min(MAX_REPLY_RESERVE, Math.ceil(window * 0.05));
  return { inputTokens, window, reserve, exceeds: inputTokens + reserve > window };
}

function isContextOverflow(error) {
  const message = typeof error === 'string' ? error : error?.message;
  return error?.codexErrorInfo === 'contextWindowExceeded' || error?.code === 'context_length_exceeded'
    || /prompt (?:is )?too long|context window exceeded|context_(?:length|window)_exceeded|maximum context length|exceed(?:s|ed)? (?:the )?(?:model['’]s )?context (?:window|limit)/i.test(message || '');
}

module.exports = { estimateContext, estimateInputTokens, estimateTokens, isContextOverflow, shareHistoryCount, scheduleTokenizerWarmup,
  tokenizerReady: () => !!tokenizer };
