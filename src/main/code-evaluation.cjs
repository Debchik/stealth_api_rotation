// Only explicit code actions can start an evaluation. Each run gets a fresh
// container. Times include process startup and any compilation.
async function evaluateCode(run, action, original, candidate, signal) {
  if (action === 'tests') return run(candidate);
  const samples = [[], []];
  let reference, result;
  for (let round = 0; round < 3; round++) {
    for (const index of round % 2 ? [1, 0] : [0, 1]) {
      if (signal.aborted) return { status: 'cancelled' };
      const current = await run(index ? candidate : original);
      if (current.status !== 'success') return { ...current, baseline: !index };
      reference ??= current;
      if (current.stdout !== reference.stdout || current.stderr !== reference.stderr) {
        return { ...current, status: 'different-output' };
      }
      samples[index].push(current.executionTimeMs);
      if (index) result = current;
    }
  }
  const [before, after] = samples.map(values => values.sort((a, b) => a - b)[1]);
  return { ...result, executionTimeMs: after, before, after };
}

module.exports = { evaluateCode };
