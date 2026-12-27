// Community-1's fixed 16 kHz Kaldi features. Keep the order of the library's
// double-precision operations, including mean subtraction within each window.
const FRAME = 400, STEP = 160, FFT = 512, BINS = 80;
const window = Float64Array.from({ length: FRAME }, (_, i) =>
  0.54 - 0.46 * Math.cos(2 * Math.PI * i / (FRAME - 1)));
const reversed = new Uint16Array(FRAME);
for (let i = 0; i < FRAME; i++) {
  for (let bit = 1; bit < FFT; bit *= 2) reversed[i] = 2 * reversed[i] + Number(Boolean(i & bit));
}

const cosine = new Float64Array(FFT), sine = new Float64Array(FFT);
for (let half = 1; half < FFT; half *= 2) {
  for (let k = 0; k < half; k++) {
    const angle = -2 * Math.PI * k / (2 * half);
    cosine[half + k] = Math.cos(angle);
    sine[half + k] = Math.sin(angle);
  }
}

// A triangular filter covers only a few of the 256 frequencies.
const mel = frequency => 1127 * Math.log(1 + frequency / 700);
const low = mel(20), width = (mel(8000) - low) / (BINS + 1);
const firstBin = new Uint16Array(BINS), lastBin = new Uint16Array(BINS);
const weights = new Float64Array(BINS * FFT / 2);
for (let b = 0; b < BINS; b++) {
  const left = low + b * width, peak = low + (b + 1) * width, right = low + (b + 2) * width;
  firstBin[b] = FFT / 2;
  for (let i = 0; i < FFT / 2; i++) {
    const value = mel(i * 16000 / FFT);
    const weight = Math.min((value - left) / (peak - left), (right - value) / (right - peak));
    if (weight <= 0) continue;
    firstBin[b] = Math.min(firstBin[b], i);
    lastBin[b] = i + 1;
    weights[b * FFT / 2 + i] = weight;
  }
}

function spectrum(real, imaginary, power) {
  for (let half = 1; half < FFT; half *= 2) {
    for (let group = 0; group < FFT; group += 2 * half) {
      for (let k = 0; k < half; k++) {
        const a = group + k, b = a + half;
        const c = cosine[half + k], s = sine[half + k];
        const re = c * real[b] - s * imaginary[b];
        const im = c * imaginary[b] + s * real[b];
        real[b] = real[a] - re;
        imaginary[b] = imaginary[a] - im;
        real[a] += re;
        imaginary[a] += im;
      }
    }
  }
  for (let i = 0; i < power.length; i++) power[i] = real[i] ** 2 + imaginary[i] ** 2;
}

function extract(samples, data, first, frames) {
  const real = new Float64Array(FFT), imaginary = new Float64Array(FFT);
  const power = new Float64Array(FFT / 2);
  for (let frame = first; frame < frames; frame++) {
    const offset = frame * STEP;
    let mean = 0;
    for (let i = 0; i < FRAME; i++) mean += samples[offset + i];
    mean /= FRAME;
    real.fill(0);
    imaginary.fill(0);
    let previous = samples[offset] - mean;
    for (let i = 0; i < FRAME; i++) {
      const current = samples[offset + i] - mean;
      real[reversed[i]] = (current - 0.97 * previous) * window[i];
      previous = current;
    }
    spectrum(real, imaginary, power);
    for (let b = 0; b < BINS; b++) {
      const start = b * FFT / 2, end = lastBin[b];
      let sum = 0;
      for (let i = firstBin[b]; i < end; i++) sum += power[i] * weights[start + i];
      data[frame * BINS + b] = Math.log(Math.max(sum, 1.1920929e-7));
    }
  }
}

// Only cache views of a private, immutable, padded recording for one pipeline
// run. Standalone voice clips and subsequent recordings never share features.
const windows = new WeakMap();
async function withFeatureCache(padded, run) {
  windows.set(padded.buffer, {});
  try { return await run(); }
  finally { windows.delete(padded.buffer); }
}

function pyannoteFbank(samples) {
  const numFrames = Math.max(0, 1 + Math.floor((samples.length - FRAME) / STEP));
  const data = new Float64Array(numFrames * BINS);
  const result = { data, numFrames, numBins: BINS };
  if (!numFrames) return result;
  const cache = windows.get(samples.buffer);
  let reused = 0;
  if (cache?.raw) {
    const shift = (samples.byteOffset - cache.offset) / (STEP * samples.BYTES_PER_ELEMENT);
    if (Number.isInteger(shift) && shift >= 0 && shift < cache.frames) {
      reused = Math.min(numFrames, cache.frames - shift);
      data.set(cache.raw.subarray(shift * BINS, (shift + reused) * BINS));
    }
  }
  extract(samples, data, reused, numFrames);
  if (cache) {
    cache.offset = samples.byteOffset;
    cache.frames = numFrames;
    if (cache.raw?.length === data.length) cache.raw.set(data);
    else cache.raw = data.slice();
  }
  const means = new Float64Array(BINS);
  for (let row = 0; row < data.length; row += BINS) {
    for (let b = 0; b < BINS; b++) means[b] += data[row + b];
  }
  for (let b = 0; b < BINS; b++) means[b] /= numFrames;
  for (let row = 0; row < data.length; row += BINS) {
    for (let b = 0; b < BINS; b++) data[row + b] -= means[b];
  }
  return result;
}

module.exports = { pyannoteFbank, withFeatureCache };
