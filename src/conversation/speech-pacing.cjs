const { speechWords, isFillerWord } = require('./speech-content.cjs');

const FILLER = /(?:^|[\s,…—-])(?:э+м*|м{2,}|ну|u+h+|u+m+|h+m+|erm+)[\s,…—.]*$/iu;
const TRIM = /[\s,…—-]+$/u;

// Use the capture clock. A slow recognizer or network must not count as a
// hesitation. Only compare previews from the same microphone segment.
function speechPacing(text, item, previous) {
  const tokens = speechWords(text);
  const last = tokens.at(-1);
  const repeat = tokens.length >= 3 && last === tokens.at(-2) &&
    last.length > 1 && !/^(?:не|нет|ни|да|no|not|never|\p{N}+)$/u.test(last);
  const filler = FILLER.exec(text);
  const count = tokens.filter(word => !isFillerWord(word)).length;
  const end = item.speechEndedAt;
  const prior = previous?.at === item.at ? previous.pace : undefined;
  const same = prior && prior.count === count;
  const changedAt = same ? prior.changedAt : end;
  const seconds = end - prior?.changedAt;
  const elapsed = prior?.changedAt - item.at;
  const slowing = count >= 3 && elapsed > 0 && prior.count >= 3 &&
    count >= prior.count && count <= prior.count + 1 &&
    seconds >= Math.max(0.75, 1.8 * elapsed / prior.count);
  // A single repeated preview after a pause must not create another request.
  const stuck = !!(repeat || filler || slowing || (same && prior.stuck));
  const content = filler ? text.slice(0, filler.index) : repeat ? text.replace(/[\p{L}\p{M}]+[\s,…—.]*$/u, '') : text;
  return { count, changedAt, stuck, content: stuck ? content.replace(TRIM, '') : text };
}

module.exports = { speechPacing };
