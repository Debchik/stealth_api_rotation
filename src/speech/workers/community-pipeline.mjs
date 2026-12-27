import { registerHooks } from 'node:module';
import { URL } from 'node:url';

// diarization-js 0.1.0 does not expose a feature callback. Redirect just the
// pipeline's internal import while linking it in this worker. The package's
// public feature API and every other caller keep the original implementation.
const pipeline = new URL('./pipeline.js', import.meta.resolve('diarization-js')).href;
const features = new URL('./community-features.cjs', import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === pipeline && specifier === './audio/fbank.js') {
      return { url: features, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
let library;
try { library = await import('diarization-js'); }
finally { hook.deregister(); }
export const { DiarizationPipeline, EmbeddingModel } = library;
