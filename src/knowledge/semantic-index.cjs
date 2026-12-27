const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { setImmediate: yieldToApp } = require('node:timers/promises');
const { DIMENSIONS, REVISION, vectorKey, offer } = require('./vector-format.cjs');
const { searchTitle, queryTerms, overlap, relatedForms } = require('./library.cjs');
const { ParaphraseSearch } = require('./paraphrases.cjs');

const BATCH_SIZE = 8;
const SEARCH_LIMIT = 12;
const MIN_SIMILARITY = 0.785;
const SHORT_PASSAGE_MAX_TERMS = 8;
const SHORT_PASSAGE_SIMILARITY = 0.865;
const MAX_DISTANCE_FROM_BEST = 0.025;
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

function relevant({ chunk, similarity, memory }, words, mean, supported, runnerUp, profileMean) {
  // A short note must stand on its own. For a detailed note compare its
  // semantic lead with the rest of the selected profile, as for a file.
  const short = chunk.frequencies.size <= SHORT_PASSAGE_MAX_TERMS;
  if (memory && !short) mean = profileMean;
  if (similarity >= STRONG_SIMILARITY) return true;
  const lift = similarity - mean;
  const shared = overlap(chunk, words);
  if (shared && shared === words.length) return true;
  // Reject isolated keyword hits that do not identify the subject.
  const forms = words.length <= 2 ? relatedForms(chunk, words) : 0;
  const corroborated = overlap(chunk, supported) > 0;
  if (short && (memory || shared === 1) && shared < 2 && !corroborated &&
      !forms && similarity < SHORT_PASSAGE_SIMILARITY) return false;
  // For longer questions a single common term can dominate a whole group
  // of passages. Route marginal matches to passage-level verification.
  const distinctive = words.length <= 2 || similarity >= 0.85;
  // Without lexical confirmation, a cluster of similar alternatives is
  // insufficient even if it stands out from unrelated documents.
  if (distinctive && similarity >= 0.82 && lift >= 0.05 && similarity - runnerUp >= MAX_DISTANCE_FROM_BEST) return true;
  // An ambiguous three-letter stem can corroborate a short query. It cannot
  // supply the missing subject of a longer one.
  if (similarity >= 0.8 && lift >= 0.03 && shared + forms >= Math.min(3, words.length / 2)) return true;
  if (!shared) return false;
  return distinctive && words.length <= 3 && similarity >= 0.82 && lift >= 0.035 && corroborated;
}

function select(candidates, words, mean, profileMean = mean) {
  const strong = candidates.filter(row => row.similarity >= MIN_SIMILARITY);
  const supported = supportedTerms(strong, words);
  const ranked = strong.filter(row => relevant(row, words, mean, supported, strong[1]?.similarity ?? 0, profileMean));
  const cutoff = (ranked[0]?.similarity ?? 0) - MAX_DISTANCE_FROM_BEST;
  return ranked.slice(0, SEARCH_LIMIT).filter(row => row.similarity >= cutoff);
}

