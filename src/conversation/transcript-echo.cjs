// Keep decimal points and negative contractions intact. Dropping punctuation
// would let word joining turn 1.5 into 15 or let fuzzy matching skip the t in can't.
function words(text) {
  const normalized = text.toLowerCase().replaceAll('ё', 'е').replaceAll('’', "'")
    .replaceAll(/(?<=\p{N}),(?=\p{N})/gu, '.');
  return normalized.match(/\p{N}+(?:\.\p{N}+)+|[\p{L}\p{M}\p{N}]+(?:'t\b)?/gu) || [];
}

const raw = entry => entry.originalText ?? entry.text;
const end = entry => entry.at + entry.duration;
const timed = entry => Number.isFinite(entry.at) && Number.isFinite(entry.duration) && entry.duration > 0;

function overlaps(a, b) {
  // Ignore incidental overlap from pre-roll at a turn boundary.
  return Math.min(end(a), end(b)) - Math.max(a.at, b.at) > 0.25;
}

// ASR sometimes joins or splits words. Compare only whole words at both edges.
function sameSpelling(phrase, playback) {
  let first = 0, text = '';
  for (const word of playback) {
    text += word;
    while (text.length > phrase.length) text = text.slice(playback[first++].length);
    if (text === phrase) return true;
  }
  return false;
}

// A change of number or polarity can be a correction from the local speaker.
const protectedWord = word => /\p{N}|n't$|^(?:не|нет|ни|без|no|not|never|cannot)$/u.test(word);

function matchesPlayback(mic, playback) {
  // Word edit distance to a contiguous part of playback. Both ends of the
  // microphone phrase must match so we don't swallow a preceding/following reply.
  const budget = Math.floor(mic.length / 6);
  if (!budget || mic.length > playback.length + budget) return false;
  const fixed = playback.map(protectedWord);
  let previous = [Infinity, ...playback.map(word => word === mic[0] ? 0 : Infinity)];
  for (let i = 1; i < mic.length; i++) {
    const row = [Infinity];
    const canSkip = !protectedWord(mic[i]) && i < mic.length - 1;
    for (let j = 0; j < playback.length; j++) {
      const substitute = canSkip && !fixed[j] ? previous[j] + 1 : Infinity;
      row.push(Math.min(
        mic[i] === playback[j] ? previous[j] : substitute,
        canSkip ? previous[j + 1] + 1 : Infinity,
        fixed[j] ? Infinity : row[j] + 1,
      ));
    }
    if (!row.some(cost => cost <= budget)) return false;
    previous = row;
  }
  return true;
}

function isEcho(mic, playback) {
  let covered = 0, cursor = mic.at;
  for (const line of playback) {
    covered += Math.max(0, Math.min(end(mic), end(line)) - Math.max(cursor, line.at));
    cursor = Math.max(cursor, end(line));
  }
  if (covered < mic.duration * 0.8) return false;
  const phrase = words(raw(mic));
  const spelling = phrase.join('');
  // Short acknowledgements can genuinely be spoken by both participants.
  if (phrase.length < 3 || spelling.length < 12) return false;
  const reference = playback.flatMap(line => words(raw(line)));
  return sameSpelling(spelling, reference) || matchesPlayback(phrase, reference);
}

// A single segment can contain both a playback question and the local reply.
// Trim only verbatim sentences at a playback boundary, leaving a margin for
// device delay. Reapply the dictionary to the remaining original speech.
function trimEcho(entry, playback, setText) {
  const text = raw(entry);
  const reference = playback.map(line => words(raw(line)).join(' '));
  const finish = end(entry);
  for (const { index } of text.matchAll(/(?<=[.!?…])\s+/gu)) {
    const before = text.slice(0, index);
    const after = text.slice(index).trimStart();
    const prefix = words(before);
    const suffix = words(after);
    for (const [i, line] of playback.entries()) {
      if (prefix.length >= 5 && end(line) < finish - 0.75 &&
          (' ' + reference.slice(0, i + 1).join(' ')).endsWith(' ' + prefix.join(' '))) {
        entry.at = end(line);
        entry.duration = finish - entry.at;
        setText(entry, after);
        return;
      }
      if (suffix.length >= 5 && line.at > entry.at + 0.75 &&
          (reference.slice(i).join(' ') + ' ').startsWith(suffix.join(' ') + ' ')) {
        entry.duration = line.at - entry.at;
        if (Number.isFinite(entry.speechEndedAt)) entry.speechEndedAt = Math.min(entry.speechEndedAt, line.at);
        setText(entry, before);
        return;
      }
    }
  }
}

function suppressTranscriptEcho(session, entry, setText) {
  if (!timed(entry) || !['Computer', 'Me'].includes(entry.source)) return false;
  const { transcript } = session;
  const computer = entry.source === 'Computer';
  const microphones = computer
    ? transcript.filter(line => line.source === 'Me' && timed(line) && overlaps(line, entry))
    : [entry];
  let replaced = false;
  for (const mic of microphones) {
    const playback = transcript.filter(line => line.source === 'Computer' && timed(line) && overlaps(mic, line));
    if (computer) {
      playback.push(entry);
      playback.sort((a, b) => a.at - b.at);
    }
    if (!playback.length) continue;
    if (!isEcho(mic, playback)) {
      trimEcho(mic, playback, setText);
      continue;
    }
    if (!computer) return true;
    // Diarization can finish after the microphone result. Keep its original
    // key for queued answers and links, but don't mark new speech as sent.
    const delivered = session.sentTranscriptKeys?.includes(mic.id) || session.notesTranscriptKeys?.includes(mic.id);
    if (delivered && (replaced || !isEcho(entry, [mic]))) {
      trimEcho(entry, [mic], setText);
      continue;
    }
    if (!replaced && mic.id) entry.id = mic.id;
    replaced = true;
    transcript.splice(transcript.indexOf(mic), 1);
  }
  return false;
}

module.exports = { suppressTranscriptEcho };
