const IMAGE_TOKEN_ESTIMATE = 4096;
const MAX_REPLY_RESERVE = 4096;
const COUNT_AS_PLAIN_TEXT = { disallowedSpecial: new Set() };

function estimateTokens(text) {
  if (!text) return 0;
  const { countTokens } = require('gpt-tokenizer/encoding/o200k_base');
  return countTokens(text, COUNT_AS_PLAIN_TEXT);
}

function estimateInputTokens({ usedTokens, instructionsIncluded = false, history = [], text, instructions, images = [], replayTokens = 0 }) {
  const historyTokens = usedTokens ?? history.reduce((total, message) => total + 4
    + estimateTokens(message.prompt || message.text) + (message.images?.length || 0) * IMAGE_TOKEN_ESTIMATE, replayTokens);
  return historyTokens + estimateTokens(text) + images.length * IMAGE_TOKEN_ESTIMATE
    + (instructionsIncluded ? 0 : estimateTokens(instructions));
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

module.exports = { estimateContext, estimateInputTokens, estimateTokens, isContextOverflow };