class SemanticIndex {
  constructor({ documents, directory, onChange, store, hardwareAcceleration = true }) {
    this.hardwareAcceleration = hardwareAcceleration;
    this.documents = documents;
    this.store = store;
    this.indexed = new WeakSet();
    this.model = path.join(directory, REVISION);
    this.onChange = onChange;
    this.vectors = new Map();
    this.uncached = new Set();
    this.requests = new Map();
    this.paraphrases = new ParaphraseSearch((texts, query) => this.embed(texts, query));
    this.sequence = 0;
    this.status = 'idle';
    this.rerankerStatus = 'idle';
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
      () => this.setStatus(!this.documents.size ? 'idle' : this.uncached.size ? 'partial' : 'ready'),
      () => { if (!this.closed) this.setStatus(this.vectors.size ? 'partial' : 'unavailable'); },
    ).finally(() => {
      this.indexing = null;
      if (this.status === 'ready' && this.vectors.size < this.documents.size) this.refresh();
    });
  }

  async indexAll() {
    const cached = await this.store?.vectorKeys().catch(() => undefined);
    let incomplete = false;
    let sliceStart = performance.now();
    documents: for (const [id, document] of this.documents) {
      if (performance.now() - sliceStart > 8) {
        await yieldToApp();
        sliceStart = performance.now();
      }
      if (this.closed) return;
      if (this.documents.get(id) !== document) continue;
      if (this.indexed.has(document) && this.vectors.has(id) && !this.uncached.has(id)) continue;
      const title = searchTitle(document);
      const passages = document.chunks.map(chunk => title + '\n' + chunk.text);
      const key = vectorKey(passages);
      const entry = cached?.get(id);
      // The normal case holds a digest per document, not a second copy of the vectors.
      let value = key;
      if (entry?.signature !== key || entry.count !== passages.length) {
        let vectors = this.indexed.has(document) && this.uncached.has(id) && this.vectors.get(id);
        if (!vectors) {
          vectors = new Float32Array(passages.length * DIMENSIONS);
          for (let offset = 0; offset < passages.length; offset += BATCH_SIZE) {
            if (this.documents.get(id) !== document || this.closed) break;
            const texts = passages.slice(offset, offset + BATCH_SIZE);
            let batch;
            try { batch = await this.embed(texts); }
            catch (error) {
              // Stop on a failed model load. A single bad input, however,
              // should not prevent later documents from becoming searchable.
              if (!error.inputFailed) throw error;
              incomplete = true;
              continue documents;
            }
            if (batch.length !== texts.length * DIMENSIONS || !batch.every(Number.isFinite)) {
              incomplete = true;
              continue documents;
            }
            this.setStatus('indexing');
            vectors.set(batch, offset * DIMENSIONS);
          }
        }
        if (this.documents.get(id) !== document || this.closed) continue;
        if (!this.store) value = vectors;
        else {
          const stored = await this.store.putVectors(id, document.contentRevision, key, vectors).catch(() => undefined);
          if (stored === false) {
            if (this.documents.get(id) !== document || this.closed) continue;
            // A different connection changed the document. Re-embedding this
            // stale copy cannot fix it, so stop automatic retries until reload.
            incomplete = true;
            continue;
          }
          // Keep new passages searchable if persisting their cache failed.
          if (!stored) value = vectors;
        }
      }
      if (this.documents.get(id) !== document || this.closed) continue;
      if (this.store && typeof value !== 'string') this.uncached.add(id);
      else this.uncached.delete(id);
      this.indexed.add(document);
      this.vectors.set(id, value);
    }
    if (incomplete) throw new Error('Some documents could not be indexed.');
  }

  async remove(id) {
    // Document replacement and deletion cascade to its stored vectors atomically.
    this.vectors.delete(id);
    this.uncached.delete(id);
    if (!this.documents.size && !this.indexing) this.setStatus('idle');
  }

  embed(texts, query = false) {
    if (this.closed) return Promise.reject(new Error('The local search model is closed.'));
    if (!this.worker) {
      const worker = new Worker(require.resolve('./embedding-model.cjs'), { workerData: { directory: this.model, hardwareAcceleration: this.hardwareAcceleration } });
      this.worker = worker;
      worker.on('message', ({ id, vectors, scores, error, inputFailed, downloading, rerankerStatus }) => {
        if (this.worker !== worker) return;
        if (rerankerStatus) {
          this.rerankerStatus = rerankerStatus;
          this.onChange();
          return;
        }
        if (downloading) { this.setStatus('downloading'); return; }
        const request = this.requests.get(id);
        if (!request) return;
        this.requests.delete(id);
        if (error) {
          if (!this.indexing) this.setStatus(this.vectors.size ? 'partial' : 'unavailable');
          request.reject(Object.assign(new Error(error), { inputFailed }));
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
    this.rerankerStatus = 'idle';
    for (const request of this.requests.values()) request.reject(error);
    this.requests.clear();
  }

  async nearest(vector, documentIds, signal) {
    if (this.store) {
      const scope = [];
      const snapshot = new Map();
      for (const [id, key] of this.vectors) {
        if (documentIds && !documentIds.has(id)) continue;
        const doc = this.documents.get(id);
        if (!doc || doc.enabled === false || !this.indexed.has(doc)) continue;
        snapshot.set(id, doc);
        const source = typeof key === 'string' ? { key, revision: doc.contentRevision } : { vectors: key };
        scope.push({ id, memory: !!doc.memory, ...source });
      }
      if (!scope.length) return;
      const result = await this.store.search(vector, scope);
      if (signal.aborted || this.closed) return;
      for (const [id, doc] of snapshot) {
        if (this.documents.get(id) !== doc || doc.enabled === false) return;
      }
      for (const row of [...result.references, ...result.memories]) {
        row.chunk = snapshot.get(row.chunk.id).chunks[row.chunk.position];
      }
      return result;
    }

    // Standalone indexes can run entirely in memory without a profile database.
    const references = [], memories = [];
    const profileMean = new Float64Array(DIMENSIONS);
    let total = 0, passages = 0, noteTotal = 0, notes = 0;
    let sliceStart = performance.now();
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
        if (document.memory) {
          notes++;
          noteTotal += similarity;
          offer(memories, similarity, chunk, vectors, offset, true);
        } else {
          passages++;
          total += similarity;
          offer(references, similarity, chunk, vectors, offset, false);
        }
        // Share the Electron thread with audio, input and cancellation.
        if ((passages + notes) % 512 === 0 && performance.now() - sliceStart >= 5) {
          await yieldToApp();
          if (signal.aborted || this.closed) return;
          sliceStart = performance.now();
          if (this.documents.get(id) !== document || document.enabled === false) break;
        }
      }
    }
    return { references, memories, profileMean, total, passages, noteTotal, notes };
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
      const result = await Promise.race([this.nearest(vector, documentIds, controller.signal), deadline]);
      if (!result || this.closed) return [];
      const { references, memories, profileMean, total, passages, noteTotal, notes } = result;
      if (!references.length && !memories.length) return [];
      const words = queryTerms(query);
      // Keep separate shortlists so that a large file cannot evict
      // a matching note or vice versa.
      const mean = passages ? total / passages : 0;
      const ranked = select(references, words, mean);
      const personal = select(memories, words, notes ? noteTotal / notes : 0, (total + noteTotal) / (passages + notes));
      const nearest = references[0];
      if (passages) {
        for (let i = 0; i < DIMENSIONS; i++) profileMean[i] /= passages;
      }
      if (shortlist && nearest && words.length && words.length <= 24) {
        shortlist.direct = references.slice(0, words.length === 1 ? 6 : 13).map(row => row.chunk);
        shortlist.lift = nearest.similarity - mean;
        shortlist.lead = nearest.similarity - (references[1]?.similarity ?? nearest.similarity);
        if (this.worker && passages > 1) {
          const extra = this.paraphrases.neighbors(vector, references, profileMean, controller.signal);
          const neighbors = await Promise.race([extra.catch(() => []), deadline]) || [];
          shortlist.centered = neighbors.map(row => row.chunk);
          if (neighbors.length > 1) {
            shortlist.centeredScore = neighbors[0].score;
            shortlist.centeredLead = neighbors[0].score - neighbors[1].score;
          }
        }
      }
      if (!ranked.length && allowParaphrases && nearest && (passages === 1 || nearest.similarity - mean >= 0.025)) {
        const search = this.paraphrases.find(query, vector, references, passages > 1 ? profileMean : null, controller.signal);
        const hits = (await Promise.race([search.catch(() => []), deadline])) || [];
        return [...hits, ...personal.map(row => row.chunk)];
      }
      return [...ranked, ...personal].sort((a, b) => b.similarity - a.similarity).map(row => row.chunk);
    } catch {
      if (!this.closed) this.setStatus(this.vectors.size ? 'partial' : 'unavailable');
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
