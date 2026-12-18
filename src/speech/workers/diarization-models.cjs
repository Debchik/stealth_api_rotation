const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { downloadModelFile } = require('./model-download.cjs');
const { SpeakerDiarization, LocalDiarization } = require('../diarization.cjs');
const { RATE } = require('../pcm.cjs');

const SHERPA = [
  ['pyannote-segmentation-3.0.onnx',
    'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/9403a6902bb58e3d5ae8c7e77c3422de279db2e0/model.onnx',
    5992913, '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079'],
  ['wespeaker_en_voxceleb_resnet34_LM.onnx',
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx',
    26530589, 'ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b'],
];
const COMMUNITY_URL = 'https://huggingface.co/briox/diarization-js-community-1/resolve/7f02c43a14eff6d4dea0a4f8099f1ca48eb163b8/';
const FLUID_URL = 'https://huggingface.co/FluidInference/speaker-diarization-coreml/resolve/7eab74f3463c736418d0eb10296261ae581146c9/';
const COMMUNITY = [
  ['segmentation-3.0.onnx', 5916343, 'eb94e5e2e6b336e8411318145cd4303bf285ea8b79637dfef3400553ac3647f4'],
  ['embedding-resnet34.onnx', 26544828, '44b3f7484f7aa8fb169123626de388100ae3fa95c0cd09421fa3ae40d434e2fd'],
  ['plda-params-vbx.json', 1032937, '528e539c912eb559e86616905b06c6d016d04dd72af7200917503d087699fa75'],
];

async function prepareFiles(directory, files, base) {
  return Promise.all(files.map(async ([name, ...spec]) => {
    const url = base ? base + name : spec.shift();
    const [size, hash] = spec;
    const target = path.join(directory, name);
    if ((await fs.stat(target).catch(() => null))?.size !== size ||
        createHash('sha256').update(await fs.readFile(target)).digest('hex') !== hash) {
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await downloadModelFile(url, target, [size, hash]);
    }
    return target;
  }));
}

async function communityModel(cache) {
  const [segmentationModel, embeddingModel, params] = await prepareFiles(
    path.join(cache, 'diarization', 'community-1'), COMMUNITY, COMMUNITY_URL);
  const { DiarizationPipeline, EmbeddingModel, pyannoteFbank } = await import('diarization-js');
  const { InferenceSession, Tensor } = require('onnxruntime-node');
  // Reuse the embedding session for clean-only voice matching between clips.
  const sessions = new Map();
  const ort = { Tensor, InferenceSession: { create(file, options) {
    if (!sessions.has(file)) sessions.set(file, InferenceSession.create(file, {
      ...options, intraOpNumThreads: 2, interOpNumThreads: 1, executionProviders: ['cpu'],
    }));
    return sessions.get(file);
  } } };
  const pipeline = await DiarizationPipeline.create({
    ort, segmentationModel, embeddingModel, pldaParamsJson: JSON.parse(await fs.readFile(params, 'utf8')),
    embeddingExcludeOverlap: true, embeddingBatchSize: 1, segmentationBatchSize: 4,
    segmentationStep: 0.1, minFbankFrames: 45, minDurationOn: 0.2, minDurationOff: 0.1,
  });
  const encoder = await EmbeddingModel.load(embeddingModel, ort);
  return {
    async segment(samples) {
      // VBx needs multiple observations even for short utterances. Pad on both
      // sides, rounding up to a whole hop so we never drop the last partial second.
      const padded = new Float32Array(Math.max(12, Math.ceil(samples.length / RATE) + 2) * RATE);
      const offset = Math.floor((padded.length - samples.length) / 2);
      padded.set(samples, offset);
      const { result } = await pipeline.run(padded, RATE);
      return result.segments.map(({ speaker, start, end }) =>
        ({ speaker, start: start - offset / RATE, end: end - offset / RATE }));
    },
    embed(samples) {
      const { data, numFrames } = pyannoteFbank(samples);
      return encoder.embed(data, numFrames);
    },
  };
}

async function createDiarizer({ engine, cache, fluidHelper }) {
  const directory = path.join(cache, 'diarization');
  if (engine === 'sherpa') {
    const models = await prepareFiles(directory, SHERPA);
    return new SpeakerDiarization(require('sherpa-onnx-node'), ...models);
  }
  if (engine === 'fluidaudio') {
    if (!fluidHelper || process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Core ML unavailable');
    const folder = path.join(directory, 'fluidaudio');
    await prepareFiles(folder, require('./fluid-models.json'), FLUID_URL);
    const { fluidModel } = require('./fluid-client.cjs');
    return new LocalDiarization(await fluidModel(fluidHelper, folder));
  }
  if (engine !== 'community-1') throw new Error('Unknown diarization engine');
  return new LocalDiarization(await communityModel(cache));
}

module.exports = { createDiarizer, communityModel };
