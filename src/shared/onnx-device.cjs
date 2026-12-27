// Pick a bundled backend first. A listed backend can still reject the model,
// a particular tensor shape or the driver on this machine.
function acceleratorFor(ort) {
  try {
    const available = ort.listSupportedBackends();
    return ['coreml', 'dml', 'cuda', 'webgpu'].find(name =>
      available.some(backend => backend.name === name && backend.bundled));
  } catch { return undefined; }
}

async function inferenceSession(ort, file, accelerate, validate) {
  const options = { intraOpNumThreads: 2, interOpNumThreads: 1 };
  const open = name => ort.InferenceSession.create(file, {
    ...options, executionProviders: name === 'cpu' ? ['cpu'] : [name, 'cpu'],
    ...(name === 'dml' && { enableMemPattern: false, executionMode: 'sequential' }),
  });
  let provider = accelerate && acceleratorFor(ort);
  let session;
  if (provider) {
    try { session = await open(provider); }
    catch { provider = undefined; }
  }
  if (!session) return open('cpu');
  // Embedding and ranking requests are serialized in the model worker.
  return {
    async run(feeds) {
      if (provider) {
        try {
          const output = await session.run(feeds);
          if (validate(output, feeds)) return output;
        } catch { /* Retry this batch on CPU. */ }
        provider = undefined;
        await session.release().catch(() => {});
        session = await open('cpu');
      }
      return session.run(feeds);
    },
    release: () => session.release(),
  };
}

module.exports = { acceleratorFor, inferenceSession };
