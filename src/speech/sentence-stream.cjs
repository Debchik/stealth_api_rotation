const { answerSpeechText, jsonBlockSize } = require('../shared/answer-voice.js');

const abbreviation = /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|sr|jr|st|no|vs|approx|fig|e\.g|i\.e|см|г|гг|ул|им|напр|рис|стр|т|п|пр|проф|акад|т\.\s?е|т\.\s?к|т\.\s?н|т\.\s?о)\.$/iu;

const optionalStop = /(?:^|\s)(?:др|руб|тыс|млн|мин|сек|т\.\s?[дп])\.$/iu;
function joined(sentence, following, done) {
  if (/\d\s+г\.$/iu.test(sentence)) return following ? /^\p{Ll}/u.test(following) : !done;
  if (optionalStop.test(sentence)) return following ? /^\p{Ll}/u.test(following) : !done;
  if (/^\s*\d+\.$/.test(sentence) || abbreviation.test(sentence)) return true;
  if (!/(?:^|\s)\p{Lu}\.$/u.test(sentence) ||
      /(?:вариант|ответ|пункт|option|choice|plan|point)\s+\p{Lu}\.$/iu.test(sentence)) return false;
  return following ? /^\p{Lu}/u.test(following) : !done;
}

// Mask inline code before testing sentence punctuation. A delimiter and its
// matching run of backticks may arrive in different provider chunks.
function inlineMark(text) {
  let open;
  for (const token of text.matchAll(/`+/g)) {
    if (!open) open = token;
    else if (open[0].length === token[0].length) open = undefined;
  }
  return open?.index ?? text.length;
}

function createSentenceStream(enqueue, limit = Infinity, eagerFirst = false) {
  let buffer = '', fence = '', skipUntil, prefix = '', spoken = 0;
  function flush(raw) {
    if (spoken >= limit) return;
    const text = answerSpeechText({ role: 'assistant', text: raw });
    if (/[\p{L}\p{N}\p{S}]/u.test(text)) { spoken++; enqueue(text); }
  }
  return function append(chunk, done = false) {
    if (spoken >= limit) return;
    buffer += chunk;
    while (buffer && spoken < limit) {
      if (fence || skipUntil) {
        const match = skipUntil ? skipUntil.exec(buffer) : buffer.match(/^(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})[ \t]*(?=\r?\n)/m);
        if (!match) break;
        buffer = buffer.slice(match.index + match[0].length);
        if (fence && !match[1].startsWith(fence)) continue;
        fence = '';
        skipUntil = undefined;
        buffer = prefix + buffer;
        prefix = '';
        continue;
      }
      let marker;
      for (const token of buffer.matchAll(/^(?: {0,3}>[ \t]?)* {0,3}(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})|<(?:choices|followups)>|^ {0,3}(\{\s*"[^"\n]+"\s*:|\[\s*[{"])|<(code|pre)\b[^>]*>|^(?: {0,3}>[ \t]?)*( {4}|\t)/gim)) {
        if (token[1] || inlineMark(buffer.slice(0, token.index)) === token.index) {
          marker = token;
          break;
        }
      }
      if (marker?.[1] && !done && marker.index + marker[0].length === buffer.length) break;
      const prose = marker ? buffer.slice(0, marker.index) : buffer;
      const visible = prose.slice(0, inlineMark(prose)).replace(/(`+)[\s\S]*?\1(?!`)/g, part => ' '.repeat(part.length));
      let end = 0;
      for (const match of visible.matchAll(/[.!?…。！？]+[»”"')*_]*(?=\s)/gu)) {
        const next = match.index + match[0].length;
        const sentence = visible.slice(end, next);
        if (!visible.slice(next).match(/^[ \t]*\r?\n/) && joined(sentence, visible.slice(next).trimStart(), done || !!marker)) continue;
        flush(prose.slice(end, next));
        end = next;
      }
      if (!marker) {
        buffer = prose.slice(end);
        // A strong stop in plain prose needs no lookahead. Periods still
        // need a separator to disambiguate abbreviations and decimals.
        if (eagerFirst && !spoken && /^[\p{L}\p{M}\p{N}\s,–—-]+[!?。！？]$/u.test(buffer)) {
          flush(buffer);
          buffer = '';
        }
        if (done) { flush(buffer.slice(0, inlineMark(buffer))); buffer = ''; }
        break;
      }
      // Inline HTML belongs to the surrounding sentence. Keep its left half
      // until the closing tag arrives, including when tags span many chunks.
      if (marker[3]) prefix = prose.slice(end).trimEnd() + ' ';
      else flush(prose.slice(end, inlineMark(prose)));
      if (marker[2]) {
        buffer = buffer.slice(marker.index);
        const size = jsonBlockSize(buffer);
        if (!size) break;
        buffer = buffer.slice(size);
        continue;
      }
      fence = marker[1] || '';
      if (marker[3]) skipUntil = marker[3].toLowerCase() === 'code' ? /<\/code\s*>/i : /<\/pre\s*>/i;
      else if (marker[4]) skipUntil = /\n/;
      else if (!fence) skipUntil = /<\/(?:choices|followups)>/i;
      buffer = buffer.slice(marker.index + marker[0].length);
    }
    if (done && prefix) { flush(prefix); prefix = ''; }
    if (spoken >= limit) buffer = '';
  };
}

module.exports = { createSentenceStream };
