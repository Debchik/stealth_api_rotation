const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { DIMENSIONS, REVISION } = require('./embedding-model.cjs');
const { queryTerms, overlap, relatedForms } = require('./library.cjs');
const { ParaphraseSearch } = require('./paraphrases.cjs');

const BATCH_SIZE = 8;
const SEARCH_LIMIT = 12;
const MIN_SIMILARITY = 0.785;
const CANDIDATE_FLOOR = 0.72;
const MAX_DISTANCE_FROM_BEST = 0.025;
const SHORT_PASSAGE_MAX_TERMS = 8;
const SHORT_PASSAGE_SIMILARITY = 0.865;
// E5 often gives unrelated passages similar scores. Require a clear lead over
// the whole profile, corroborating words or a very high absolute similarity.
const STRONG_SIMILARITY = 0.89;

// A lone keyword can help with a paraphrase when the same word occurs in
// a majority of the nearest passages and the passage itself stands out.
function supportedTerms(candidates, words) {
  const nearest = candidates.slice(0, 8);
  if (nearest.length < 8) return [];
  return words.filter(word => nearest.filter(({ chunk }) => chunk.frequencies.has(word)).length > nearest.length / 2);
}

function relevant({ chunk, similarity }, words, mean, supported, runnerUp) {
  if (similarity >= STRONG_SIMILARITY) return true;
  const lift = similarity - mean;
  const shared = overlap(chunk, words);
  if (shared && shared === words.length) return true;
  // Apply the same evidence thresholds to files and notes. Inflected short
  // nouns can support a short query but cannot replace a missing subject.
  const forms = words.length <= 2 ? relatedForms(chunk, words) : 0;
  const corroborated = overlap(chunk, supported) > 0;
  if (chunk.frequencies.size <= SHORT_PASSAGE_MAX_TERMS && shared < 2 &&
      !corroborated && !forms && similarity < SHORT_PASSAGE_SIMILARITY) return false;
  // For longer questions a single common term can dominate a whole group
  // of passages. Route marginal matches to passage-level verification.
  const distinctive = words.length <= 2 || similarity >= 0.85;
  // Without lexical confirmation, a cluster of similar alternatives is
  // insufficient even if it stands out from unrelated documents.
  if (distinctive && similarity >= 0.82 && lift >= 0.05 && similarity - runnerUp >= MAX_DISTANCE_FROM_BEST) return true;
  if (similarity >= 0.8 && lift >= 0.03 && shared + forms >= Math.min(3, words.length / 2)) return true;
  if (!shared) return false;
  return distinctive && words.length <= 3 && similarity >= 0.82 && lift >= 0.035 && corroborated;
}

class SemanticIndex {
  constructor({ documents, directory, onChange }) {
    this.documents = documents;
    this.cache = path.join(directory, 'vectors');
    this.model = path.join(directory, REVISION);
    this.onChange = onChange;
    this.vectors = new Map();
    this.requests = new Map();
    this.paraphrases = new ParaphraseSearch((texts, query) => this.embed(texts, query));
    this.sequence = 0;
    this.status = 'idle';
  }

  setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.onChange();
  }

  refresh() {
    if (this.closed || this.indexing) return;
    if (!this.documents.size) { this.setStatus('idle'); return; }
    this.setStatus('indexing');
    this.indexing = this.indexAll().then(
      () => this.setStatus(this.documents.size ? 'ready' : 'idle'),
      () => { if (!this.closed) this.setStatus('unavailable'); },
    ).finally(() => {
      this.indexing = null;
      if (this.status === 'ready' && this.vectors.size < this.documents.size) this.refresh();
    });
  }

  async indexAll() {
    await fs.mkdir(this.cache, { recursive: true, mode: 0o700 });
    for (const [id, document] of this.documents) {
      if (this.closed) return;
      if (this.vectors.has(id)) continue;
      const { searchTitle, chunks } = document;
      const passages = chunks.map(chunk => `${searchTitle}\n${chunk.text}`);
      const hash = createHash('sha256').update(REVISION).update(JSON.stringify(passages)).digest();
      const target = path.join(this.cache, `${id}.bin`);
      const cached = await fs.readFile(target).catch(() => null);
      const length = chunks.length * DIMENSIONS;
      let vectors;
      if (cached?.length === hash.length + length * Float32Array.BYTES_PER_ELEMENT && cached.subarray(0, hash.length).equals(hash)) {
        vectors = new Float32Array(cached.buffer, cached.byteOffset + hash.length, length);
      } else {
        vectors = new Float32Array(length);
        for (let offset = 0; offset < passages.length && this.documents.get(id) === document; offset += BATCH_SIZE) {
          const batch = await this.embed(passages.slice(offset, offset + BATCH_SIZE));
          this.setStatus('indexing');
          vectors.set(batch, offset * DIMENSIONS);
        }
        if (this.documents.get(id) !== document || this.closed) continue;
        const temporary = `${target}.${randomUUID()}.tmp`;
        try {
          await fs.writeFile(temporary, Buffer.concat([hash, Buffer.from(vectors.buffer)]), { mode: 0o600, flag: 'wx' });
          if (this.documents.get(id) === document) await fs.rename(temporary, target);
        } finally {
          await fs.rm(temporary, { force: true }).catch(() => {});
        }
        if (this.documents.get(id) !== document) await fs.rm(target, { force: true }).catch(() => {});
      }
      if (this.documents.get(id) === document && !this.closed) this.vectors.set(id, vectors);
    }
  }

  async remove(id) {
    this.vectors.delete(id);
    await fs.rm(path.join(this.cache, `${id}.bin`), { force: true });
    if (!this.documents.size && !this.indexing) this.setStatus('idle');
  }

  embed(texts, query = false) {
    if (this.closed) return Promise.reject(new Error('The local search model is closed.'));
    if (!this.worker) {
      const worker = new Worker(require.resolve('./embedding-model.cjs'), { workerData: { directory: this.model } });
      this.worker = worker;
      worker.on('message', ({ id, vectors, scores, error, downloading }) => {
        if (downloading) { this.setStatus('downloading'); return; }
        const request = this.requests.get(id);
        if (!request) return;
        this.requests.delete(id);
        if (error) {
          if (!this.indexing) this.setStatus('unavailable');
          request.reject(new Error(error));
        } else {
          if (!this.indexing && this.status === 'downloading') this.setStatus('ready');
          request.resolve(scores === undefined ? vectors : scores);
        }
      });
      worker.on('error', error => this.fail(worker, error));
      worker.on('exit', () => this.fail(worker, new Error('The local search model stopped.')));
    }
    return this.request({ texts, query });
  }

  request(payload) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.requests.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...payload });
    });
  }

  async scorePairs(question, texts, until = Date.now() + 2000) {
    const timeout = until - Date.now();
    if (!this.worker || this.closed || timeout <= 0) return null;
    let timer;
    try {
      return await Promise.race([
        this.request({ question, texts, until }),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout); }),
      ]);
    } catch { return null; }
    finally { clearTimeout(timer); }
  }

  fail(worker, error) {
    if (this.worker !== worker) return;
    this.worker = null;
    for (const request of this.requests.values()) request.reject(error);
    this.requests.clear();
  }

  async search(query, documentIds, allowParaphrases = true, shortlist) {
    if (!this.vectors.size || this.status === 'downloading' || this.status === 'unavailable') return [];
    let timer;
    try {
      const controller = new AbortController();
      // A cached index can start without a worker. Give the first search
      // time to verify the local weights and initialize the native runtime.
      const timeout = this.worker ? 3000 : 7500;
      const deadline = new Promise(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, timeout);
      });
      const vector = await Promise.race([this.embed([query], true), deadline]);
      if (!vector) return [];
      const candidates = [];
      const profileMean = new Float64Array(DIMENSIONS);
      let passages = 0;
      let total = 0, count = 0;
      for (const [id, vectors] of this.vectors) {
        if (documentIds && !documentIds.has(id)) continue;
        const document = this.documents.get(id);
        if (!document || document.enabled === false) continue;
        for (const [index, chunk] of document.chunks.entries()) {
          const offset = index * DIMENSIONS;
          let similarity = 0;
          for (let column = 0; column < DIMENSIONS; column++) {
            const value = vectors[offset + column];
            similarity += value * vector[column];
            if (!document.memory) profileMean[column] += value;
          }
          if (!document.memory) passages++;
          total += similarity;
          count++;
          if (similarity >= CANDIDATE_FLOOR) candidates.push({ chunk, similarity, memory: document.memory, vectors, offset });
        }
      }
      if (!candidates.length) return [];
      const words = queryTerms(query);
      candidates.sort((a, b) => b.similarity - a.similarity);
      const strong = candidates.filter(row => row.similarity >= MIN_SIMILARITY);
      const supported = supportedTerms(strong, words);
      const ranked = strong.filter(candidate => relevant(candidate, words, total / count, supported, strong[1]?.similarity ?? 0));
      const nearest = candidates.find(row => !row.memory);
      if (passages) {
        for (let i = 0; i < DIMENSIONS; i++) profileMean[i] /= passages;
      }
      if (shortlist && nearest && words.length >= 2 && words.length <= 24) {
        const references = candidates.filter(row => !row.memory);
        shortlist.direct = references.slice(0, 13).map(row => row.chunk);
        if (this.worker && passages > 1) {
          const extra = this.paraphrases.neighbors(vector, references.slice(0, 64), profileMean, controller.signal);
          shortlist.centered = await Promise.race([extra.catch(() => []), deadline]) || [];
        }
      }
      if (!ranked.length && allowParaphrases && nearest && (passages === 1 || nearest.similarity - total / count >= 0.025)) {
        const search = this.paraphrases.find(query, vector, candidates, passages > 1 ? profileMean : null, controller.signal);
        return (await Promise.race([search.catch(() => []), deadline])) || [];
      }
      const cutoff = (ranked[0]?.similarity ?? 0) - MAX_DISTANCE_FROM_BEST;
      return ranked.slice(0, SEARCH_LIMIT).filter(({ similarity }) => similarity >= cutoff).map(({ chunk }) => chunk);
    } catch {
      if (!this.closed) this.setStatus('unavailable');
      return [];
    } finally { clearTimeout(timer); }
  }

  close() {
    this.closed = true;
    if (!this.worker) return;
    void this.worker.terminate();
    this.fail(this.worker, new Error('The local search model is closed.'));
  }
}

module.exports = { SemanticIndex };
