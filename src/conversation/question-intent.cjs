const { hasCachedModel } = require('../knowledge/embedding-model.cjs');
const { speechWords, QUESTION_END } = require('./speech-content.cjs');

// Map paraphrases to an intent and a set of arguments. Never discard names or
// numbers when comparing questions with identical endings.
const concepts = [
  ['mechanism', /^(?:работ(?:а(?:ет|ют)|ы)|устроен[аоы]?|устройство|принцип|механизм|works?|functions?|architecture)$/u],
  ['limits', /^(?:ограничени[яей]|лимит[ыа]?|пределы|limits?|limitations?|constraints?)$/u],
  ['benefits', /^(?:преимуществ[ао]|плюсы|достоинства|benefits?|advantages?|pros)$/u],
  ['drawbacks', /^(?:недостатки|минусы|слабости|drawbacks?|downsides?|disadvantages?|cons)$/u],
  ['compare', /^(?:сравни(?:те)?|отличия|разница|отличаются|отличается|сравнение|compare|differs?|differences?)$/u],
  ['example', /^(?:пример[аы]?|examples?)$/u],
  ['risks', /^(?:риски|опасности|risks?)$/u],
  ['cost', /^(?:стоимость|стоит|цена|бюджет|costs?|price|budget)$/u],
  ['time', /^(?:срок[иах]?|дедлайн|deadline|timeline)$/u],
  ['why', /^(?:почему|зачем|причин[аы]|why|reasons?)$/u],
  ['definition', /^(?:такое|означает|определение|define|means?|definition)$/u],
  ['implementation', /^(?:реализу(?:й|йте)|напиши(?:те)?|implement|write|code)$/u],
];
const stop = new Set(('как какой какие что чем у в на к по из а и это есть для о об про между друг от отличается ли его нее нее она он они этот здесь тогда еще хорошо также вы ты можете можешь мне нам расскажи расскажите объясни объясните поясни поясните опиши опишите пожалуйста приведи приведите назови назовите покажи покажите хотелось бы узнать интересно понять хочу хотелось уточнить я how what which about is are does do can could you please would the it its there an a of on to explain describe give tell show me us and for between from i like know understand').split(' '));
const followUp = /^(?:а (?:по |если |с |про |насч[её]т |что (?:насч[её]т|с) )|and (?:if |what |how )|what about |how about )/u;
const indirect = /^(?:(?:мне |нам |я |мы )?(?:было бы полезно|хотелось бы|хочу|хотел(?:а|и)? бы|интересно|важно|нужно|хочется)(?: узнать| понять| услышать| уточнить)?|интересует|любопытно|не подскажете|будьте добры|поделитесь|помогите понять|представьте|i (?:wonder|would like to know|want to understand)|i d like to|i m (?:curious|interested)|let s discuss|we (?:need|would like) to know)(?: |$)/u;

