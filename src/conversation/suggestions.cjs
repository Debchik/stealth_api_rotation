const { answerParts, followupFooter, jsonContent, validSuggestions } = require('../shared/answer-voice.js');
const { translator, interfaceLocales } = require('../shared/i18n.js');
const { selectedAnswer } = require('./answer-versions.cjs');

function wantsSuggestions(text = '') {
  return !/(?:\b(?:json|yaml|xml|csv|verbatim|exactly|only code|code only)\b|без изменений|дословно|только код|строго по формату)/iu.test(text);
}

function prose(text) {
  return text.replace(/https?:\/\/\S+|\x60[^\x60]*\x60|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g, ' ').trim();
}

function textLocale(text) {
  if (/[а-яё]{2}/iu.test(text)) return 'ru';
  if (/[a-z]{2}/iu.test(text)) return 'en';
  if (/\p{L}{2}/u.test(text)) return 'other';
}

function messageLocale(message) {
  if (message.labelKey || message.transcriptQuote || typeof message.text !== 'string') return;
  if (message.role === 'assistant' && message.state && message.state !== 'completed') return;
  // Speaker labels such as "Computer" are added by the app.
  const label = message.transcriptLabel;
  if (Array.isArray(label?.lines)) {
    const typed = message.text.slice(0, label.offset);
    return textLocale(prose(typed)) || textLocale(prose(label.lines.map(line => line.text).join(' ')));
  }
  return textLocale(prose(message.text));
}

function previousLocale(messages, index) {
  for (let i = index - 1; i >= 0; i--) {
    const locale = messageLocale(selectedAnswer(messages[i]));
    if (locale) return locale;
  }
}

function completeSuggestions(messages, index, uiLocale) {
  const answer = messages[index];
  if (!answer.text.trim() || jsonContent(answer.text) || answerParts(answer.text).choices.length) return;
  const footer = followupFooter(answer.text);
  if (!footer && /^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\1\s*$/.test(answer.text)) return;
  if (footer) {
    answer.rawText = answer.text;
    answer.text = footer.text;
  }
  const text = prose(answer.text);
  const language = textLocale(text);
  const locale = language || previousLocale(messages, index) || uiLocale;
  answer.suggestions = suggestions(text, footer?.choices || [], locale, !language);
}

function suggestions(text, choices, locale, neutral) {
  // A model's follow-up questions are not evidence of the chat language.
  if (neutral && locale !== 'other') {
    // Latin script alone cannot distinguish the bundled Western languages.
    const script = locale === 'ru' ? 'ru' : 'en';
    choices = choices.filter(value => textLocale(value) === script);
  }
  const ui = translator(locale);
  const local = [
    ui('Can you give a concrete example?'),
    ui('What limitations should I consider?'),
    ui('How can I apply this in practice?'),
  ];
  const topic = text.match(/[\p{L}\p{N}][\p{L}\p{N} +#-]{2,44}/u)?.[0].trim();
  if (topic && (!neutral || locale === 'ru' || locale === 'en')) {
    local[0] = locale === 'ru' ? 'Можете привести пример по теме «' + topic + '»?'
      : 'Can you give an example related to “' + topic + '”?';
  }
  if (locale === 'ru') local.push('Какие есть альтернативы?');
  if (locale === 'en') local.push('What are the alternatives?');
  return [...new Set([...choices, ...local])].slice(0, 3);
}

// Older history may contain custom suggestions without a raw footer.
const fallbackQuestions = new Set(interfaceLocales.flatMap(({ id }) => suggestions('', [], id, true)));

// Refresh language-neutral opening turns in the display copy only, including
// chats saved by older builds and chats reopened after an interface change.
function localizeOpeningSuggestions(messages, uiLocale) {
  for (const message of messages) {
    if (messageLocale(message)) break;
    if (message.role !== 'assistant' || typeof message.text !== 'string' || !validSuggestions(message.suggestions)) continue;
    const choices = typeof message.rawText === 'string' && followupFooter(message.rawText)?.choices;
    const saved = choices || message.suggestions.filter(value => !fallbackQuestions.has(value));
    message.suggestions = suggestions(prose(message.text), saved, uiLocale, true);
  }
  return messages;
}

module.exports = { wantsSuggestions, completeSuggestions, localizeOpeningSuggestions };
