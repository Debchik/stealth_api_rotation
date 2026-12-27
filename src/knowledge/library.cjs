const { KnowledgeStore } = require('./knowledge-store.cjs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { validFolderPath } = require('./folders.cjs');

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
const RUSSIAN_ENDING = /^([а-я]{4,}?)(?:иями|ями|ами|ого|ему|ому|ыми|ими|ием|ая|яя|ое|ее|ые|ие|ей|ой|ий|ый|ою|ею|ов|ев|ам|ям|ах|ях|ию|ия|ии|ь|а|я|ы|и|у|ю|е|о)$/u;
const SHORT_NOUN = /^([а-я]{2}[бвгджзклмнпрстфхцчшщ])[аеуяыи]$/u;

function tokens(text) {
  return text.match(/[\p{L}\p{N}]+[+#]*/gu) || [];
}

const isSingleLetterLanguage = word => word === 'C' || word === 'R';

function stemOf(token) {
  if (isSingleLetterLanguage(token)) return token;
  const word = token.replace(/(?<=[a-z])[ёе](?=[a-z])/gu, 'e').replaceAll('ё', 'е');
  if (word.length <= 1 || STOP_WORDS.has(word)) return;
  return word.replace(/^([a-z]{3,})ies$/, '$1y').replace(/^([a-z]{4,}[^isu])s$/, '$1').replace(RUSSIAN_ENDING, '$1');
}

// Split camelCase and acronym boundaries in code identifiers. Underscores
// and hyphens are already token boundaries.
function searchTokens(text) {
  // Only standalone uppercase C and R denote languages. Lowercase the
  // split boundaries so identifiers such as RTree don't create a language hit.
  const split = text.replace(/([a-z])([A-Z])|([A-Z])([A-Z][a-z])/gu,
    (_, left, right, acronym, word) => (left || acronym).toLowerCase() + ' ' + (right || word).toLowerCase());
  return tokens(split).map(word => isSingleLetterLanguage(word) ? word : word.toLowerCase());
}

function terms(text) {
  return searchTokens(text).map(stemOf).filter(Boolean);
}

// Keep short words and digits when matching a folder as a phrase. In
// particular, the regular keyword tokenizer drops the 2 in “модуль 2”.
function folderPhrase(text) {
  return ' ' + tokens(text.normalize('NFC').toLowerCase()).map(word => stemOf(word.replace(/иях$/u, 'ии')) || word).join(' ') + ' ';
}

function mentionsFolder(phrase, part) {
  const label = folderPhrase(part);
  if (phrase.includes(label)) return true;
  const numbered = /^ (\p{L}+) (\d+) $/u.exec(label);
  return numbered && phrase.includes(' ' + numbered[2] + ' ' + numbered[1] + ' ');
}

// Keep punctuation and word endings in explicit paths. Only numbered
// modules have alternative spellings such as “2 модуле” and “модуль 2”.
function folderName(part) {
  return part.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ')
    .replace(/^(\d+) (модул[ьяею]|module)(?= |$)/u, '$2 $1')
    .replace(/^модул[яею] (?=\d)/u, 'модуль ');
}

function folderScope(query) {
  const strict = /(?:только|исключительно)\s+(?:в|из|по)\s+|\bonly\s+(?:in|from|under)\s+(?:the\s+)?/iu.exec(query) ||
    (LIST_REQUESTS.some(pattern => pattern.test(query)) &&
      /(?:^|\s)(?:в|из|in|under|from)\s+(?:the\s+)?(?=(?:папк[еи]|каталог[ае]|folder|directory)\s)/iu.exec(query));
  if (!strict) return { phrase: /\d/u.test(query) ? folderPhrase(query) : '' };
  const prefix = query.slice(0, strict.index).trim();
  const scope = query.slice(strict.index + strict[0].length).trim();
  const name = scope.replace(/^(?:папк[аеиу]|каталог[аеу]?|folder|directory)\s+/iu, '');
  const quoted = /^["«“]([^"»”]+)["»”]/u.exec(name);
  const requested = (quoted?.[1] ?? name.replace(/[.!?]+$/u, '')).split('/').map(folderName);
  // “Only in spring” can be ordinary prose. A named folder, path or module
  // is an explicit restriction even when missing or completely unchecked.
  const explicit = name !== scope || !!quoted || requested.length > 1 || /^(?:модуль|module) \d+/u.test(requested[0]);
  function match(path) {
    const actual = path.map(folderName);
    let best = [];
    for (let i = 0; i <= path.length - requested.length; i++) {
      if (!requested.every((label, j) => {
        const part = actual[i + j];
        if (part === label) return true;
        // A leading restriction can be followed by the user's question.
        return !prefix && !quoted && j === requested.length - 1 &&
          label.startsWith(part) && /^[\s,:]/u.test(label.slice(part.length));
      })) continue;
      const parts = path.slice(i, i + requested.length);
      if (!best.length || parts.at(-1).length > best.at(-1).length) best = parts;
    }
    return best;
  }
  return { match, explicit, prefix };
}

const TREE_REQUEST = /(?:дерево|структур[ау]) (?:папок|каталогов|базы знаний)|(?:folder|directory) (?:tree|structure)/iu;
const LIST_REQUESTS = [
  /(?:какие|список|перечисли|покажи) (?:файл|папк|подпапк)|(?:что|файлы) (?:есть )?в папке|(?:структур[ау]|содержимое) папки/iu,
  /(?:list|what|which) (?:the |are the )?(?:files|folders|subfolders)|what(?:'s| is) in (?:the )?folder/iu,
];

// Drop conversational scaffolding only from queries, never from the stored passages.
const FILLERS = new Set(terms(
  'find locate найди покажи about tell show give explain describe please thanks thank hello hi much more detail think ' +
  'привет здравствуй спасибо пожалуйста давай хорошо понятно понял ладно ага дела ' +
  'скажи расскажи рассказать подскажи ответь объясни предложи опиши думаешь можешь подробнее поподробнее ' +
  'такое таким почему каким каких каков которых который нашему нашего нашем будет можно это еще'
));

const CONTEXT_WORDS = new Set(terms('тебя тебе твой твоем сейчас контекст база базе базы знаний память памяти context knowledge base memory currently'));

function queryTokens(query) {
  // Keep the original inflection for embeddings, but count a repeated stem only once.
  const unique = new Map();
  const words = searchTokens(query);
  for (const word of words) {
    const stem = stemOf(word);
    if (stem && !FILLERS.has(stem) && !unique.has(stem)) unique.set(stem, word);
    if (unique.size === 256) break;
  }
  // Asking what the assistant already sees shouldn't inject new material.
  if (words.some(word => ['тебя', 'тебе', 'твой', 'твоем', 'твоём', 'your'].includes(word)) &&
    [...unique.keys()].every(word => CONTEXT_WORDS.has(word))) unique.clear();
  return unique;
}

function queryTerms(query) {
  return [...queryTokens(query).keys()];
}

function overlap(chunk, words) {
  let matches = 0;
  for (const word of words) if (chunk.frequencies.has(word)) matches++;
  return matches;
}

// A three-letter stem is ambiguous. Use inflections as corroborating evidence
// for a semantic hit, never as an independent BM25 or full-coverage match.
function relatedForms(chunk, words) {
  let matches = 0;
  for (const word of words) {
    if (chunk.frequencies.has(word)) continue;
    const root = word.replace(SHORT_NOUN, '$1');
    if (root.length !== 3 || !/^[а-я]+$/u.test(root)) continue;
    if (['', 'а', 'е', 'у', 'я', 'ы', 'и'].some(ending => chunk.frequencies.has(root + ending))) matches++;
  }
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

function searchTitle({ name, memory }) {
  return memory ? name : path.parse(name).name;
}

function documentFields({ memory, automatic, enabled, updatedAt, folderPath, folderKey, fileStamp, fileIdentity, obsidian } = {}) {
  if (memory === true) return { memory, enabled: enabled !== false, updatedAt, ...(automatic === true && { automatic }) };
  if (folderPath && !validFolderPath(folderPath)) throw new Error('Invalid knowledge folder');
  return { enabled: enabled !== false, ...(folderPath && { folderPath, folderKey }), ...(fileStamp && { fileStamp, fileIdentity }),
    ...(obsidian === true && { obsidian: true }) };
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
  constructor(directory, options) {
    this.directory = directory;
    this.store = new KnowledgeStore(directory, options);
    this.documents = new Map();
    this.index = new Map();
    this.chunkCount = 0;
    this.totalLength = 0;
    this.revision = 0;
  }

  async load() {
    const { records, unreadable, extension } = await this.store.load();
    this.vectorExtension = extension;
    this.documents.clear();
    this.index.clear();
    this.totalLength = this.chunkCount = 0;
    this.revision++;
    for (const { id, revision, data } of records) {
      this.indexDocument(id, data.name, data.text, data.profileId, data, revision);
      // Vault notes must be verified against the original after a restart.
      if (data.obsidian) this.documents.get(id).unavailable = true;
    }
    return unreadable;
  }

  read(id) { return this.store.read(id); }
  close() { return this.store.close(); }

  list() {
    return Array.from(this.documents.values(), ({ id, name, chars, profileId, folderPath, memory, automatic, enabled, updatedAt, linked, unavailable, obsidian }) => ({
      id, name, chars, profileId, enabled, ...(folderPath && { folderPath }), ...(memory && { memory, updatedAt }),
      ...(automatic && { automatic }), ...(linked && { linked: true }), ...(unavailable && { unavailable: true }),
      ...(obsidian && { obsidian: true }),
    })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async add(name, text, profileId = GLOBAL_MATERIAL_PROFILE, options) {
    return this.#store(randomUUID(), name, text, profileId, options);
  }

  // The previous importer saved no filesystem IDs. On the first rescan,
  // recover a renamed file only if exactly one missing copy matches in full.
  matchLegacyFile(missing, text) {
    const candidates = missing.filter(doc => doc.chars === text.length);
    if (!candidates.length) return;
    const chunks = [...excerpts(text)];
    const matches = candidates.filter(doc => doc.chunks.length === chunks.length &&
      chunks.every((chunk, index) => doc.chunks[index].text === chunk));
    if (matches.length === 1) return matches[0];
  }

  async importFile({ previous, name, folderPath, stamp, identity }, text, profileId, folderKey, enabled, obsidian) {
    if (previous && (previous.memory || this.documents.get(previous.id) !== previous ||
        previous.profileId !== profileId || previous.folderKey !== folderKey)) {
      throw new Error('Knowledge base item not found.');
    }
    return this.#store(previous?.id ?? randomUUID(), name, text, profileId,
      { folderPath, folderKey, fileStamp: stamp, fileIdentity: identity, enabled, obsidian });
  }

  setUnavailable(doc, unavailable) {
    if (doc.obsidian && !!doc.unavailable !== unavailable) this.revision++;
    doc.unavailable = unavailable;
  }

  // The text, title and vectors are unchanged when just the containing
  // directory moves. Preserve the cached extraction, including expensive OCR.
  async relabelFile({ previous, folderPath, identity }, enabled = previous.enabled) {
    const { id, name } = previous;
    const updated = await this.store.patch(id, { folderPath, fileIdentity: identity, enabled });
    // An offline copy may only remain in memory. Keep it removable with its root.
    if (!updated && !previous.unavailable) throw new Error('Knowledge base item not found.');
    previous.enabled = enabled;
    previous.fileIdentity = identity;
    previous.folderPath = folderPath;
    previous.folderTerms = new Set(terms(folderPath));
    for (const chunk of previous.chunks) chunk.name = folderPath + '/' + name;
    this.revision++;
  }

  async updateMemory(id, name, text, enabled) {
    const previous = this.documents.get(id);
    if (!previous?.memory) throw new Error('Memory not found.');
    const automatic = previous.automatic && previous.chunks[0].text === text;
    return this.#store(id, name, text, previous.profileId, { memory: true, enabled, automatic });
  }

  async setEnabled(id, enabled, profileId) {
    const document = this.documents.get(id);
    if (!document || document.profileId !== profileId) throw new Error('Knowledge base item not found.');
    if (typeof enabled !== 'boolean') throw new TypeError('Invalid search selection.');
    if (document.enabled === enabled) return;
    // Chunks overlap. Keep the saved text intact and reuse both search indexes.
    if (!await this.store.patch(id, { enabled })) throw new Error('Knowledge base item not found.');
    document.enabled = enabled;
    this.revision++;
  }

  async #store(id, name, text, profileId, options) {
    const metadata = documentFields({ ...options, updatedAt: Date.now() });
    if (metadata.memory && (!text.trim() || text.length > MEMORY_LIMIT)) throw new Error('Enter a memory of up to 1,200 characters.');
    const revision = await this.store.put(id, { name, text, profileId, ...metadata });
    this.#unindex(id);
    this.indexDocument(id, name, text, profileId, metadata, revision);
    return id;
  }

  async remove(id) {
    await this.store.remove(id);
    this.#unindex(id);
  }

  #unindex(id) {
    const document = this.documents.get(id);
    if (!document) return;
    this.documents.delete(id);
    this.revision++;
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

  indexDocument(id, name, text, profileId, metadata, contentRevision) {
    const fields = documentFields(metadata);
    const prefix = fields.folderPath ? fields.folderPath + '/' : '';
    const source = prefix + name;
    const titleTerms = terms(searchTitle({ name, memory: fields.memory }));
    const folderTerms = new Set(terms(prefix));
    const chunks = [];
    let length = 0;
    for (const textChunk of excerpts(text)) {
      const chunkTerms = [...titleTerms, ...terms(textChunk)];
      // Preserve whole identifiers for a lowercase query such as binarysearch.
      for (const identifier of textChunk.match(/(?<![A-Za-z])[A-Za-z]*[a-z][A-Z][A-Za-z]*/gu) || []) {
        const word = stemOf(identifier.toLowerCase());
        if (word) chunkTerms.push(word);
      }
      const chunk = { documentId: id, name: source, number: chunks.length + 1, text: textChunk, length: chunkTerms.length, frequencies: new Map() };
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
    this.documents.set(id, { id, name, contentRevision, folderTerms, chars: text.length, chunks, length, profileId, ...fields });
    this.revision++;
  }

  searchableIds(profileId, query) {
    return this.searchPlan(profileId, query).documentIds;
  }

  searchPlan(profileId, query, { includeMemory = true } = {}) {
    const ids = new Set(), matching = new Set(), labels = new Set();
    const { match, phrase, explicit, prefix } = folderScope(query);
    const matches = new Map();
    let best = 0;
    for (const doc of this.documents.values()) {
      if (profileId !== undefined && doc.profileId !== profileId) continue;
      if (!includeMemory && (doc.memory || doc.obsidian)) continue;
      if (doc.obsidian && doc.unavailable) continue;
      if (doc.enabled !== false) ids.add(doc.id);
      if ((!match && !phrase) || !doc.folderPath) continue;
      if (!matches.has(doc.folderPath)) {
        const path = doc.folderPath.split('/');
        const parts = match ? match(path) : path.filter(part =>
          /\d/u.test(part) && /\p{L}/u.test(part) && mentionsFolder(phrase, part));
        for (const part of parts) for (const term of terms(part)) labels.add(term);
        matches.set(doc.folderPath, match ? folderName(parts.at(-1) ?? '').length : parts.length);
      }
      const score = matches.get(doc.folderPath);
      if (!score || (match && score < best)) continue;
      if (match && score > best) {
        best = score;
        matching.clear();
      }
      if (doc.enabled !== false) matching.add(doc.id);
    }
    // An explicit missing or unchecked folder must not fall back to a different one.
    if (!labels.size && !best && !explicit) return { documentIds: ids, query };
    const scoped = { documentIds: matching, query, strict: !!match };
    if (!matching.size) return scoped;

    // Prefer a named module on equal evidence. A stronger passage elsewhere
    // (or no lexical evidence at all) warrants a profile-wide content search.
    const topic = queryTokens(query);
    const beforeScope = prefix && queryTokens(prefix);
    for (const term of labels) if (!beforeScope || !beforeScope.has(term)) topic.delete(term);
    if (match) {
      for (const term of terms('только исключительно папка каталог only folder directory under')) topic.delete(term);
    }
    if (!topic.size) return scoped;
    if (match) return { ...scoped, query: [...topic.values()].join(' ') };
    if (matching.size === ids.size) return scoped;
    let within = 0, outside = 0;
    const counts = new Map();
    for (const term of topic.keys()) {
      for (const chunk of this.index.get(term)?.keys() || []) {
        if (!ids.has(chunk.documentId)) continue;
        const count = (counts.get(chunk) || 0) + 1;
        counts.set(chunk, count);
        if (matching.has(chunk.documentId)) within = Math.max(within, count);
        else outside = Math.max(outside, count);
      }
    }
    if (within && within >= outside) return scoped;
    return { documentIds: ids, query: [...topic.values()].join(' ') };
  }

  // A directory question needs a listing, not five unrelated file contents.
  // Build it on demand so removed or excluded documents cannot linger in it.
  folderListing(query, documentIds, limit) {
    const tree = TREE_REQUEST.test(query);
    if (!tree && !LIST_REQUESTS.some(pattern => pattern.test(query))) return [];
    const phrase = folderPhrase(query);
    const entries = [];
    let best = 0;
    for (const id of documentIds) {
      const doc = this.documents.get(id);
      if (!doc?.folderPath || doc.enabled === false) continue;
      const score = doc.folderPath.split('/').filter(part => mentionsFolder(phrase, part)).length;
      if (!tree && score === 0) continue;
      best = Math.max(best, score);
      entries.push({ score, path: doc.folderPath + '/' + doc.name });
    }
    let paths = entries.filter(entry => entry.score === best).map(entry => entry.path).sort();
    // In a large collection, show the branches before one long directory
    // consumes the entire excerpt budget.
    if (paths.reduce((size, name) => size + name.length + 1, 0) > limit * CHUNK_SIZE) {
      const folders = new Set(paths.map(name => name.slice(0, name.lastIndexOf('/') + 1)));
      const ordered = [...folders].sort((a, b) => a.split('/').length - b.split('/').length);
      paths = ordered.concat(paths);
    }
    const results = [];
    for (const path of paths) {
      const name = path.split('/', 1)[0] + '/';
      const last = results.at(-1);
      if (last?.name === name && last.text.length + path.length < CHUNK_SIZE - 2) {
        last.text += '\n' + path;
      } else if (results.length < limit) {
        results.push({ name, number: results.length + 1, text: path.slice(0, CHUNK_SIZE - 2) });
      } else {
        last.text += '\n…';
        break;
      }
    }
    return results;
  }

  rank(query, documentIds, alternatives) {
    if (!documentIds) ({ query, documentIds } = this.searchPlan(undefined, query));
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
    // Folder labels can corroborate a passage, but by themselves they
    // cannot make every chunk in a misleadingly named subtree a match.
    const hints = new Map();
    for (const [chunk, score] of scores) {
      const doc = this.documents.get(chunk.documentId);
      if (!doc.folderPath) continue;
      if (!hints.has(doc)) hints.set(doc, words.filter(word => doc.folderTerms.has(word)));
      const extra = hints.get(doc).filter(word => !chunk.frequencies.has(word)).length;
      if (extra) {
        scores.set(chunk, score * 1.15);
        hits.set(chunk, hits.get(chunk) + extra);
      }
    }
    // Keep unknown words in the denominator. One generic hit in a multi-topic question
    // should not become a perfect match just because no other word was indexed.
    const required = Math.min(4, Math.floor(words.length / 2) + 1);
    const candidates = Array.from(scores.keys()).filter(chunk => hits.get(chunk) >= required)
      .sort((a, b) => scores.get(b) - scores.get(a));
    const keywords = new Set(words);
    const ranked = [];
    for (const chunk of candidates.slice(0, 48)) {
      if (ranked.length && scores.get(chunk) < scores.get(ranked[0]) * 0.4) break;
      if (hits.get(chunk) === 2 && words.length > 2 && !nearbyTerms(chunk, keywords) &&
          !hints.get(this.documents.get(chunk.documentId))?.length) continue;
      ranked.push(chunk);
      if (ranked.length === 12) break;
    }
    // Sparse matching is useful for proposing candidates to the pair model,
    // but never qualifies a document or personal memory on its own.
    if (alternatives && !ranked.length) {
      const pairs = [...scores.keys()].filter(chunk => hits.get(chunk) >= 2 && !this.documents.get(chunk.documentId)?.memory);
      pairs.sort((a, b) => scores.get(b) - scores.get(a));
      alternatives.push(...pairs.slice(0, 4));
    }
    return ranked;
  }

  search(query) {
    return this.rank(query).slice(0, 5).map(({ name, number, text }) => ({ name, number, text }));
  }
}

module.exports = { KnowledgeBase, searchTitle, documentFields, excerpts, GLOBAL_MATERIAL_PROFILE, MEMORY_LIMIT, queryTerms, queryTokens, overlap, relatedForms };
