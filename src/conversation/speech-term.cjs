const { speechWords, isFillerWord } = require('./speech-content.cjs');

// Require both a description and an explicit recall cue in the speaker's own words.
const LOOKUP = /(?:^|[\s,….!—-])(?:как (?:это|он[ао]?) называется|как называется (?:этот|этот самый) (?:термин|метод)|(?:я )?забыл[аи]?[, ]+(?:термин|название|слово|как (?:это )?называется)|what(?:['’]s| is) (?:this|that) called|i forgot the (?:term|name|word))[\s.…?!]*$/iu;
function standaloneTermCue(text) {
  return LOOKUP.exec(text.trim())?.index === 0;
}

function termDescription(text) {
  const cue = LOOKUP.exec(text);
  if (!cue) return;
  const topic = text.slice(0, cue.index).replace(/[\s.,…—-]*(?:это,? )?как (?:его|её|там)[\s.,…—-]*$/iu, '').trim().replace(/[\s.,…—-]+$/u, '');
  const words = speechWords(topic).filter(word => !isFillerWord(word));
  if (words.length < 4 || topic.length > 300 || /[?«»"“”]/u.test(topic) ||
      /(?:^| )(?:он сказал|спросил|вчера|в прошлый раз|это самое|last time|yesterday)(?: |$)/u.test(words.join(' '))) return '';
  return topic;
}

function readTerm(topic, output) {
  if (typeof output !== 'string') return '';
  const term = output.trim().replace(/^[*«"‘“]+|[*»”"’.!]+$/gu, '');
  if (!term || /^(?:none\b|это |называется |возможно |не знаю|it is |this is |maybe |the term )/iu.test(term) ||
      !/^\p{L}[\p{L}\p{M} -]{1,54}$/u.test(term) ||
      term.split(/\s+/u).length > 5 || /(?:^| )(?:или|or)(?: |$)/iu.test(term)) return '';
  if (/[а-яё]/iu.test(topic) !== /[а-яё]/iu.test(term) && !/^[A-Z]{2,8}$/u.test(term)) return '';
  return term;
}
module.exports = { termDescription, standaloneTermCue, readTerm };
