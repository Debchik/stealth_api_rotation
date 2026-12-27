const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { parentPort, workerData } = require('node:worker_threads');
const { downloadModelFile } = require('../speech/workers/model-download.cjs');

const { REVISION, DIMENSIONS } = require('./vector-format.cjs');
const MODEL_URL = `https://huggingface.co/Xenova/multilingual-e5-small/resolve/${REVISION}/`;
const MODEL_FILES = {
  'model.onnx': ['onnx/model_int8.onnx', 118054593, '4d24e2bc01a447951524466ef533e52944bf48509e6552810bcee1a2711cb02c'],
  'tokenizer.json': ['tokenizer.json', 17082730, '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'],
  'tokenizer_config.json': ['tokenizer_config.json', 443, 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b'],
};

async function matchesFile(file, size, checksum) {
  if ((await fs.stat(file).catch(() => null))?.size !== size) return false;
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex') === checksum;
}

// Keep the subject at the beginning and the question or value at the end.
function fitTokens(ids, limit) {
  if (ids.length <= limit) return ids;
  const head = Math.ceil(limit / 2);
  return [...ids.slice(0, head), ...ids.slice(ids.length - (limit - head))];
}

async function loadModel(directory, onDownload, onRerankerStatus) {
  const { Tokenizer } = require('@huggingface/tokenizers');
  const ort = require('onnxruntime-node');
  const { Tensor } = ort;
  const { inferenceSession } = require('../shared/onnx-device.cjs');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  for (const [file, [source, size, hash]] of Object.entries(MODEL_FILES)) {
    const target = path.join(directory, file);
    if (!await matchesFile(target, size, hash)) {
      onDownload();
      await downloadModelFile(MODEL_URL + source, target, [size, hash]);
    }
  }
  const [definition, config] = await Promise.all(['tokenizer.json', 'tokenizer_config.json']
    .map(file => fs.readFile(path.join(directory, file), 'utf8').then(JSON.parse)));
  const tokenizer = new Tokenizer(definition, config);
  // Core ML partitions quantized E5 into dozens of subgraphs. On macOS
  // transferring intermediate tensors costs more than running E5 on CPU.
  const session = await inferenceSession(ort, path.join(directory, 'model.onnx'), workerData.hardwareAcceleration && process.platform !== 'darwin',
    ({ last_hidden_state: hidden }, { input_ids: ids }) => hidden?.data?.length === ids.data.length * DIMENSIONS &&
      hidden.data.every(Number.isFinite) && hidden.data.some(value => value !== 0));
  const pad = BigInt(tokenizer.token_to_id(config.pad_token));
  const end = tokenizer.token_to_id(config.eos_token);
  const limit = config.model_max_length;

  function inputs(tokens) {
    const width = Math.max(...tokens.map(ids => ids.length));
    const shape = [tokens.length, width];
    const ids = new BigInt64Array(tokens.length * width).fill(pad);
    const masks = new BigInt64Array(ids.length);
    for (const [row, sequence] of tokens.entries()) {
      ids.set(sequence.map(BigInt), row * width);
      masks.fill(1n, row * width, row * width + sequence.length);
    }
    return {
      input_ids: new Tensor('int64', ids, shape),
      attention_mask: new Tensor('int64', masks, shape),
    };
  }

  function windows(prefix, text) {
    const { ids } = tokenizer.encode(prefix + text, { add_special_tokens: true });
    if (ids.length <= limit) return [{ ids, from: 0, to: ids.length }];
    // Repeat the task prefix and a little left context in each continuation.
    // Only pool new content. Count the prefix and final separator once each.
    const head = tokenizer.encode(prefix.trimEnd(), { add_special_tokens: true }).ids.slice(0, -1);
    const capacity = limit - head.length - 1;
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Invalid search model token limit.');
    const overlap = Math.min(32, Math.floor(capacity / 4));
    const parts = [];
    for (let start = 0;;) {
      const before = start ? head : [];
      const stop = Math.min(start + limit - before.length - 1, ids.length - 1);
      const final = stop === ids.length - 1;
      const tokens = [...before, ...ids.slice(start, stop), end];
      parts.push({ ids: tokens, from: start ? head.length + overlap : 0, to: tokens.length - (final ? 0 : 1) });
      if (final) return parts;
      start = stop - overlap;
    }
  }

  async function pool(rows) {
    const tokens = rows.map(row => row.ids);
    const feeds = inputs(tokens);
    const shape = feeds.input_ids.dims;
    const width = shape[1];
    const { last_hidden_state: hidden } = await session.run({
      ...feeds, token_type_ids: new Tensor('int64', new BigInt64Array(tokens.length * width), shape),
    });
    const data = hidden.data;
    for (const [row, { vector, from, to }] of rows.entries()) {
      for (let token = from; token < to; token++) {
        const offset = (row * width + token) * DIMENSIONS;
        for (let column = 0; column < DIMENSIONS; column++) vector[column] += data[offset + column];
      }
    }
  }

  async function embed(texts, query) {
    // Keeping the first batch intact preserves int8 scaling for short texts.
    const prefix = query ? 'query: ' : 'passage: ';
    const vectors = new Float32Array(texts.length * DIMENSIONS);
    const batches = [];
    for (const [i, text] of texts.entries()) {
      const vector = vectors.subarray(i * DIMENSIONS, (i + 1) * DIMENSIONS);
      for (const [j, part] of windows(prefix, text).entries()) {
        (batches[j] ??= []).push({ ...part, vector });
      }
    }
    for (const batch of batches) await pool(batch);
    for (let i = 0; i < vectors.length; i += DIMENSIONS) {
      const vector = vectors.subarray(i, i + DIMENSIONS);
      const magnitude = Math.hypot(...vector);
      if (magnitude > 0) for (let column = 0; column < DIMENSIONS; column++) vector[column] /= magnitude;
    }
    return vectors;
  }

  // Both pinned models use the same XLM-R vocabulary and pair separators.
  // Fetch only the weights. A missing or broken reranker must not disable E5.
  let scorer, loading = false, retryAt = 0, backoff = 30_000;
  function scorerFailed() {
    scorer = null;
    loading = false;
    retryAt = Date.now() + backoff;
    backoff = Math.min(backoff * 2, 300_000);
    onRerankerStatus('unavailable');
  }

  async function loadScorer() {
    loading = true;
    const file = path.join(directory, 'reranker-1427fd65.onnx');
    const checksum = [118620017, '1825907d6c1a9001ff78124780bbde20a614a8c3df3b63409cf3c72c6fe5c8b4'];
    const open = async () => {
      scorer = await inferenceSession(ort, file, workerData.hardwareAcceleration, ({ logits }) => Number.isFinite(logits?.data?.[0]));
      loading = false;
      onRerankerStatus('ready');
    };
    if (!await matchesFile(file, ...checksum)) {
      const url = 'https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1/resolve/' +
        '1427fd652930e4ba29e8149678df786c240d8825/onnx/model_qint8_arm64.onnx';
      // A slow download must not hold up the embedding queue or the first chat.
      onRerankerStatus('downloading');
      void downloadModelFile(url, file, checksum).then(open).catch(scorerFailed);
      return;
    }
    await open();
  }

  async function scorePairs(question, texts, until) {
    if (!scorer) {
      if (loading || Date.now() < retryAt) return null;
      await loadScorer().catch(scorerFailed);
      if (!scorer) return null;
    }
    const scores = [];
    const { ids: questionIds } = tokenizer.encode(question, { add_special_tokens: true });
    // Individual pairs keep int8 quantization independent of other candidates.
    for (const text of texts) {
      if (Date.now() >= until) return null;
      // XLM-R pairs are <s> question </s></s> passage </s>. Reserve at
      // least half the content budget for the passage when it needs it.
      const { ids: passage } = tokenizer.encode(text, { add_special_tokens: false });
      const reserved = Math.min(passage.length, Math.floor((limit - 4) / 2));
      const first = fitTokens(questionIds, limit - reserved - 2);
      const ids = text ? [...first, end, ...fitTokens(passage, limit - first.length - 2), end] : first;
      try {
        const { logits } = await scorer.run(inputs([ids]));
        if (!Number.isFinite(logits.data[0])) throw new Error('Invalid reranker score.');
        scores.push(logits.data[0]);
      } catch {
        const failed = scorer;
        scorerFailed();
        void failed.release().catch(() => {});
        return null;
      }
    }
    backoff = 30_000;
    return scores;
  }
  return { embed, scorePairs };
}

if (parentPort) {
  let model;
  let queue = Promise.resolve();
  parentPort.on('message', ({ id, texts, query, question, until }) => {
    queue = queue.then(async () => {
      try {
        model ||= await loadModel(workerData.directory,
          () => parentPort.postMessage({ downloading: true }),
          rerankerStatus => parentPort.postMessage({ rerankerStatus }));
        if (question !== undefined) {
          const scores = await model.scorePairs(question, texts, until).catch(() => null);
          parentPort.postMessage({ id, scores });
          return;
        }
        const vectors = await model.embed(texts, query);
        parentPort.postMessage({ id, vectors }, [vectors.buffer]);
      } catch (error) {
        parentPort.postMessage({ id, error: error.message, inputFailed: !!model });
      }
    });
  });
}

async function hasCachedModel(directory) {
  for (const [file, [, size, hash]] of Object.entries(MODEL_FILES)) {
    if (!await matchesFile(path.join(directory, file), size, hash)) return false;
  }
  return true;
}

module.exports = { REVISION, DIMENSIONS, hasCachedModel };
