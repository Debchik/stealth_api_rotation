const { speechExamples, speechVocabulary } = require('./speech-context.cjs');
const { cleanContinuation } = require('./speech-completion.cjs');
const { speechWords, expectsContinuation } = require('./speech-content.cjs');
const { readRepair } = require('./speech-repair.cjs');
const { readTerm } = require('./speech-term.cjs');
const { prompt } = require('../prompts/registry.cjs');

function speechInstructions({ model, repair }, prefix) {
  let instructions;
  if (prefix?.term) instructions = prompt('actions/speech-term');
  else if (prefix?.direction?.kind === 'contradiction') instructions = prompt('actions/speech-contradiction');
  else if (prefix?.direction) {
    instructions = prompt('actions/speech-direction');
    if (repair) instructions += '\nIf the last claim is clearly false, instead return FIX: followed by a minimal spoken correction. Start with “Точнее,” or “More precisely,” in its language.';
  } else {
    const check = repair ? prompt('actions/speech-repair') + '\n' : '';
    instructions = check + prompt('actions/speech-completion');
  }
  return { model, baseInstructions: prompt('system/speech-completion'), instructions };
}

function speechInput(transcript, prefix) {
  if (prefix.term) return { phrase: prefix.term };
  const { question, direction, startedAt } = prefix;
  const phrase = (prefix.cue || prefix.pace.content).slice(-600);
  if (direction?.kind === 'contradiction') return { phrase, direction };
  const topic = [question, phrase].filter(Boolean).join(' ');
  let examples = speechExamples(transcript, startedAt, topic);
  // A prior sentence carried by a direction occupies one of the four slots.
  if (direction?.previous) examples = examples.filter(line => !line.includes(direction.previous)).slice(-3);
  const vocabulary = speechVocabulary(transcript, startedAt, phrase);
  const hesitation = !direction && !prefix.cue && !prefix.closed && prefix.pace.stuck || undefined;
  return { question, examples, vocabulary, phrase, direction, hesitation, repairOnly: prefix.cue ? true : undefined };
}

function readDirection(prefix, value) {
  if (typeof value !== 'string' || /[?？\n]|^(?:example|conclusion|reason|contrast|пример|вывод|причина)\s*[:：]/iu.test(value.trim())) return '';
  const text = cleanContinuation(prefix, value);
  const words = speechWords(text);
  if (words.length < 2 || expectsContinuation(text, words) || /[…:—-]$/u.test(text)) return '';
  const said = speechWords([prefix.direction.previous, prefix.text].join(' '));
  if ((' ' + said.join(' ') + ' ').includes(' ' + words.join(' ') + ' ')) return '';
  return text;
}

// Keep the ordinary word stream responsive. A name or a takeaway must make
// sense as a whole, and an unresolved contradiction must not become advice.
function readGuidance(prefix, latest, value, streaming) {
  if (prefix.term) return { full: streaming ? '' : readTerm(prefix.term, value) };
  const correction = readRepair(prefix.claim, value, streaming);
  if (correction !== undefined) return { full: correction, repair: true };
  if (latest.cue || prefix.cue || prefix.direction?.kind === 'contradiction') return { full: '' };
  if (prefix.direction) return { full: streaming ? '' : readDirection(prefix, value) };
  return { full: latest.closed ? '' : cleanContinuation(prefix, value, streaming) };
}

module.exports = { speechInstructions, speechInput, readGuidance };
