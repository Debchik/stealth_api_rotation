const { questionWords } = require('./automatic-replies.cjs');
const { speechWords, QUESTION_END, expectsContinuation } = require('./speech-content.cjs');
const { words: alignedWords } = require('./speech-alignment.cjs');
const { spokenAdvance, remainingContinuation } = require('./speech-completion.cjs');

// ASR often omits punctuation. Don't turn reported speech or the speaker's
// own revision into a new factual assertion.
const NON_ASSERTION = /(?:^| )(?:если|допустим|предположим|разве|ли|сказал[аи]?|говорят|цитирую|по моему|мне кажется|if|suppose|said|says|according to|i think)(?: |$)/u;
const REVISION = /(?:^| )(?:точнее|вернее|поправлюсь|оговорил(?:ся|ась)|я имела? в виду|more precisely|or rather|i mean|let me correct that)(?: |$)/u;
const CUE = /^(?:(?:ой нет|ой|нет|oops|sorry) )?(?:точнее|вернее|поправлюсь|(?:я )?оговорил(?:ся|ась)|я имела? в виду|more precisely|or rather|i mean|let me correct that)(?= |$)/u;

// Keep punctuation in the assertion (especially a question mark) when
// recognition puts an empty correction cue in its own sentence.
function beforeRepairCue(text) {
  const tail = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].slice(-5);
  for (const [i, token] of tail.entries()) {
    const words = tail.slice(i).map(part => part[0].toLowerCase()).join(' ');
    if (CUE.exec(words)?.[0] === words) return text.slice(0, token.index).replace(/[\s,…—–]+$/u, '');
  }
}

