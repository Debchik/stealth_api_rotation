const fs = require('node:fs/promises');
const { splitAtWords } = require('./speaker-words.cjs');

async function* transcribeCapturedSegment({ path: file, source, at, duration, voicedDuration, speechEndedAt }, { processing, echo, diarization, transcribe, wordAligned, keepSource }) {
  const temporary = [];
  try {
    let parts = [{}], fullTranscript;
    if (echo && source === 'Me') {
      const cleaned = await processing?.process('echo', file, at);
      if (cleaned?.skip) return;
      if (cleaned?.audio) parts = [{ audio: cleaned.audio }];
    }
    if (diarization && source === 'Computer') {
      const labels = processing?.process('diarization', file, at, wordAligned);
      let labeled;
      if (wordAligned) {
        // Both readers need the original WAV. Keep it until both have finished,
        // including when one fails before the other has opened the file.
        const [speakers, speech] = await Promise.allSettled([
          labels, Promise.resolve().then(() => transcribe(file, source)),
        ]);
        if (speakers.status === 'rejected') throw speakers.reason;
        if (speech.status === 'rejected') throw speech.reason;
        labeled = speakers.value;
        fullTranscript = speech.value;
        if (!fullTranscript.text?.trim()) return;
      } else labeled = await labels;
      if (labeled?.turns.length) parts = labeled.turns;
      if (wordAligned && parts.length > 1) {
        const groups = splitAtWords(fullTranscript, parts);
        for (const group of groups) {
          const end = at + group.offset + (group.duration ?? duration);
          yield { ...fullTranscript, ...group, source, at: at + group.offset, duration: group.duration ?? duration,
            ...(Number.isFinite(speechEndedAt) && { speechEndedAt: Math.min(speechEndedAt, end) }) };
        }
        return;
      }
    }
    try {
      for (const [index, part] of parts.entries()) {
        if (!part.audio) continue;
        part.file = `${file}.processed-${index}.wav`;
        temporary.push(part.file);
        await fs.writeFile(part.file, part.audio, { mode: 0o600 });
      }
    } catch {
      parts = [{}];
    }
    for (const part of parts) {
      const result = fullTranscript ?? await transcribe(part.file || file, source);
      if (result.text?.trim()) {
        yield { ...result, source, at: at + (part.offset || 0), duration: part.duration ?? duration, speaker: part.speaker,
          ...(Number.isFinite(speechEndedAt) && { speechEndedAt: part.duration
            ? Math.min(speechEndedAt, at + (part.offset || 0) + part.duration) : speechEndedAt }),
          ...(parts.length === 1 && { voicedDuration }) };
      }
    }
  } finally {
    if (!keepSource) temporary.push(file);
    await Promise.all(temporary.map(name => fs.rm(name, { force: true }).catch(() => {})));
  }
}

module.exports = { transcribeCapturedSegment };
