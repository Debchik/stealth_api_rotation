const { queryTerms } = require('../knowledge/library.cjs');
const { isPersonalSpeech } = require('./speech-context.cjs');
const { repairClaim } = require('./speech-repair.cjs');
const { expectsContinuation, speechWords } = require('./speech-content.cjs');

const sentences = text => text.trim().split(/(?<=[.!?…])\s+|\n+/u).filter(Boolean);
const normalize = text => speechWords(text).join(' ').replaceAll('ё', 'е');
const SUMMARY = /(?:^| )(?:итак|таким образом|следовательно|подводя итог|в итоге|из этого следует|поэтому|значит|в результате|резюмируя|если коротко|короче говоря|to sum up|in summary|in short|in conclusion|therefore|thus|hence|so in short)(?: |$)/u;
const EXAMPLE = /(?:^| )(?:например|пример(?:ы|а|ов|ом|е|у|ами)?|скажем|в качестве иллюстрации|взять хотя бы|допустим|for instance|examples?|such as|consider|say)(?: |$)/u;
const REASON = /(?:^| )(?:потому|поскольку|оттого|поэтому|так как|за счет|из за|дело в том|чтобы|причин[а-я]*|because|since|due to|as a result|so that|in order to|reason)(?: |$)/u;
const CONTRAST = /(?:^| )(?:а|но|тогда как|в отличие|вместо|разниц[а-я]*|отлич[а-я]*|наоборот|зато|unlike|whereas|while|but|instead|differ[s]?|difference|in contrast)(?: |$)/u;

function conclusionCue(text) {
  const cue = normalize(text).replace(/ (?:что|that)$/u, '');
  return SUMMARY.exec(cue)?.[0] === cue;
}

// Only the latest uninterrupted mic turn counts. A Computer entry is a
// boundary even when the caller has opted out of sharing the question.
function preceding(recent, at) {
  const prior = [];
  for (let i = recent.length - 1; i >= 0 && prior.length < 3; i--) {
    const line = recent[i];
    if (!isPersonalSpeech(line) ||
        line.text.length > 360 || (prior.length && line.speaker !== recent[i + 1].speaker)) break;
    const end = line.speechEndedAt ?? line.at + (line.duration || 0);
    if (!Number.isFinite(at - end) || at - end > 4 || at - end < -0.25) break;
    prior.unshift(line.text);
    at = line.at;
  }
  return prior;
}

const UNSURE = /(?:^| )(?:может|возможно|наверное|иногда|только|сейчас|раньше|теперь|я|мы|мой|наш|либо|или|might|could|sometimes|maybe|perhaps|only|now|before|i|we|my|our|or)(?: |$)/u;
function assertion(text) {
  if (text.length > 180 || !/^[\p{L}\p{M} ,–—-]+[.!]?$/u.test(text)) return;
  const claim = repairClaim(text)?.replaceAll('ё', 'е');
  if (!claim || claim.split(' ').length < 3 || UNSURE.test(claim) || expectsContinuation(text)) return;
  return claim;
}

// Keep the original assertion as evidence of what was said, not of which
// version is true. Do not infer conflicts from merely similar vocabulary.
function opposite(a, b) {
  const positive = claim => claim.replace(/ никогда не /u, ' всегда ').replace(/ never /u, ' always ')
    .replace(/ (?:не|(?:do )?not) /u, ' ').replace(/ lifo$/u, ' fifo').replace(/ false$/u, ' true');
  if (a === b || positive(a) !== positive(b)) return false;
  const changes = claim => claim.match(/(?:^| )(?:не|never|not|false|lifo)(?= |$)/gu)?.length || 0;
  return changes(a) + changes(b) === 1;
}

// A requested example belongs to the current topic. Do not use a previous
// question to fill gaps in an unrelated answer just because it is recent.
function missingPart(question, answer) {
  const ask = normalize(question);
  if (/(?:^| )(?:без|не|необязательно|или|without|no|not|or)(?: |$)/u.test(ask)) return;
  const example = /(?:^| )(?:пример(?:ы|а|ов|ом|е)?|examples?|illustrate)(?: |$)/u.test(ask);
  const reason = /(?:^| )(?:почему|зачем|причин[а-я]*|why|reason)(?: |$)/u.test(ask);
  const contrast = /(?:^| )(?:разниц[а-я]*|отлич[а-я]*|сравни[а-я]*|compare|differ[s]?|differences?)(?: |$)/u.test(ask);
  if (!example && !reason && !contrast) return;
  const terms = new Set(queryTerms(answer));
  const shared = queryTerms(ask.replace(/([а-я]{4,})(?:ом|ем)(?= |$)/gu, '$1'))
    .filter(term => !/^(?:пример|привед|отлич|разниц|межд|объясн|нуж|расскаж|example|explain|give|compare|differ)/u.test(term))
    .filter(term => terms.has(term)).length;
  if (!shared) return;
  // A single comparison or "why" question is often answered implicitly.
  // Request another clause only when a distinct first part is identifiable.
  if (contrast && !CONTRAST.test(answer) && shared === 1 && (example || reason)) return 'contrast';
  if (reason && !REASON.test(answer) && (contrast || /(?:^| )(?:и почему|и зачем|and why|объясни[а-я]* почему|explain why)(?: |$)/u.test(ask))) return 'reason';
  if (example && !EXAMPLE.test(answer)) return 'example';
}

function speechDirection({ phrase, question, recent = [], closed = false, at }) {
  const current = sentences(phrase.slice(-600));
  const last = current.at(-1);
  if (!last || !repairClaim(last)) return;
  const prior = preceding(recent, at);
  const earlier = [...prior.flatMap(sentences), ...current.slice(0, -1)].slice(-3);
  const latest = assertion(last);
  if (latest) {
    for (const previous of earlier.slice().reverse()) {
      const claim = assertion(previous);
      if (!claim) break;
      if (claim === latest) break;
      if (opposite(claim, latest)) return { kind: 'contradiction', previous };
    }
  }

  const words = normalize(last);
  const previous = earlier.at(-1);
  const canContinue = previous && previous.length <= 180 && repairClaim(previous) && speechWords(previous).length >= 3;
  const result = kind => current.length === 1 && canContinue ? { kind, previous } : { kind };
  if (conclusionCue(last)) return canContinue ? result('conclusion') : undefined;
  const cue = SUMMARY.exec(words);
  if (cue && /^(?:что|that)?$/u.test(words.slice(cue.index + cue[0].length)) &&
      words.slice(0, cue.index).split(' ').length >= 4 && /[,;:—–]/u.test(last)) return { kind: 'conclusion' };
  if (!closed || expectsContinuation(last) || words.split(' ').length < 3) return;
  const answer = normalize([...earlier, last].join(' '));
  if (SUMMARY.test(answer)) return;
  const missing = question && missingPart(question, answer);
  if (missing) return result(missing);

  // Only the second sentence of a developed explanation can trigger an
  // implicit wrap-up. Reading the hint must not generate another wrap-up.
  if (!canContinue || earlier.length !== 1 || answer.split(' ').length < 14 ||
      !(REASON.test(words) || CONTRAST.test(words)) || EXAMPLE.test(words)) return;
  const first = new Set(queryTerms(previous));
  if (queryTerms(last).some(term => first.has(term))) return result('conclusion');
}

module.exports = { speechDirection, conclusionCue };
