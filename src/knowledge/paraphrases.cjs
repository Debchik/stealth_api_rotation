const { DIMENSIONS } = require('./embedding-model.cjs');
const { queryTokens } = require('./library.cjs');

const WINDOW_SIZE = 280;
const MAX_CANDIDATES = 32;
const BATCH_SIZE = 8;
const MIN_QUESTION_MATCH = 0.18;
const MIN_TOPIC_MATCH = 0.13;
const STRONG_MATCH = 0.24;
const ALIGNMENT_LIMIT = 4;
// Keep relational words in the question embedding, but don't count them as
// independent subjects when matching individual words in a statement.
const CONNECTORS = new Set(('перед после между через против около насколько очень поэтому ' +
  'чему чего меня мной другой другим другими других которому которой которого котором ' +
  'before after between during very really other others').split(' '));

// Subtract the ordinary "question" and "topic" directions of multilingual E5.
// These neutral examples are embedded once locally, independent of user data.
const QUESTIONS = [
  'Расскажи подробнее', 'Какие есть ограничения и требования?', 'Что важно знать?', 'Как это работает?',
  'Что это такое?', 'Чем они отличаются?', 'Почему так происходит?', 'В чём причина?',
  'Tell me more', 'What are the requirements?', 'What do I need to know?', 'How does it work?',
  'What is this?', 'What’s the difference?', 'Why is that?', 'What is the reason?',
];
const TOPICS = {
  ru: 'работа природа система жизнь детали история план тема процесс данные решение скоро событие разное общее советы',
  en: 'work nature system life details history plan topic process data solution soon event miscellaneous general tips',
};

const language = word => /[а-яё]/iu.test(word) ? 'ru' : 'en';
const topic = word => (language(word) === 'ru' ? 'Тема: ' : 'Topic: ') + word;

function windows(text) {
  const result = [];
  let group = '';
  for (const sentence of text.replace(/\s+/gu, ' ').split(/(?<=[.!?])\s+/u)) {
    if (group && group.length + sentence.length > WINDOW_SIZE) {
      result.push(group);
      group = '';
    }
    group = group ? group + ' ' + sentence : sentence;
    while (group.length > WINDOW_SIZE) {
      const space = group.lastIndexOf(' ', WINDOW_SIZE);
      const cut = space > WINDOW_SIZE / 2 ? space : WINDOW_SIZE;
      result.push(group.slice(0, cut));
      group = group.slice(cut).trimStart();
    }
  }
  if (group) result.push(group);
  return result;
}

function mean(vectors) {
  const result = new Float32Array(DIMENSIONS);
  for (const v of vectors) {
    for (let i = 0; i < DIMENSIONS; i++) result[i] += v[i] / vectors.length;
  }
  return result;
}

function centered(vector, origin) {
  const result = vector.map((value, i) => value - origin[i]);
  const length = Math.hypot(...result);
  if (length < 1e-6) return new Float32Array(DIMENSIONS);
  return result.map(value => value / length);
}

function dot(a, b) {
  let score = 0;
  for (let i = 0; i < DIMENSIONS; i++) score += a[i] * b[i];
  return score;
}

// E5 embeds isolated topic labels on a different scale from whole passages.
// Each query concept needs its own supporting word. Require two clear pairs
// and a close match for at least one third of the concepts.
function aligned(concepts, terms) {
  const used = new Set();
  let clear = 0, close = 0;
  for (const { vector, locale, stem } of concepts) {
    let best, score = 0;
    for (const term of terms) {
      if (term.locale !== locale) continue;
      // Short isolated words can score poorly even for two inflections of
      // the same noun. Preserve the lexical index's unambiguous matches.
      const similarity = term.stem === stem ? 1 : dot(vector, term.vector);
      if (similarity > score) { best = term; score = similarity; }
    }
    if (score < 0.30 || used.has(best)) return false;
    used.add(best);
    if (score >= 0.45) clear++;
    if (score >= 0.65) close++;
  }
  return clear >= 2 && close * 3 >= concepts.length;
}

// A short excerpt may match directly, need verification against individual
// words, or provide too little evidence to send anything.
function assessPassage(chunk, text, concepts, focus, similarity, context) {
  // A single passage cannot serve as its own baseline.
  const minimum = !context ? 0.38 : chunk.text.length <= WINDOW_SIZE ? STRONG_MATCH : MIN_QUESTION_MATCH;
  const nearby = context?.near && similarity >= 0.07;
  if (!nearby && similarity < minimum) return;

  const evidence = concepts.map(term => dot(term.vector, focus));
  const average = evidence.reduce((a, b) => a + b, 0) / evidence.length;
  const score = similarity + average;
  const threshold = Math.max(MIN_TOPIC_MATCH, 2 * MIN_QUESTION_MATCH - similarity);
  const supported = similarity >= minimum &&
    evidence.filter(value => value >= threshold).length >= Math.max(2, concepts.length / 2);
  // Isolated words are only comparable within the same language. For
  // translations keep using passage-level evidence from multilingual E5.
  const locale = language(text);
  const sameLanguage = concepts.some(term => term.locale === locale);
  const clear = Math.max(...evidence) >= STRONG_MATCH && evidence.filter(value => value >= 0.20).length >= 2;
  if (supported && (!sameLanguage || clear || !context)) return { score };

  // A single strong keyword should not compensate for an unrelated
  // qualifier in a weak passage. Check the enclosing chunk independently.
  if (!sameLanguage || !context || (!nearby && !supported) || text.includes('?')) return;
  if (similarity < STRONG_MATCH && Math.min(...evidence) < Math.max(0, average / 2)) return;
  if (context.similarity < 0.10 || context.similarity + similarity < 0.20) return;
  return { score, verify: true };
}

