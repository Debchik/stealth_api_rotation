const path = require('node:path');
const { Worker } = require('node:worker_threads');

// Keep all SQLite and native vector work off the Electron main thread.
// The worker processes synchronous transactions in request order.
class KnowledgeStore {
  #worker;
  #pending = [];
  #closed = false;

  constructor(directory, { native = true } = {}) {
    this.directory = directory;
    this.file = path.join(path.basename(directory) === 'knowledge' ? path.dirname(directory) : directory, 'knowledge.sqlite');
    this.native = native;
  }

  #start() {
    const { file, directory, native } = this;
    const worker = new Worker(require.resolve('./knowledge-worker.cjs'), { workerData: { file, directory, native } });
    worker.on('message', ({ result, error }) => {
      const { resolve, reject } = this.#pending.shift();
      if (error) reject(Object.assign(new Error(error.message), error));
      else resolve(result);
      if (!this.#pending.length) worker.unref();
    });
    const fail = error => {
      this.#closed = true;
      for (const request of this.#pending.splice(0)) request.reject(error);
    };
    worker.on('error', fail);
    worker.on('exit', () => fail(new Error('Knowledge worker stopped.')));
    return worker;
  }

  async #call(method, ...args) {
    if (this.#closed) throw new Error('Knowledge base is closed.');
    const worker = this.#worker ??= this.#start();
    worker.postMessage({ method, args });
    worker.ref();
    return new Promise((resolve, reject) => this.#pending.push({ resolve, reject }));
  }

  load() { return this.#call('load'); }
  read(id) { return this.#call('read', id); }
  put(id, data) { return this.#call('put', id, data); }
  patch(id, fields) { return this.#call('patch', id, fields); }
  remove(id) { return this.#call('remove', id); }
  getSources() { return this.#call('getSources'); }
  setSources(records) { return this.#call('setSources', records); }
  vectorKeys() { return this.#call('vectorKeys'); }
  putVectors(id, revision, key, vectors) { return this.#call('putVectors', id, revision, key, vectors); }
  search(query, scope) { return this.#call('search', query, scope); }

  async close() {
    if (this.#closed) return;
    const closing = this.#worker && this.#call('close');
    this.#closed = true;
    await closing;
  }
}

module.exports = { KnowledgeStore };
