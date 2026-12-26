const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { compileFunction } = require('node:vm');
const { DIMENSIONS } = require('../src/knowledge/embedding-model.cjs');

// Exercise the real worker and tokenizer with a small vocabulary. Only disk,
// downloads and native inference are replaced. Each token votes for one axis.
function worker(download = async () => {}, checkScorer = () => {}) {
  const file = require.resolve('../src/knowledge/embedding-model.cjs');
  const load = createRequire(file);
  const port = new EventEmitter();
  const statuses = [], batches = [], pairs = [];
  let time = 0, sequence = 0;
  port.postMessage = ({ id, rerankerStatus, ...reply }) => {
    if (rerankerStatus) statuses.push(rerankerStatus);
    if (id) port.emit('reply-' + id, reply);
  };
  const config = { pad_token: '<pad>', eos_token: '</s>', model_max_length: 512 };
  const definition = {
    added_tokens: [], normalizer: null, decoder: null, pre_tokenizer: { type: 'WhitespaceSplit' },
    post_processor: { type: 'RobertaProcessing', cls: ['<s>', 0], sep: ['</s>', 2] },
    model: { type: 'WordLevel', unk_token: '<unk>', vocab: {
      '<s>': 0, '<pad>': 1, '</s>': 2, '<unk>': 3, 'query:': 4, 'passage:': 5,
      alpha: 6, beta: 7, tail: 8, answer: 9, other: 10,
    } },
  };
  class Tensor {
    constructor(type, data, dims) { Object.assign(this, { type, data, dims }); }
  }
  function run({ input_ids: ids, attention_mask: mask, token_type_ids: types }) {
    const [size, width] = ids.dims;
    const tokens = Array.from(ids.data, Number);
    if (!types) {
      checkScorer();
      pairs.push(tokens);
      return { logits: { data: [tokens.includes(9) ? 4 : -3] } };
    }
    const data = new Float32Array(size * width * DIMENSIONS);
    tokens.forEach((value, i) => { data[i * DIMENSIONS + value] = 1; });
    batches.push({ size, width, tokens, mask: Array.from(mask.data, Number) });
    return { last_hidden_state: { data } };
  }
  const mocks = {
    'node:worker_threads': { parentPort: port, workerData: { directory: 'synthetic' } },
    'node:fs/promises': {
      mkdir: async () => {}, stat: async () => null,
      readFile: async name => JSON.stringify(name.endsWith('_config.json') ? config : definition),
    },
    '../speech/workers/model-download.cjs': {
      downloadModelFile: async url => { if (url.includes('/cross-encoder/')) await download(); },
    },
    'onnxruntime-node': { Tensor, InferenceSession: { create: async () => ({ run, async release() {} }) } },
  };
  compileFunction(readFileSync(file, 'utf8'), ['require', 'module', 'Date'], { filename: file })(
    name => mocks[name] || load(name), {}, { now: () => time });
  async function send(payload) {
    const id = ++sequence;
    const pending = once(port, 'reply-' + id);
    port.emit('message', { id, ...payload });
    const [reply] = await pending;
    assert.equal(reply.error, undefined);
    return reply;
  }
  return {
    statuses, batches, pairs, advance(ms) { time += ms; },
    embed: async (texts, query = false) => (await send({ texts, query })).vectors,
    score: async (question, texts) => (await send({ question, texts, until: time + 2000 })).scores,
  };
}

test('E5 covers the whole passage and query while pooling each content token once and ignoring padding', async () => {
  for (const query of [false, true]) {
    const { embed, batches } = worker();
    const vectors = await embed(['alpha '.repeat(1100) + 'tail', 'beta'], query);
    assert.equal(vectors.length, 2 * DIMENSIONS);
    const first = vectors.slice(0, DIMENSIONS);
    assert.ok(Math.abs(Math.hypot(...first) - 1) < 1e-6);
    assert.ok(first[8] > 0, 'tail contributes to the vector');
    assert.ok(Math.abs(first[6] / first[8] - 1100) < 1e-3);
    for (const token of [0, query ? 4 : 5, 2]) assert.equal(first[token], first[8]);
    assert.deepEqual(vectors.slice(DIMENSIONS), await worker().embed(['beta'], query));
    assert.equal(batches[0].size, 2);
    assert.deepEqual(batches[0].mask.slice(512, 518), [1, 1, 1, 1, 0, 0]);
    for (const { width, tokens } of batches) {
      assert.ok(width <= 512);
      assert.deepEqual(tokens.slice(0, 2), [0, query ? 4 : 5]);
      assert.equal(tokens[width - 1], 2);
    }
  }
});