function repairClaim(text) {
  const last = text.trim().split(/(?<=[.!?…])\s+|\n+/u).at(-1);
  if (!last || /["«»“”„]/u.test(last) || QUESTION_END.test(last) || questionWords(last)) return;
  const claim = alignedWords(last).join(' ').replace(/ ли ?фо$/u, ' lifo').replace(/ фи ?фо$/u, ' fifo');
  if (!NON_ASSERTION.test(claim) && !REVISION.test(claim)) return claim;
}

// ASR can also put a period after an unfinished connector.
function finishedStatement(text, spoken) {
  return /(?:[^.]\.|[!。！])$/u.test(text.trimEnd()) && !expectsContinuation(text, spoken) &&
    !/^(?:это|что|то|бы|как|например|is|that|to|would|are|means|a)$/u.test(spoken.at(-1));
}

// Only shortcut narrow, unqualified claims. Match both notation and what
// recognizers produce when the speaker pronounces the complexity aloud.
function localRepair(claim) {
  if (!claim) return;
  // These homophones are only meaningful inside a data-structure assertion.
  const order = claim.replace(/ (?:фифа|fifa)$/u, ' fifo').replace(/ (?:лифа|lifa)$/u, ' lifo');
  if (/^стек (?:это |работает по принципу |использует )?fifo$/u.test(order)) {
    return 'Точнее, LIFO. Последний вошёл, первый вышел.';
  }
  if (/^(?:обычная )?очередь (?:это |работает по принципу |использует )?lifo$/u.test(order)) {
    return 'Точнее, FIFO. Первый вошёл, первый вышел.';
  }
  if (/^(?:a |the )?stack (?:is|uses) fifo$/u.test(claim)) return 'More precisely, LIFO. Last in, first out.';
  if (/^(?:a |the )?queue (?:is|uses) lifo$/u.test(claim)) return 'More precisely, FIFO. First in, first out.';
  const ru = claim.replace(/^ну /u, '').replace(/х[еэи]ш ?таблице/u, 'хештаблице')
    .replace(/ (?:выполняется|работает|занимает) /u, ' ')
    .replace(/ (?:за )?(?:[oо] ?(?:от )?(?:1|единиц[аы]|один|одного)|константное время|постоянное время)$/u, ' o1');
  if (/^(?:поиск(?: по ключу)? в хештаблице|в хештаблице поиск) всегда o1$/u.test(ru)) {
    return 'Точнее, в среднем. В худшем случае из-за коллизий — O(n).';
  }
  if (/^(?:a )?(?:hash ?table (?:lookup|search)|lookup in a hash ?table) (?:is always|always takes) (?:o ?(?:1|of one|one)|constant time)$/u.test(claim)) {
    return 'More precisely, on average. Collisions can make it O(n).';
  }
}

const MARKER = /^FIX\s*[:：]\s*/iu;
const INTRO = /^(?:точнее|вернее|more precisely|more accurately)(?=[\s,.—:!]|$)[\s,.—:!]*/iu;
const MAX_REPAIR = 90;

// A speaker may skip the suggested introduction, say a different one,
// or have already said it by the time the request starts.
function remainingRepair(prefix, latest, full) {
  let added = spokenAdvance(prefix, latest);
  if (!added) return;
  const detail = full.replace(INTRO, '');
  if (latest.partial && /^(?:(?:ой|нет|oops|sorry)(?: (?:верн?[ие]?|точн?е?))?|верн?[ие]?|точн?е?)$/u.test(added.join(' '))) return detail;
  const cue = CUE.exec(added.join(' '));
  if (cue) added = added.slice(cue[0].split(' ').length);
  if (/^(?:FIFO|LIFO)\b/u.test(detail) && added.length) {
    const first = added.join(' ');
    if (latest.partial && ((detail.startsWith('LIFO') && /^ли(?: ?ф)?$/u.test(first)) ||
        (detail.startsWith('FIFO') && /^фи(?: ?ф)?$/u.test(first)))) return detail;
    added = first.replace(/^(?:ли ?ф[оа]|lifa)(?= |$)/u, 'lifo').replace(/^(?:фи ?ф[оа]|fifa)(?= |$)/u, 'fifo').split(' ');
  }
  if (cue || prefix.cue) return remainingContinuation(prefix, latest, detail, added);
  const remaining = remainingContinuation(prefix, latest, full, added);
  if (remaining !== undefined || !added.length || detail === full) return remaining;
  return remainingContinuation(prefix, latest, detail, added);
}

function usableSentence(sentence) {
  const words = speechWords(sentence);
  if (!words.length || /[?？]|[:…,—-]$/u.test(sentence) || expectsContinuation(sentence, words) ||
      /^(?:от|по|при|из|к|до|что|это|чем|of|to|at|from|than|is|depends|on)$/u.test(words.at(-1))) return false;
  if (/^(?:none\b|fix:|вы ошиблись|это неверно|you are wrong)/iu.test(sentence)) return false;
  let depth = 0;
  for (const char of sentence) {
    if (char === '(') depth++;
    if (char === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

// If only the last word changes, say just that word. Preserve conditions,
// negations and units when the proposed change has a different structure.
function trimRepeatedSubject(claim, sentence, detail) {
  const original = claim.split(' ');
  const replacement = [...detail.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  if (original.length < 3 || original.length !== replacement.length || /(?:^| )(?:не|нет|not|never) |\p{N}/u.test(claim) ||
      !replacement.slice(0, -1).every((part, i) => original[i] === part[0].toLowerCase())) return sentence;
  const last = detail.slice(replacement.at(-1).index);
  if (!/^\p{L}+[.!]?$/u.test(last) || !usableSentence(last)) return sentence;
  return sentence.slice(0, sentence.length - detail.length) + last;
}

// Undefined means an ordinary continuation. A repair must be readable as
// spoken, even if the stream ends early. Never flash the tag or half a fact.
function readRepair(claim, output, streaming) {
  if (typeof output !== 'string') return;
  const raw = output.trim().replace(/^[\s…«“"`*#>]+|[»”"`*]+$/gu, '');
  if (raw === 'FIX') return '';
  if (!MARKER.test(raw) && !INTRO.test(raw)) return;
  if (!claim) return '';
  const body = raw.replace(MARKER, '').replace(/^[\s«“"`*]+/u, '').split(/\r?\n/u)[0].trim();
  const sentences = body.replace(/\s+/gu, ' ').split(/(?<=[.!。！])\s+/u).slice(0, 2);
  // The token after a dot can be the fractional part of a number.
  if (streaming && (!/[.!。！]$/u.test(sentences.at(-1)) || /\d\.$/u.test(sentences.at(-1)))) sentences.pop();
  // Drop a long second sentence whole. Truncating a qualifier can reverse
  // the meaning, especially with formulas, conditions and negations.
  if (!sentences.length || sentences[0].length > MAX_REPAIR) return '';
  if (sentences.length === 2 && (sentences.join(' ').length > MAX_REPAIR || !usableSentence(sentences[1]))) sentences.pop();
  const detail = sentences[0].replace(INTRO, '');
  if (!usableSentence(detail)) return '';
  const words = alignedWords(detail).join(' ');
  if (!words || (' ' + claim + ' ').includes(' ' + words + ' ')) return '';
  sentences[0] = trimRepeatedSubject(claim, sentences[0], detail);
  const text = sentences.join(' ');
  if (/^(?:точнее|вернее)/iu.test(text) && !/[а-яё]/iu.test(claim)) return '';
  if (/^more (?:precisely|accurately)/iu.test(text) && /[а-яё]/iu.test(claim)) return '';
  return text;
}

module.exports = { beforeRepairCue, repairClaim, finishedStatement, localRepair, readRepair, remainingRepair };
