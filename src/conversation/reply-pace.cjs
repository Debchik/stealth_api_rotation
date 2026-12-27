const { groupTranscript } = require('./transcript-groups.cjs');
const { usesWholeTranscript } = require('./transcript-window.cjs');
const { isSpeechFiller } = require('./speech-content.cjs');

const REPLY_PACES = ['off', 'auto', 'always'];
const FOLLOW_UP_SECONDS = 12;
const SLOW_FOLLOW_UP_SECONDS = 60;
const SPEECH_WINDOW_SECONDS = 20;
const SLOW_START_MS = 10_000;

const wantsDetail = /(?:^|[^\p{L}])(?:подробн\p{L}*|детальн\p{L}*|пошагов\p{L}*|по шагам|разв[её]рнут\p{L}*|докажи\p{L}*|обоснуй\p{L}*|не (?:спеши|торопись|сокращай|кратко|коротко)|in depth|in detail|detailed|step[ -]by[ -]step|thoroughly|prove|take your time)(?!\p{L})/iu;
const wantsBrief = /(?:^|[^\p{L}])(?:кратко|коротко|покороче|быстро|побыстрее|срочно|в двух словах|briefly|quick answer|quickly|tl;?dr)(?!\p{L})/iu;
const complexTask = /(?:^|[^\p{L}])(?:сравн\p{L}*|спроектир\p{L}*|проанализир\p{L}*|компромисс\p{L}*|реализ\p{L}*|оптимиз\p{L}*|compare|design|implement|debug|optimi[sz]e|analy[sz]e|trade[ -]?offs?)(?!\p{L})/iu;
const simpleQuestion = /^(?:(?:что такое|кто такой|кто такая|как расшифровывается|что означает|когда|во сколько|what is|who is|when (?:is|was)|what time|define)\s+[^?？,;]{1,70}|what does [^?？,;]{1,60} mean)[?？.]?$/iu;

// A fast follow-up or a request for brevity alone does not make a task simple.
function simpleDefinition(text) {
  const question = text.trim();
  return simpleQuestion.test(question) && !complexTask.test(question) && !wantsDetail.test(question) &&
    !/[\n\x60[\]{}:!]|\.\s+\p{Lu}|\s(?:и|или|and|or|если|if|why|почему|how|как|лучше|best|should|стоит|нужно)\s/iu.test(question);
}

function conversational(kind) {
  return !usesWholeTranscript(kind) && kind !== 'factcheck';
}

function livelySpeech(transcript, now) {
  // Count speaker changes, not chunks from a single speaker or playback of our own answer.
  const recent = transcript.slice(-32).filter(entry => !entry.duringVoicePlayback &&
    now >= entry.at && now - entry.at <= SPEECH_WINDOW_SECONDS && entry.text && !isSpeechFiller(entry.text, entry.voicedDuration));
  const turns = groupTranscript(recent, { legacyGaps: false });
  const last = turns.at(-1);
  if (!last || now - last.at > FOLLOW_UP_SECONDS) return false;
  return turns.some(turn => turn.source !== last.source || turn.speaker !== last.speaker);
}

function shouldReplyBriefly({ pace, session, prepared, text = '', previous, now }) {
  if (!conversational(prepared.kind)) return false;
  if (pace === 'always') return true;
  if (pace !== 'auto') return false;

  const { context, transcriptLabel, images } = prepared;
  const speech = transcriptLabel?.lines?.at(-1)?.text || '';
  const question = String(text).trim() || speech || (prepared.labelKey ? '' : prepared.label || '');
  if (question.length > 240 || wantsDetail.test(question) || question.includes('```')) return false;
  if (wantsBrief.test(question)) return true;
  if (images.length || context.attachedDocuments?.length || context.screenTranscription) return false;
  // Speed up a standalone definition even outside rapid exchanges. Do not
  // inherit the previous turn's pace for multipart or analytical tasks.
  if (complexTask.test(question) || /[?？].*\p{L}/u.test(question)) return false;
  if (simpleDefinition(question)) return true;

  const elapsed = now - previous?.at;
  if (elapsed >= 0 && elapsed <= (previous.slow ? SLOW_FOLLOW_UP_SECONDS : FOLLOW_UP_SECONDS)) return true;
  return context.transcriptCount > 0 && livelySpeech(session.transcript, now);
}

module.exports = { REPLY_PACES, SLOW_START_MS, conversational, shouldReplyBriefly, simpleDefinition };