test('MiniLM preserves short pairs and retains both ends of overlong questions and documents', async () => {
  const { score, pairs } = worker();
  await score('alpha', ['beta']);
  await setImmediate();
  pairs.length = 0;
  await score('alpha', ['beta']);
  assert.deepEqual(pairs.shift(), [0, 6, 2, 2, 7, 2]);
  const scores = await score('alpha '.repeat(600) + 'tail', ['beta '.repeat(600) + 'answer', 'other']);
  assert.deepEqual(scores, [4, -3]);
  assert.equal(pairs.length, 2);
  for (const [i, tokens] of pairs.entries()) {
    assert.ok(tokens.length <= 512);
    assert.deepEqual(tokens.slice(0, 2), [0, 6]);
    const split = tokens.indexOf(2);
    assert.deepEqual(tokens.slice(split - 1, split + 3), [8, 2, 2, i ? 10 : 7]);
    assert.deepEqual(tokens.slice(-2), [i ? 10 : 9, 2]);
  }
});

test('a failed MiniLM download backs off and retries without holding up E5 or starting duplicate downloads', async () => {
  let attempts = 0, finish;
  const { embed, score, advance, statuses } = worker(async () => {
    if (++attempts === 1) throw new Error('offline');
    await new Promise(resolve => { finish = resolve; });
  });
  const search = () => score('alpha', ['answer']);
  assert.equal(await search(), null);
  await setImmediate();
  assert.equal(await search(), null);
  assert.equal(attempts, 1);
  advance(30_000);
  assert.equal(await search(), null);
  assert.equal(await search(), null);
  assert.equal(attempts, 2);
  assert.equal((await embed(['alpha'])).length, DIMENSIONS);
  finish();
  await setImmediate();
  assert.deepEqual(await search(), [4]);
  assert.deepEqual(statuses, ['downloading', 'unavailable', 'downloading', 'ready']);
});

test('a broken MiniLM session reports the failure and can be reopened while E5 stays available', async () => {
  let broken = true;
  const { embed, score, advance, statuses } = worker(undefined, () => {
    if (broken) throw new Error('inference failed');
  });
  const search = () => score('alpha', ['answer']);
  await search();
  await setImmediate();
  assert.equal(await search(), null);
  assert.equal(statuses.at(-1), 'unavailable');
  assert.equal((await embed(['beta'])).length, DIMENSIONS);
  broken = false;
  advance(30_000);
  await search();
  await setImmediate();
  assert.deepEqual(await search(), [4]);
  assert.equal(statuses.at(-1), 'ready');
});

test('scanned pages with just a page number use OCR without losing existing text if recognition fails', t => {
  const [command, ...args] = process.platform === 'win32' ? ['py.exe', '-3'] : ['python3'];
  if (spawnSync(command, [...args, '--version']).status !== 0) return t.skip('Python 3 is unavailable');
  const result = execFileSync(command, [...args, '-B', '-c', `
import json, sys, types
import extract_document as reader
pages = [types.SimpleNamespace(extract_text=lambda value=text: value)
         for text in ['Plain text', '1', '22', '3', '']]
doc = types.SimpleNamespace(is_encrypted=False, pages=pages)
sys.modules['pypdf'] = types.SimpleNamespace(PdfReader=lambda _: doc)
calls = []
def render(command, message):
    calls.append(int(command[2]))
    if calls[-1] == 3:
        raise ValueError('OCR unavailable')
    return types.SimpleNamespace(stdout=b'image')
reader.run_ocr_tool = render
reader.recognize = lambda *args: '' if calls[-1] == 4 else 'Scanned text'
print(json.dumps([list(reader.pdf_pages('synthetic.pdf')), calls]))
`], { encoding: 'utf8', cwd: path.resolve(__dirname, '../src/knowledge') });
  assert.deepEqual(JSON.parse(result), [['Plain text', 'Scanned text', '22', '3', 'Scanned text'], [2, 3, 4, 5]]);
});
