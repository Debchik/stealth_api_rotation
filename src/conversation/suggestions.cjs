const { answerParts, followupFooter, jsonContent } = require('../shared/answer-voice.js');

function wantsSuggestions(text = '') {
  return !/(?:\b(?:json|yaml|xml|csv|verbatim|exactly|only code|code only)\b|без изменений|дословно|только код|строго по формату)/iu.test(text);
}

function completeSuggestions(answer) {
  if (!answer.text.trim() || jsonContent(answer.text) || answerParts(answer.text).choices.length) return;
  const footer = followupFooter(answer.text);
  if (!footer && /^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\1\s*$/.test(answer.text)) return;
  if (footer) {
    answer.rawText = answer.text;
    answer.text = footer.text;
  }
  // No second provider call. Use a short excerpt from the reply as a topic.
  const text = answer.text.replace(/https?:\/\/\S+|\x60[^\x60]*\x60/g, ' ').trim();
  const topic = text.match(/[\p{L}\p{N}][\p{L}\p{N} +#-]{2,44}/u)?.[0].trim();
  const ru = /[а-яё]/iu.test(text);
  const local = ru ? [
    topic ? 'Можете привести пример по теме «' + topic + '»?' : 'Можете привести конкретный пример?',
    'Какие ограничения стоит учесть?', 'Как применить это на практике?', 'Какие есть альтернативы?',
  ] : [
    topic ? 'Can you give an example related to “' + topic + '”?' : 'Can you give a concrete example?',
    'What limitations should I consider?', 'How can I apply this in practice?', 'What are the alternatives?',
  ];
  answer.suggestions = [...new Set([...(footer?.choices || []), ...local])].slice(0, 3);
}

module.exports = { wantsSuggestions, completeSuggestions };
