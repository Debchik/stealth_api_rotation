const VOICE_DIMENSIONS = 256;

function acceleratorFor(ort) {
  try {
    const available = ort.listSupportedBackends();
    return ['coreml', 'dml', 'cuda', 'webgpu'].find(name =>
      available.some(backend => backend.name === name && backend.bundled));
  } catch {
    return undefined;
  }
}

function validVectors(data, rows) {
  if (!(data instanceof Float32Array) || data.length !== rows * VOICE_DIMENSIONS) return false;
  for (let i = 0; i < data.length; i += VOICE_DIMENSIONS) {
    const vector = data.subarray(i, i + VOICE_DIMENSIONS);
    if (!vector.every(Number.isFinite) || !vector.some(value => value !== 0)) return false;
  }
  return true;
}

// diarization-js opens the encoder for both clustering and matching voices
// across clips. Share the same session, including its choice of provider.
function speakerRuntime(ort, embeddingModel, hardwareAcceleration = true) {
  let encoder, provider = 'cpu';
  async function loadEncoder(options) {
    const accelerator = hardwareAcceleration && acceleratorFor(ort);
    const openCpu = () => ort.InferenceSession.create(embeddingModel, options);
    if (!accelerator) return openCpu();
    let session, fallback;
    try {
      session = await ort.InferenceSession.create(embeddingModel, {
        ...options, executionProviders: [accelerator, 'cpu'],
        ...(accelerator === 'dml' && { enableMemPattern: false, executionMode: 'sequential' }),
      });
    } catch {
      // A bundled provider may still lack a usable device or driver.
      return openCpu();
    }
    provider = accelerator;
    // Both workers serialize predictions. A new clip length can fail even
    // after successful inference, so retry that clip and keep the CPU session.
    return { async run(feeds) {
      if (!fallback) {
        try {
          const output = await session.run(feeds);
          if (validVectors(output.embeddings?.data, feeds.fbank_features.dims[0])) return output;
        } catch { /* Retry on CPU below. */ }
        provider = 'cpu';
        await session.release().catch(() => {});
        fallback = openCpu();
      }
      return (await fallback).run(feeds);
    } };
  }

  function create(file, options) {
    const cpu = { ...options, intraOpNumThreads: 2, interOpNumThreads: 1, executionProviders: ['cpu'] };
    // The recurrent segmentation graph runs faster without device transfers.
    if (file !== embeddingModel) return ort.InferenceSession.create(file, cpu);
    return encoder ??= loadEncoder(cpu);
  }
  return { Tensor: ort.Tensor, InferenceSession: { create }, get provider() { return provider; } };
}

module.exports = { speakerRuntime };
