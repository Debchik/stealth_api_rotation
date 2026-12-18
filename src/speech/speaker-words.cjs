// GigaAM CTC returns token start times. Reject inconsistent alignments instead
// of risking a missing or duplicated word in the transcript.
function timedWords({ text, tokens, timestamps }, duration) {
  if (!Array.isArray(tokens) || !tokens.length || timestamps?.length !== tokens.length) return;
  const words = [];
  let word;
  for (let i = 0; i < tokens.length; i++) {
    if (typeof tokens[i] !== 'string') return;
    const token = tokens[i].replaceAll('▁', ' ');
    const start = timestamps[i];
    if (!Number.isFinite(start) || start < 0 || start >= duration || (i && start < timestamps[i - 1])) return;
    if (/^\s/u.test(token)) word = null;
    if (!token.trim()) continue;
    if (!word) {
      word = { text: '', start };
      words.push(word);
    }
    word.text += token.trim();
    word.end = Math.min(duration, timestamps[i + 1] ?? start + 0.04, start + 0.2);
  }
  if (words.some(w => w.end <= w.start) || words.map(w => w.text).join(' ') !== text.trim()) return;
  return words;
}

function majoritySpeaker(start, end, turns) {
  const totals = new Map();
  for (const turn of turns) {
    if (turn.start >= end) break;
    if (turn.end <= start || !Number.isInteger(turn.speaker)) continue;
    const overlap = Math.min(end, turn.end) - Math.max(start, turn.start);
    const total = (totals.get(turn.speaker) || 0) + overlap;
    if (total > (end - start) / 2 + 1e-6) return turn.speaker;
    totals.set(turn.speaker, total);
  }
}

function splitAtWords(result, parts) {
  const turns = parts.map(({ offset, duration, speaker }) => ({ start: offset, end: offset + duration, speaker }));
  const groups = [];
  for (const word of result.words || []) {
    const speaker = majoritySpeaker(word.start, word.end, turns);
    const last = groups.at(-1);
    if (last && last.speaker === speaker) {
      last.text += ' ' + word.text;
      last.duration = word.end - last.offset;
    } else {
      groups.push({ text: word.text, offset: word.start, duration: word.end - word.start, speaker });
    }
  }
  return groups.some(group => group.speaker) ? groups : [{ text: result.text, offset: 0 }];
}

module.exports = { timedWords, splitAtWords, majoritySpeaker };
