const { queryTerms } = require('../knowledge/library.cjs');
const { questionWords } = require('./automatic-replies.cjs');
const { groupTranscript } = require('./transcript-groups.cjs');
const { speechWords } = require('./speech-content.cjs');
const { speechPrefix, cleanContinuation } = require('./speech-completion.cjs');
const { readTerm } = require('./speech-term.cjs');

const QUESTION_AGE = 45;
const REQUEST = /^(?:расскажите|расскажи|объясни(?:те)?|опиши(?:те)?|сравни(?:те)?|приведи(?:те)? пример|explain|describe|compare|tell me|walk me through)\s/iu;
const SECOND_PART = /^(?:(?:и )?(?:приведи(?:те)? (?:один )?примеры?|почему|зачем)|(?:and )?(?:(?:give|provide) (?:an |one )?examples?|why))$/u;
const PRIVATE_OR_QUOTED = /[@«»“”"]|https?:|(?:^|[\s,])(?:парол|секрет|токен|телефон|логин|паспорт|меня зовут|цитирую|(?:он|она|они) сказа|passw|secret|token|phone|login|my name|(?:he|she|they) said)/iu;
const VOCABULARY_BREAK = /^(?:благодаря|вместо|поэтому|между|через|потому|только|снова|хотя|пока|либо|точнее|вернее|instead|because|therefore|only|while|through|between|rather)$/iu;
const UNCERTAIN_TERM = /(?:^| )(?:я|мы|не|это|мой|или|кажется|думаю|может|вероятно|возможно|наверное|точнее|вернее|имя|прозвище|i|we|not|maybe|perhaps|probably|my|or|name)(?: |$)/iu;

function isPersonalSpeech(line) {
  return line.source === 'Me' && !line.duringVoicePlayback && !line.superseded && !!line.text && !PRIVATE_OR_QUOTED.test(line.text);
}

// Limit local work even in an all-day meeting. Exclude the current segment
// (already committed when the final ASR event arrives) and voice playback.
function recentSpeech(transcript, at, { keepBoundaries = false } = {}) {
  return transcript.slice(-64).filter(line => (keepBoundaries || !line.duringVoicePlayback) && line.at < at && line.at >= at - 600);
}

function recentQuestion(recent, at) {
  const turns = groupTranscript(recent.filter(line => !line.duringVoicePlayback && !line.superseded &&
    (line.speechEndedAt ?? line.at + (line.duration || 0)) >= at - QUESTION_AGE),
    { legacyGaps: false });
  const last = turns.findLast(turn => turn.source === 'Computer');
  if (!last) return;
  // Never reach past a later statement for a question from a different topic.
  const sentences = last.text.split(/(?<=[.!?…])\s+|\n+/u);
  const sentence = sentences.at(-1).trim();
  // “What is recursion? Give an example.” is one task even if the
  // recognizer inserted a question mark in the middle of the turn.
  const previous = sentences.at(-2)?.trim();
  if (previous && previous.length + 1 + sentence.length <= 240 &&
      SECOND_PART.test(speechWords(sentence).join(' ')) && (questionWords(previous) || REQUEST.test(previous))) {
    return previous + ' ' + sentence;
  }
  if (sentence.length > 240 || speechWords(sentence).length < 2) return;
  if (questionWords(sentence) || REQUEST.test(sentence)) return sentence;
}

function speechExamples(transcript, at, topic = '') {
  const terms = new Set(queryTerms(topic));
  const candidates = [];
  const seen = new Set();
  for (const line of recentSpeech(transcript, at).reverse()) {
    if (!isPersonalSpeech(line)) continue;
    const prefix = speechPrefix(line.text);
    if (!prefix) continue;
    const key = prefix.spoken.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    const text = line.text.slice(-180);
    const overlap = queryTerms(text).filter(term => terms.has(term)).length;
    candidates.push({ text, overlap, at: line.at });
    if (candidates.length === 16) break;
  }
  // Keep the most recent example for tone and rank the other three by topic.
  const latest = candidates.shift();
  if (!latest) return [];
  const related = candidates.sort((a, b) => b.overlap - a.overlap).slice(0, 3);
  return [...related, latest].sort((a, b) => a.at - b.at).map(item => item.text);
}

// Choose a few recurrent words and phrases, never the whole ASR dictionary.
// Count each recording segment once, even if a word repeats during a restart.
function speechVocabulary(transcript, at, topic) {
  const anchors = new Set(queryTerms(topic));
  if (!anchors.size) return;
  const candidates = new Map();
  const known = new Set(speechWords(topic));
  function remember(text, time, style = false) {
    const key = text.toLowerCase();
    const item = candidates.get(key) || { count: 0, style };
    if (item.last === time) return; // Transcript entries are sorted by capture time.
    item.last = time;
    item.text = text;
    item.count++;
    candidates.set(key, item);
  }
  for (const line of recentSpeech(transcript, at)) {
    if (!isPersonalSpeech(line) || line.text.length > 300 || /[?？]/u.test(line.text)) continue;
    if (!queryTerms(line.text).some(term => anchors.has(term))) continue;
    // Keep an introductory turn of phrase intact, including its prepositions.
    const intro = /^((?:если|по|как|проще|грубо|другими|собственно|скажу|in|to|put|as|if)(?: [\p{L}-]+){1,3}),\s/iu.exec(line.text);
    if (intro) remember(intro[1], line.at, true);
    let run = [];
    for (const token of line.text.slice(intro?.[0].length || 0).split(/\s+/u)) {
      const word = token.replace(/[,!.;:]$/u, '');
      if (!/^\p{L}[\p{L}\p{M}-]{2,28}$/u.test(word) || VOCABULARY_BREAK.test(word) ||
          known.has(word.toLowerCase()) || !queryTerms(word).length) {
        run = [];
        continue;
      }
      run = [...run.slice(-2), word];
      for (let i = 0; i < run.length; i++) remember(run.slice(i).join(' '), line.at);
      if (token !== word) run = [];
    }
  }
  const frequent = [...candidates.values()].filter(item => item.count >= 2)
    .sort((a, b) => Number(b.style) - Number(a.style) || b.count - a.count || b.text.length - a.text.length);
  const result = [];
  const used = new Set();
  for (const { text, style } of frequent) {
    if (style && result.length) continue;
    const words = speechWords(text);
    if (words.some(word => used.has(word)) || [...result, text].join(' ').length > 120) continue;
    result.push(text);
    for (const word of words) used.add(word);
    if (result.length === 5) break;
  }
  if (result.length) return result;
}

// Exact repeated definitions can answer a recall cue immediately. Never use
// the looser topic matching above for a factual answer.
function familiarTerm(recent, topic) {
  if (!topic || !/^[\p{L} ,-]+$/u.test(topic) || speechWords(topic).length < 4) return;
  const normalize = text => speechWords(text).join(' ').replace(/^(?:когда|when) /u, '');
  const description = normalize(topic);
  const matches = new Set();
  let answer;
  for (const line of recent) {
    if (!isPersonalSpeech(line) || line.text.length > 300) continue;
    const definition = /^(\p{L}[\p{L}-]*(?: \p{L}[\p{L}-]*){0,4}) (?:[—–-] (?:это )?|это |is )([\p{L} ,-]+)\.?$/iu.exec(line.text.trim());
    if (!definition || normalize(definition[2]) !== description) continue;
    const term = readTerm(topic, definition[1]);
    if (!term || questionWords(term) || UNCERTAIN_TERM.test(term)) return;
    if (answer && answer.toLowerCase() !== term.toLowerCase()) return;
    answer = term;
    matches.add(line.at);
  }
  if (matches.size >= 2) return answer;
}

// Only reuse a phrase after two independent, agreeing uses. Do not guess
// dates, amounts, links, or a new answer to somebody else's question.
function familiarContinuation(recent, prefix) {
  if (prefix.spoken.length < 4 || /[.!?。！？]$/u.test(prefix.text.trim()) || queryTerms(prefix.text).length < 2) return;
  const matches = new Set();
  let ending, key;
  for (const line of recent) {
    if (!isPersonalSpeech(line)) continue;
    const phrase = speechWords(line.text.replaceAll(/[Ёё]/gu, 'е'));
    if (!prefix.spoken.every((word, i) => phrase[i] === word)) continue;
    // Explicit corrections have stricter matching rules in repair-memory.
    if (/(?:^| )(?:точнее|вернее|поправлюсь|more precisely|more accurately|let me correct that)(?: |$)/u.test(phrase.join(' '))) return;
    const candidate = cleanContinuation(prefix, line.text);
    const tokens = speechWords(candidate);
    if (tokens.length < 2 || /[\p{N}@:/]|https?\b|\.\w{2,}\b/iu.test(candidate)) return;
    const normalized = tokens.join(' ');
    if (key && key !== normalized) return;
    key = normalized;
    ending = candidate;
    matches.add(line.at);
  }
  if (matches.size >= 2) return ending;
}

module.exports = { isPersonalSpeech, recentSpeech, recentQuestion, speechExamples, speechVocabulary, familiarTerm, familiarContinuation };
