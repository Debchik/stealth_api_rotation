const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const GLOBAL_MATERIAL_PROFILE = 'global';
const CHUNK_SIZE = 1200;
const MEMORY_LIMIT = CHUNK_SIZE;
const OVERLAP = 160;
const STOP_WORDS = new Set((
  'a an and are as am at be been but by can could do does for from had has have how i if in is it its me my of on or our please ' +
  'should so than that the their them then there these they this to up was we were what when where which who why will with would you your ' +
  'а без бы был была были было быть в вам вас весь во вот вы где да для до его ее если есть еще же за зачем и из или им их к как какая ' +
  'какие какой ко когда кто ли мне мы на над нам наш не него нее нет но ну о об он она они от по под при про с себя сколько со так там ' +
  'те то того тоже тот тут ты у уже чем что чтобы это этой этот я'
).split(' '));
const RUSSIAN_ENDING = /^([а-я]{4,}?)(?:иями|ями|ами|ого|ему|ому|ыми|ими|ая|яя|ое|ее|ые|ие|ей|ой|ий|ый|ою|ею|ов|ев|ам|ям|ах|ях|ию|ия|ии|ь|а|я|ы|и|у|ю|е|о)$/u;

function terms(text) {
  const words = text.toLowerCase().replace(/(?<=[a-z])[ёе](?=[a-z])/gu, 'e').replaceAll('ё', 'е').match(/[\p{L}\p{N}]+[+#]*/gu) || [];
  return words.filter(word => word.length > 1 && !STOP_WORDS.has(word))
    .map(word => word.replace(/^([a-z]{3,})ies$/, '$1y').replace(/^([a-z]{4,}[^isu])s$/, '$1'))
    .map(word => word.replace(RUSSIAN_ENDING, '$1'));
}

// Drop conversational scaffolding only from queries, never from the stored passages.
const FILLERS = new Set(terms(
  'about tell show give explain describe please thanks thank hello hi much more detail think ' +
  'привет здравствуй спасибо пожалуйста давай хорошо понятно понял ладно ага дела ' +
  'скажи расскажи рассказать подскажи ответь объясни предложи опиши думаешь можешь подробнее поподробнее ' +
  'такое таким почему каким каких каков которых который тебя нашему нашего нашем мои мой будет можно это еще'
));

function queryTerms(query) {
  const unique = new Set(terms(query).filter(term => !FILLERS.has(term)));
  return [...unique].slice(0, 256);
}

function overlap(chunk, words) {
  let matches = 0;
  for (const word of words) if (chunk.frequencies.has(word)) matches++;
  return matches;
}

function nearbyTerms(chunk, words) {
  let previous, position;
  for (const [index, term] of terms(chunk.text).entries()) {
    if (!words.has(term)) continue;
    if (previous && previous !== term && index - position <= 12) return true;
    previous = term;
    position = index;
  }
  return false;
}

function memoryFields({ memory, enabled, updatedAt } = {}) {
  return memory === true ? { memory, enabled: enabled !== false, updatedAt } : {};
}

function* excerpts(text) {
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + CHUNK_SIZE, text.length);
    if (end < text.length) {
      for (const boundary of ['\n\n', '\n', ' ']) {
        const index = text.lastIndexOf(boundary, end - boundary.length);
        if (index >= start + CHUNK_SIZE * 0.7) {
          end = index + boundary.length;
          break;
        }
      }
    }
    const excerpt = text.slice(start, end).trim();
    if (excerpt) yield excerpt;
    if (end === text.length) break;
    const next = text.indexOf(' ', end - OVERLAP);
    start = next !== -1 && next < end ? next + 1 : end - OVERLAP;
  }
}

class KnowledgeBase {
  constructor(directory) {
    this.directory = directory;
    this.documents = new Map();
    this.index = new Map();
    this.chunkCount = 0;
    this.totalLength = 0;
  }

  async load() {
    const files = await fs.readdir(this.directory).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    let unreadable = 0;
    for (const file of files.filter(file => /^[0-9a-f-]{36}\.json$/.test(file))) {
      try {
        const data = JSON.parse(await fs.readFile(path.join(this.directory, file), 'utf8'));
        const { name, text, profileId = GLOBAL_MATERIAL_PROFILE } = data;
        if (typeof name !== 'string' || typeof text !== 'string' || !text.trim() ||
          (data.memory === true && text.length > MEMORY_LIMIT)) throw new Error('Invalid document');
        this.indexDocument(file.slice(0, -5), name, text, profileId, data);
      } catch {
        unreadable++;
      }
    }
    return unreadable;
  }