function namedWords(text) {
  const named = text.replace(/\bc\+\+/gi, 'cplusplus').replace(/\bc#/gi, 'csharp')
    .replace(/\d+(?:\.\d+)+/g, version => version.replaceAll('.', 'dot'));
  return speechWords(named);
}

function frame(text) {
  const meaning = new Set(), subjects = new Set(), bindings = [];
  const words = namedWords(text);
  for (const [i, word] of words.entries()) {
    const concept = concepts.find(([, pattern]) => pattern.test(word))?.[0];
    if (concept) {
      meaning.add(concept);
      bindings.push(':' + concept);
    } else if (!stop.has(word)) {
      subjects.add(word);
      bindings.push(word);
    } else if (/^(?:из|от|в|к|на|from|to|into)$/u.test(word) && words[i + 1]) {
      bindings.push('>' + word);
    }
  }
  if (meaning.has('cost')) for (const word of ['сколько', 'какая', 'какова', 'much', 'the']) subjects.delete(word);
  // Only comparisons are symmetric. Keep the sequence of intent/argument
  // pairs within one clause and the direction markers of transfers.
  const directional = /(?:^| )(?:из|от|from|into)(?: |$)/u.test(words.join(' '));
  const ordered = meaning.size > 1 || (directional && !meaning.has('compare'));
  return {
    meaning: [...meaning], subjects: meaning.has('compare') ? [...subjects].sort() : [...subjects],
    binding: ordered ? bindings.join(' ') : '',
  };
}

function sentencesOf(text) {
  return text.trim().split(/(?<=[.!?…])\s+|\n+/u).filter(Boolean);
}

function clauseKey(text, context) {
  const { meaning, subjects, binding } = frame(text);
  if (!subjects.length && context && (meaning.length || followUp.test(text.toLowerCase()))) {
    subjects.push(...frame(context).subjects.slice(-6));
  }
  if (!meaning.length && /^(?:как |how )/i.test(text)) meaning.push('how');
  if (!meaning.length) return namedWords(text).join(' ');
  return [meaning, subjects, binding];
}

function clauseKeys(sentences, context = '') {
  let topic = context;
  return sentences.map(sentence => {
    const key = clauseKey(sentence, topic);
    if (frame(sentence).subjects.length) topic = sentence;
    return key;
  });
}

function signature(text, context = '') {
  return JSON.stringify(clauseKeys(sentencesOf(text), context));
}

// E5 also places reversed, negated and otherwise closely related questions near
// each other. Require agreement on roles, entities and quantities per clause.
function compatible(left, right) {
  if (!left.vector || left.vector.length !== right.vector?.length) return false;
  const a = frame(left.text), b = frame(right.text);
  const qualifiers = ({ text }, { subjects }) => {
    const words = namedWords(text);
    const roles = words.flatMap((word, i) => /^(?:из|от|в|к|from|to|into)$/u.test(word) &&
      words[i + 1] ? [word + ' ' + words[i + 1]] : []);
    const negative = words.some(w => /^(?:не|нет|без|no|not|without)$/u.test(w));
    return JSON.stringify([negative, roles, subjects.filter(w => /\d/u.test(w) || /^[a-z]/u.test(w) && /[а-яё]/iu.test(text))]);
  };
  if (a.binding !== b.binding) return false;
  if (qualifiers(left, a) !== qualifiers(right, b) || a.meaning.join() !== b.meaning.join()) return false;
  const shared = a.subjects.filter(word => b.subjects.includes(word));
  if (!shared.length || shared.join() !== b.subjects.filter(word => shared.includes(word)).join()) return false;
  // Both clauses name different things beyond their common terms.
  if (shared.length < Math.min(a.subjects.length, b.subjects.length)) return false;
  return similarity(left.vector, right.vector) >= 0.92;
}

function repeatedQuestion(previous, next) {
  if (previous.signature === next.signature) return true;
  return !!previous.clauses?.length && previous.clauses.length === next.clauses?.length &&
    previous.clauses.every((clause, i) => clause.key === next.clauses[i].key || compatible(clause, next.clauses[i]));
}

function meaningfulTopic(words) {
  return frame(words).meaning.length > 0;
}

function score(sentence, words, cues, context, semantic) {
  if (cues.logistics) return { intent: 'logistics', confidence: 99 };
  if (semantic?.intent === 'logistics' && !cues.request &&
      (!meaningfulTopic(words) || /^(?:а )?у (?:вас|всех|меня) .*?(?:звук|микрофон|камер[ауы])(?: |$)/u.test(words))) return semantic;
  const question = QUESTION_END.test(sentence);
  const { meaning } = frame(sentence);
  const implied = indirect.test(words) && (meaning.length || /(?:^| )(?:как|когда|где|что|почему|сколько|how|why|what|when)(?: |$)/u.test(words));
  const topicOnly = meaning.length && !words.replace(/^(?:а|and) /u, '').includes(' ');
  const continuation = context && semantic?.intent !== 'statement' && (followUp.test(words) || topicOnly);
  if (cues.request) return { intent: 'request', confidence: question ? 98 : 94 };
  if (cues.open) return { intent: 'question', confidence: question ? 98 : 87 };
  if (implied) return { intent: 'request', confidence: 82 };
  if (question) return { intent: 'question', confidence: continuation ? 86 : 76 };
  if (/^(?:нет |не |никаких |there (?:are|is) no |no |we have no )/u.test(words)) return { intent: 'statement', confidence: 90 };
  if (continuation) return { intent: 'follow-up', confidence: 72 };
  if (semantic) return semantic;
  if (indirect.test(words)) return { intent: 'request', confidence: 57 };
  return { intent: 'statement', confidence: 80 };
}

// When the local E5 worker is ready, classify indirect turns by their nearest
// example. This reuses the loaded model without downloading anything on a call.
const examples = {
  request: ['Было бы здорово услышать детали реализации.', 'Интересно ваше мнение о возможных рисках.', 'I would appreciate a concrete example.', 'Walk me through your reasoning.'],
  question: ['Как вы решили эту задачу?', 'Какие есть ограничения?', 'How does the system work?', 'What are the tradeoffs?'],
  logistics: ['Вы меня слышите?', 'Сейчас видно демонстрацию экрана?', 'Can you hear me clearly?', 'Is my screen visible?'],
  statement: ['Я сейчас открою презентацию.', 'Мы завершили обсуждение.', 'This is what we built.', 'Thank you for the answer.'],
};
const labels = Object.keys(examples).flatMap(name => examples[name].map(() => name));
const prototypes = new WeakMap();
function similarity(a, b) {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i] * b[i];
  return total;
}

const warming = new WeakMap();
function readyForIntent(index) {
  return !!index?.worker && (index.status === 'ready' || index.status === 'idle');
}

function warmIntent(index) {
  if (!index?.model || index.closed || index.worker || !['ready', 'idle'].includes(index.status)) return;
  if (!warming.has(index)) {
    const load = hasCachedModel(index.model).then(async available => {
      if (!available || index.closed || index.worker) return;
      await prepareExamples(index);
    }).catch(() => warming.delete(index));
    warming.set(index, load);
  }
  return warming.get(index);
}

function prepareExamples(index) {
  if (!prototypes.has(index)) {
    const pending = index.embed(Object.values(examples).flat(), true);
    prototypes.set(index, pending);
    pending.catch(() => prototypes.delete(index));
  }
  return prototypes.get(index);
}

async function analyze(index, text) {
  if (!readyForIntent(index)) return;
  const [basis, vector] = await Promise.all([prepareExamples(index), index.embed([text.slice(-600)], true)]);
  const scores = {};
  labels.forEach((label, i) => {
    const start = vector.length * i;
    const value = similarity(vector, basis.subarray(start, start + vector.length));
    scores[label] = Math.max(scores[label] ?? -1, value);
  });
  const [[intent, best], [, second]] = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const prediction = best >= 0.8 && best - second >= 0.023
    ? { intent, confidence: Math.min(93, Math.round(63 + (best - second) * 240)) } : undefined;
  return { text, prediction, vector };
}

async function classify(index, text) {
  return (await analyze(index, text))?.prediction;
}

async function analyzeTurn(index, text) {
  const sentences = sentencesOf(text).slice(-16);
  return Promise.all(sentences.map(sentence => analyze(index, sentence).catch(() => undefined)));
}

module.exports = { signature, clauseKeys, score, classify, analyzeTurn, sentencesOf, repeatedQuestion, readyForIntent, warmIntent };
