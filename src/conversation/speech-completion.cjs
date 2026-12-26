const { isFillerWord } = require('./speech-content.cjs');
const { tokens, words, paraphrase, partialQuantity } = require('./speech-alignment.cjs');

const startsWith = (phrase, prefix) => prefix.every((word, i) => phrase[i] === word);
const NEGATION = /^(?:не|нет|ни|not|no|never)$/u;
const HESITATION = /^(?:э+м*|м{2,}|ну|u+h+|u+m+|h+m+|erm+)$/u;
const PREAMBLE = /^(?:(?:вот\s+)?(?:возможное\s+)?(?:продолжение|ответ|подсказка|suggestion|continuation|answer)\s*[:—]|as an ai\b|как (?:ии|языковая модель)(?:\s|,|$)|here(?:'s| is) (?:a |the )?(?:continuation|suggestion)\b)/iu;

function speechPrefix(text, allowShort = false) {
  const spoken = words(text).filter(word => !HESITATION.test(word));
  if (spoken.length < 2 || (!allowShort && spoken.length === 2 && spoken[0].length + spoken[1].length < 12) ||
      spoken.filter(word => !isFillerWord(word)).length < 2) return;
  return { text, spoken };
}

// Match whole words but keep the recognizer's spelling and the model's punctuation for display.
function afterWords(text, count) {
  if (!count) return text;
  const next = tokens(text)[count];
  if (!next) return '';
  return text.slice(next.index);
}

function cleanContinuation(prefix, output, streaming = false) {
  if (typeof output !== 'string') return '';
  let text = output.trim().replace(/^(?:-(?!\s*\d)|[\s….,:;»«“”"'`*#>–—])+/u, '').replace(/[»”"`*]+$/u, '');
  if (!text || /^none\b/iu.test(text) || /^\d+[.)]\s/u.test(text) || PREAMBLE.test(text)) return '';
  // Wait for the next chunk before showing a trailing number. '9.' may
  // be the start of '9.81', and the following word may supply its unit.
  if (streaming) text = text.replace(/(?:^|\s)(?:(?:минус|плюс|minus|plus)\s+|[+−-]\s*)?\d+(?:[.,]\d+)?[.,]?$/iu, '').trimEnd();
  const generated = words(text);
  if (startsWith(prefix.spoken, generated)) return '';
  // Some models echo the last clause or even the complete prefix.
  for (let n = Math.min(prefix.spoken.length, generated.length); n > 0; n--) {
    if (startsWith(generated, prefix.spoken.slice(-n))) {
      text = afterWords(text, n);
      break;
    }
  }
  text = text.split(/\r?\n|(?<=[.!?。！？])\s+/u)[0].replace(/\s+/gu, ' ').trim();
  // Keep the text grammatical when the speaker has already supplied "бы".
  if (prefix.spoken.slice(-4).includes('бы')) text = text.replace(/^([а-яё]+) бы(?=\s|[,!?.]|$)/iu, '$1');
  text = text.replace(/(?<![\p{L}\p{M}])([\p{L}\p{M}]{3,})(?: \1)+(?![\p{L}\p{M}])/giu, '$1');
  const parts = tokens(text);
  if (!parts.length) return '';
  const end = parts.findIndex((part, i) => i >= 12 || part.index + part[0].length > 96);
  if (end === 0) return '';
  if (end > 0) return text.slice(0, parts[end].index).trimEnd() + '…';
  return text.slice(0, 100);
}

// The request itself may have started on a syllable. In that case the
// completed word still has to match the first word of the suggestion.
function spokenAdvance(prefix, latest) {
  const n = prefix.spoken.length;
  if (startsWith(latest.spoken, prefix.spoken)) return latest.spoken.slice(n);
  const last = prefix.spoken.at(-1);
  if (prefix.partial && last.length >= 3 && !/\d/u.test(last) && !NEGATION.test(last) &&
      latest.spoken[n - 1]?.startsWith(last) &&
      startsWith(latest.spoken, prefix.spoken.slice(0, -1))) return latest.spoken.slice(n - 1);
}

// Empty means the speaker caught up with the stream. Undefined means the
// speaker changed direction. A repeated word is a restart only on mismatch.
function remainingContinuation(prefix, latest, text, added = spokenAdvance(prefix, latest)) {
  if (!added) return;
  const generated = words(text);
  let index = 0;
  for (let i = 0; i < added.length; i++) {
    const word = added[i];
    const expected = generated[index];
    if (!expected) return '';
    const match = paraphrase(generated, index, added, i, latest.partial);
    if (match) {
      if (!match.heard) break;
      index += match.skip;
      i += match.heard - 1;
      continue;
    }
    if (i === added.length - 1 && partialQuantity(expected, word, latest.partial)) {
      if (!latest.partial && word.endsWith('°') && /^[cf]$/u.test(expected.slice(word.length))) index++;
      break;
    }
    // Keep the entire complexity expression while its argument is spoken.
    // A clipped "о от" must not leave the reader a dangling "n)."
    if (/^[оo]$/u.test(expected) && /^[оo]$/u.test(word) &&
        /^[oо]\([n1]\)/iu.test(text.slice(tokens(text)[index].index))) {
      if (/^(?:от|of)$/u.test(added[i + 1])) i++;
      const argument = added[i + 1];
      if (!argument) break;
      const options = generated[index + 1] === 'n' ? ['n', 'эн', 'en'] : ['1', 'единица', 'единицы', 'один', 'одного', 'one'];
      if (!options.includes(argument)) {
        if (latest.partial && i + 2 === added.length && options.some(form => form.startsWith(argument))) break;
        return;
      }
      index += 2;
      i++;
      continue;
    }
    if (word === expected) index++;
    else if (word === (added[i - 1] ?? prefix.spoken.at(-1)) && !/\d/u.test(word) && !NEGATION.test(word)) continue;
    else if (latest.partial && i === added.length - 1 && expected.startsWith(word) && !NEGATION.test(word)) break;
    else return;
  }
  return afterWords(text, index);
}

module.exports = { speechPrefix, spokenAdvance, cleanContinuation, remainingContinuation };
