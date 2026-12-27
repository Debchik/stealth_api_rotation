const { prompt } = require('../prompts/registry.cjs');
const { UiError } = require('../shared/errors.cjs');
const { localeResponseLanguage } = require('../shared/i18n.js');
const { responseLanguage } = require('./mode-presets.cjs');

const invalid = 'Could not generate the speech. Try again with fewer slides or shorter files.';
const tooLong = 'Use up to 100,000 characters across all files.';

function speechRequest({ slides, documents, brief }, preferences, withImages = false) {
  if (!Array.isArray(slides) || !Array.isArray(documents) || typeof brief !== 'string' || brief.length > 2000 ||
      slides.length + documents.length > 100_000) throw new UiError(invalid);
  let length = 0;
  let readable = false;
  for (const part of [...slides, ...documents]) {
    if (typeof part !== 'string') throw new UiError(invalid);
    length += part.length;
    if (length > 100_000) throw new UiError(tooLong);
    if (part.trim()) readable = true;
  }
  if (!readable && !withImages) throw new UiError('No readable text found.');
  const language = responseLanguage(preferences);
  // Only these fields leave the teleprompter. In particular, omit local paths,
  // file names, the existing script and all context associated with the chat.
  return {
    instructions: prompt('system/teleprompter', 'en', { count: slides.length }),
    text: JSON.stringify({
      language: language === 'Auto' ? localeResponseLanguage(preferences.uiLocale) : language,
      brief: brief.trim(), slides, documents,
    }),
    maxOutput: 120_000,
  };
}

function visualSpeechRequest(request, images, offset) {
  const instructions = prompt('system/teleprompter-visuals', 'en', {
    first: offset + 1, last: offset + images.length, count: images.length,
  });
  return { ...request, images, instructions: request.instructions + '\n\n' + instructions };
}

function readSpeech(output, count, ui, offset = 0) {
  let passages;
  try { passages = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); }
  catch { throw new UiError(invalid); }
  if (!Array.isArray(passages) || !passages.length || (count && passages.length !== count) ||
      passages.some(value => typeof value !== 'string' || !value.trim())) throw new UiError(invalid);
  const text = passages.map((value, index) =>
    ui('Slide {number}', { number: offset + index + 1 }) + '\n' + value.trim()).join('\n\n');
  if (text.length > 100_000) throw new UiError(invalid);
  return text;
}

module.exports = { speechRequest, visualSpeechRequest, readSpeech };