class ParaphraseSearch {
  constructor(embed) {
    this.embed = embed;
    this.cache = new WeakMap();
  }

  async batches(texts, query, signal) {
    const vectors = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      signal.throwIfAborted();
      const batch = texts.slice(i, i + BATCH_SIZE);
      const data = await this.embed(batch, query);
      if (data.length !== batch.length * DIMENSIONS) throw new Error('Invalid embedding batch.');
      for (let j = 0; j < data.length; j += DIMENSIONS) vectors.push(data.subarray(j, j + DIMENSIONS));
    }
    return vectors;
  }

  async references(signal) {
    if (this.origins) return this.origins;
    const question = mean(await this.batches(QUESTIONS, true, signal));
    const origins = { question };
    for (const [locale, words] of Object.entries(TOPICS)) {
      origins[locale] = mean(await this.batches(words.split(' ').map(topic), true, signal));
    }
    this.origins = origins;
    return origins;
  }

  // Common profile vocabulary can bury a specific answer in the raw cosine
  // ranking. Give the pair scorer a few candidates with that signal removed.
  async neighbors(vector, candidates, profileMean, signal) {
    const origins = await this.references(signal);
    const question = centered(vector, origins.question);
    return candidates.map(({ chunk, vectors, offset }) => ({
      chunk, score: dot(question, centered(vectors.subarray(offset, offset + DIMENSIONS), profileMean)),
    })).sort((a, b) => b.score - a.score).slice(0, 6).map(row => row.chunk);
  }

  async passages(chunks, signal) {
    // Weak keys tie cached passage vectors to the exact indexed chunk. Editing
    // or removing a document cannot reuse stale text, including across profiles.
    // The int8 model's scale depends on the other inputs in a batch. Keep
    // batches independent of earlier searches and of the order of the hits.
    for (const chunk of chunks) {
      if (this.cache.has(chunk)) continue;
      const parts = windows(chunk.text);
      const vectors = await this.batches(parts, false, signal);
      this.cache.set(chunk, parts.map((text, i) => ({ text, vector: vectors[i] })));
    }
    return chunks.flatMap(chunk => this.cache.get(chunk).map(window => ({ ...window, chunk })));
  }

  async concepts(tokens, origins, signal) {
    const words = [...tokens.values()];
    const stems = [...tokens.keys()];
    const vectors = await this.batches(words.map(topic), true, signal);
    return vectors.map((vector, i) => {
      const locale = language(words[i]);
      return { word: words[i], stem: stems[i], locale, vector: centered(vector, origins[locale]) };
    });
  }

  async verify(statements, concepts, origins, signal) {
    // Limit word embeddings to a few plausible statements, in confidence order.
    statements.sort((a, b) => b.score - a.score);
    for (const candidate of statements.slice(0, ALIGNMENT_LIMIT)) {
      const terms = new Map([...queryTokens(candidate.text)].filter(([, word]) => /^[а-яёa-z]{3,}$/u.test(word)));
      if (terms.size < concepts.length) continue;
      if (aligned(concepts, await this.concepts(terms, origins, signal))) return candidate;
    }
  }

  async find(query, vector, candidates, profileMean, signal) {
    const words = queryTokens(query);
    if (words.size < 2 || words.size > 12) return [];
    // Only reference documents participate in the broader search. Use the
    // exact vectors ranked in this request, even if the index changes later.
    const sources = candidates.filter(row => !row.memory).slice(0, MAX_CANDIDATES);
    if (!sources.length) return [];
    const origins = await this.references(signal);
    const question = centered(vector, origins.question);
    const topics = await this.concepts(words, origins, signal);
    const concepts = topics.filter(item => !CONNECTORS.has(item.word));
    if (concepts.length < 2) return [];
    const contexts = new Map();
    if (profileMean) {
      for (const [rank, { chunk, vectors, offset }] of sources.entries()) {
        const source = vectors.subarray(offset, offset + DIMENSIONS);
        contexts.set(chunk, { near: rank < ALIGNMENT_LIMIT, similarity: dot(question, centered(source, profileMean)) });
      }
    }
    const statements = [];
    let best;
    const chunks = sources.map(row => row.chunk);
    for (const { chunk, text, vector: passage } of await this.passages(chunks, signal)) {
      const focus = centered(passage, profileMean || origins.question);
      const similarity = dot(question, focus);
      const evidence = assessPassage(chunk, text, concepts, focus, similarity, contexts.get(chunk));
      if (!evidence) continue;
      const hit = { chunk, text, score: evidence.score };
      if (evidence.verify) statements.push(hit);
      else if (!best || hit.score > best.score) best = hit;
    }
    if (!best) best = await this.verify(statements, concepts, origins, signal);
    // A borderline retrieval should never fill the prompt with runners-up.
    return best ? [{ ...best.chunk, sourceChunk: best.chunk, text: best.text }] : [];
  }
}

module.exports = { ParaphraseSearch };
