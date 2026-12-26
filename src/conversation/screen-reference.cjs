const { transcriptKey } = require('./transcript-groups.cjs');

// The recognizer and screen sampler both use wall-clock seconds. A diarized
// group can carry word offsets relative to the original, unsplit recording.
const wordsOf = text => String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const previous = /^(?:предыдущ(?:ий|ая|ее|ие|ем|ей|его|ую|их|ему|им|ими)|прошл(?:ый|ой|ом|ую)|previous|earlier)$/u;
const directions = new Map([
  ['слева', 'left'], ['справа', 'right'], ['сверху', 'top'], ['снизу', 'bottom'],
  ['left', 'left'], ['right', 'right'], ['above', 'top'], ['below', 'bottom'],
]);
const pointing = new Set(['здесь', 'тут', 'там', 'сюда', 'отсюда', 'here', 'there']);
const screen = new Set(['экране', 'экрана', 'экран', 'screen', 'курсор', 'курсором', 'cursor', 'выделено', 'highlighted']);

function screenReference({ text, at, duration, speechEndedAt, duringVoicePlayback }, timing = {}) {
  if (!Number.isFinite(at) || duringVoicePlayback) return;
  const tokens = wordsOf(text);
  let index = -1, fallback = -1, side, prior = false;
  for (const [i, token] of tokens.entries()) {
    if (pointing.has(token) || (tokens[i - 1] === 'вот' && /^эт(?:о|а|от|и|у|ом|ой|им|их|ого)$/u.test(token))
      || (['this', 'that'].includes(token) && ['one', 'line', 'part', 'code'].includes(tokens[i + 1]))) index = i;
    if (directions.has(token) && (!['right', 'left'].includes(token) || ['the', 'on', 'at', 'top', 'bottom'].includes(tokens[i - 1]))) {
      side = directions.get(token);
      fallback = i;
    }
    if (previous.test(token)) {
      prior = true;
      fallback = i;
    }
    if (screen.has(token)) fallback = i;
  }
  if (index < 0) index = fallback;
  if (index < 0) return;
  const cue = tokens[index];
  const span = Math.min(Number.isFinite(duration) ? duration : Infinity,
    Number.isFinite(speechEndedAt) ? speechEndedAt - at : Infinity);
  const reference = { cue, side, previous: prior, at, estimated: false };
  if (!Number.isFinite(span) || span <= 0) return { ...reference, estimated: true };
  const offset = timing.offset || 0;
  const candidates = (timing.words || []).filter(word => word.start >= offset && word.start - offset < span &&
    wordsOf(word.text).includes(cue));
  const occurrences = tokens.filter(token => token === cue).length;
  if (candidates.length === occurrences) {
    const ordinal = tokens.slice(0, index).filter(token => token === cue).length;
    reference.at += candidates[ordinal].start - offset;
  } else {
    reference.at += span * (index + 0.5) / tokens.length;
    reference.estimated = true;
  }
  return reference;
}

// A cue refines a match. Without one use the middle of the last utterance,
// before the typical window change at the end of a question.
function questionReference({ session, request, kind, transcriptEntry, autoReplyEnd, submittedAt }, timings) {
  const typed = kind === 'assist' && String(request.text || '').trim() && !transcriptEntry;
  if (typed) {
    const hint = screenReference({ text: request.text, at: submittedAt });
    return { ...hint, at: submittedAt, estimated: false, typed: true, query:request.text };
  }
  const lines = session.transcript;
  const selected = transcriptEntry && new Set(request.transcriptEntries || [transcriptEntry]);
  const sent = new Set(session.sentTranscriptKeys);
  const end = autoReplyEnd || transcriptEntry;
  const last = end ? lines.findLastIndex(line => transcriptKey(line) === end) : lines.length - 1;
  let latest, anchor;
  const fragments = [];
  for (let i = last; i >= 0; i--) {
    const line = lines[i];
    if (selected ? !selected.has(transcriptKey(line)) : sent.has(transcriptKey(line)) || line.duringVoicePlayback) continue;
    if (latest && (line.source !== latest.source || line.speaker !== latest.speaker ||
        latest.at - line.at > (line.duration || 0) + 2.5)) break;
    latest ||= line;
    if (fragments.length < 5) fragments.unshift(line.text);
    const hint = timings.get(line) || screenReference(line);
    if (hint) {
      anchor = { ...hint, entry:transcriptKey(line) };
      break;
    }
  }
  if (!latest) return end ? undefined : { at: submittedAt, typed: true };
  const query = fragments.join(' ').slice(-900);
  if (anchor) return { ...anchor, query };
  const duration = Number.isFinite(latest.speechEndedAt) ? latest.speechEndedAt - latest.at : latest.duration;
  return { query, entry: transcriptKey(latest), at: latest.at + Math.max(0, duration || 0) / 2, estimated: true };
}

module.exports = { screenReference, questionReference };
