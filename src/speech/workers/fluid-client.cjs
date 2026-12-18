const { spawn } = require('node:child_process');
const { readJsonLines } = require('../../shared/json-lines.cjs');

// The audio worker serializes segment and embedding calls. The helper loads
// Core ML once and exits on stdin EOF when the owning worker terminates.
async function fluidModel(binary, directory) {
  const child = spawn(binary, [directory], { stdio: ['pipe', 'pipe', 'ignore'] });
  let pending = Promise.withResolvers();
  let stopped = false;
  function stop() {
    stopped = true;
    pending?.reject(new Error('FluidAudio stopped'));
    child.kill();
  }
  child.on('error', stop);
  child.stdin.on('error', stop);
  child.once('close', stop);
  readJsonLines(child.stdout, frame => {
    if (frame.error) pending?.reject(new Error('Core ML inference failed'));
    else pending?.resolve(frame);
  });
  const timer = setTimeout(stop, 90000);
  try {
    if (!(await pending.promise).ready) throw new Error('FluidAudio unavailable');
  } finally { clearTimeout(timer); }

  async function request(action, samples) {
    if (stopped) throw new Error('FluidAudio unavailable');
    const pcm = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');
    pending = Promise.withResolvers();
    child.stdin.write(JSON.stringify({ action, pcm }) + '\n');
    return pending.promise;
  }
  return {
    async segment(samples) { return (await request('segment', samples)).segments; },
    async embed(samples) { return (await request('embed', samples)).vector; },
    close: stop,
  };
}

module.exports = { fluidModel };