  list() {
    return Array.from(this.documents.values(), ({ id, name, chars, profileId, ...document }) => ({
      id, name, chars, profileId, ...memoryFields(document),
    })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async add(name, text, profileId = GLOBAL_MATERIAL_PROFILE, options) {
    return this.#store(randomUUID(), name, text, profileId, options);
  }

  async updateMemory(id, name, text, enabled) {
    const previous = this.documents.get(id);
    if (!previous?.memory) throw new Error('Memory not found.');
    return this.#store(id, name, text, previous.profileId, { memory: true, enabled });
  }

  async #store(id, name, text, profileId, options) {
    const metadata = memoryFields({ ...options, updatedAt: Date.now() });
    if (metadata.memory && (!text.trim() || text.length > MEMORY_LIMIT)) throw new Error('Enter a memory of up to 1,200 characters.');
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = path.join(this.directory, `${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, JSON.stringify({ name, text, profileId, ...metadata }), { mode: 0o600 });
      await fs.rename(temporary, path.join(this.directory, `${id}.json`));
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
    this.#unindex(id);
    this.indexDocument(id, name, text, profileId, metadata);
    return id;
  }

  async remove(id) {
    await fs.rm(path.join(this.directory, `${id}.json`), { force: true });
    this.#unindex(id);
  }

  #unindex(id) {
    const document = this.documents.get(id);
    if (!document) return;
    this.documents.delete(id);
    for (const chunk of document.chunks) {
      for (const term of chunk.frequencies.keys()) {
        const postings = this.index.get(term);
        postings.delete(chunk);
        if (!postings.size) this.index.delete(term);
      }
      this.chunkCount--;
      this.totalLength -= chunk.length;
    }
  }

  indexDocument(id, name, text, profileId, metadata) {
    const titleTerms = terms(metadata?.memory ? name : path.parse(name).name);
    const chunks = [];
    let length = 0;
    for (const textChunk of excerpts(text)) {
      const chunkTerms = [...titleTerms, ...terms(textChunk)];
      const chunk = { documentId: id, name, number: chunks.length + 1, text: textChunk, length: chunkTerms.length, frequencies: new Map() };
      for (const term of chunkTerms) chunk.frequencies.set(term, (chunk.frequencies.get(term) || 0) + 1);
      for (const [term, frequency] of chunk.frequencies) {
        if (!this.index.has(term)) this.index.set(term, new Map());
        this.index.get(term).set(chunk, frequency);
      }
      this.chunkCount++;
      this.totalLength += chunk.length;
      length += chunk.length;
      chunks.push(chunk);
    }
    this.documents.set(id, { id, name, chars: text.length, chunks, length, profileId, ...memoryFields(metadata) });
  }

  searchableIds(profileId) {
    return new Set([...this.documents.values()]
      .filter(doc => doc.enabled !== false && (profileId === undefined || doc.profileId === profileId))
      .map(doc => doc.id));
  }

  rank(query, documentIds = this.searchableIds()) {
    if (!this.totalLength || !query) return [];
    let chunkCount = 0, totalLength = 0;
    for (const id of documentIds) {
      const document = this.documents.get(id);
      if (!document || document.enabled === false) continue;
      chunkCount += document.chunks.length;
      totalLength += document.length;
    }
    if (!totalLength) return [];
    const scores = new Map(), hits = new Map();
    const averageLength = totalLength / chunkCount;
    // BM25 rewards matching terms that are uncommon in the library.
    const words = queryTerms(query);
    for (const term of words) {
      const postings = this.index.get(term);
      if (!postings) continue;
      const matches = [...postings].filter(([chunk]) => documentIds.has(chunk.documentId) &&
        this.documents.get(chunk.documentId)?.enabled !== false);
      const count = matches.length;
      const weight = Math.log1p((chunkCount - count + 0.5) / (count + 0.5));
      for (const [chunk, frequency] of matches) {
        const lengthPenalty = 1.2 * (0.25 + 0.75 * chunk.length / averageLength);
        const score = weight * 2.2 * frequency / (frequency + lengthPenalty);
        scores.set(chunk, (scores.get(chunk) || 0) + score);
        hits.set(chunk, (hits.get(chunk) || 0) + 1);
      }
    }
    // Keep unknown words in the denominator. One generic hit in a multi-topic question
    // should not become a perfect match just because no other word was indexed.
    const required = words.length === 1 ? 1 : Math.min(4, Math.max(2, Math.ceil(words.length * 0.45)));
    const candidates = Array.from(scores.keys()).filter(chunk => hits.get(chunk) >= required)
      .sort((a, b) => scores.get(b) - scores.get(a));
    const keywords = new Set(words);
    const ranked = [];
    for (const chunk of candidates.slice(0, 48)) {
      if (ranked.length && scores.get(chunk) < scores.get(ranked[0]) * 0.4) break;
      if (hits.get(chunk) === 2 && words.length > 2 && !nearbyTerms(chunk, keywords)) continue;
      ranked.push(chunk);
      if (ranked.length === 12) break;
    }
    return ranked;
  }

  search(query) {
    return this.rank(query).slice(0, 5).map(({ name, number, text }) => ({ name, number, text }));
  }
}

module.exports = { KnowledgeBase, GLOBAL_MATERIAL_PROFILE, MEMORY_LIMIT, queryTerms, overlap };
