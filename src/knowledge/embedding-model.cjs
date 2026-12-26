const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { parentPort, workerData } = require('node:worker_threads');
const { downloadModelFile } = require('../speech/workers/model-download.cjs');

const REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
const DIMENSIONS = 384;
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

async function loadModel(directory, onDownload) {
  const { Tokenizer } = require('@huggingface/tokenizers');
  const { InferenceSession, Tensor } = require('onnxruntime-node');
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
  const session = await InferenceSession.create(path.join(directory, 'model.onnx'), {
    executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1,
  });
  const pad = BigInt(tokenizer.token_to_id(config.pad_token));
  const end = tokenizer.token_to_id(config.eos_token);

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

  async function embed(texts, query) {
    // E5 uses distinct prefixes for questions and documents, in every language.
    const prefix = query ? 'query: ' : 'passage: ';
    const tokens = texts.map(text => {
      const { ids } = tokenizer.encode(prefix + text, { add_special_tokens: true });
      return ids.length <= config.model_max_length ? ids : [...ids.slice(0, config.model_max_length - 1), end];
    });
    const feeds = inputs(tokens);
    const shape = feeds.input_ids.dims;
    const width = shape[1];
    const { last_hidden_state: hidden } = await session.run({
      ...feeds, token_type_ids: new Tensor('int64', new BigInt64Array(tokens.length * width), shape),
    });
    const vectors = new Float32Array(texts.length * DIMENSIONS);
    const data = hidden.data;
    for (const [row, sequence] of tokens.entries()) {
      const vector = vectors.subarray(row * DIMENSIONS, (row + 1) * DIMENSIONS);
      for (let token = 0; token < sequence.length; token++) {
        const offset = (row * width + token) * DIMENSIONS;
        for (let column = 0; column < DIMENSIONS; column++) vector[column] += data[offset + column];
      }
      const magnitude = Math.hypot(...vector);
      if (magnitude > 0) for (let column = 0; column < DIMENSIONS; column++) vector[column] /= magnitude;
    }
    return vectors;
  }

  // Both pinned models use the same XLM-R vocabulary and pair separators.
  // Fetch only the weights. A missing or broken reranker must not disable E5.
  let scorer, loading;
  async function loadScorer() {
    const file = path.join(directory, 'reranker-1427fd65.onnx');
    const checksum = [118620017, '1825907d6c1a9001ff78124780bbde20a614a8c3df3b63409cf3c72c6fe5c8b4'];
    const open = async () => {
      scorer = await InferenceSession.create(file, {
        executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1,
      });
    };
    if (!await matchesFile(file, ...checksum)) {
      const url = 'https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1/resolve/' +
        '1427fd652930e4ba29e8149678df786c240d8825/onnx/model_qint8_arm64.onnx';
      // A slow download must not hold up the embedding queue or the first chat.
      void downloadModelFile(url, file, checksum).then(open).catch(() => {});
      return;
    }
    await open();
  }

  async function scorePairs(question, texts, until) {
    if (!scorer) {
      loading ||= loadScorer().catch(() => null);
      await loading;
      if (!scorer) return null;
    }
    const scores = [];
    // Individual pairs keep int8 quantization independent of other candidates.
    for (const text of texts) {
      if (Date.now() >= until) return null;
      const { ids } = tokenizer.encode(question, { text_pair: text, add_special_tokens: true });
      if (ids.length > config.model_max_length) {
        ids.length = config.model_max_length;
        ids[ids.length - 1] = end;
      }
      const { logits } = await scorer.run(inputs([ids]));
      scores.push(logits.data[0]);
    }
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
        model ||= await loadModel(workerData.directory, () => parentPort.postMessage({ downloading: true }));
        if (question !== undefined) {
          const scores = await model.scorePairs(question, texts, until).catch(() => null);
          parentPort.postMessage({ id, scores });
          return;
        }
        const vectors = await model.embed(texts, query);
        parentPort.postMessage({ id, vectors }, [vectors.buffer]);
      } catch (error) {
        parentPort.postMessage({ id, error: error.message });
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
