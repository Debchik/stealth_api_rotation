const { compareFrames, highlightedLine, selectMoment } = require('./screen-analysis.cjs');

const MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_HISTORY_SECONDS = 30;

function historySeconds(value) {
  return Number.isFinite(value) ? Math.min(180, Math.max(5, Math.round(value))) : DEFAULT_HISTORY_SECONDS;
}

// Individual bounded queues share a total JPEG budget. Only the most recent
// analysis bitmap survives. Repeated samples share one encoded still.
class ScreenBuffer {
  frames = [];
  bytes = 0;

  constructor(index, screens, seconds) {
    this.seconds = historySeconds(seconds);
    this.index = index;
    this.limit = Math.floor(MAX_BYTES / screens);
  }

  clear() {
    this.frames.length = this.bytes = 0;
    this.bitmap = undefined;
  }

  // Under byte pressure, thin older, closely spaced samples before
  // sacrificing the beginning of the history. Leave recent motion intact.
  thin(now) {
    const frames = this.frames;
    let start = 0, end = 0, cost = Infinity;
    for (let i = 0; i < frames.length;) {
      const first = frames[i];
      let next = i + 1;
      while (next < frames.length && frames[next].search === first.search) next++;
      if (i === 0) end = next;
      if (next === frames.length || now - frames[next-1].at < 2.5) break;
      if (i > 0) {
        const gap = frames[next].at - frames[i-1].at;
        const weight = first.search.doc?.diagnostic ? 6 : first.scene || frames[next].scene ? 3 : 1;
        if (gap * weight < cost) {
          start = i;
          end = next;
          cost = gap * weight;
        }
      }
      i = next;
    }
    const removed = frames.splice(start, end-start);
    this.bytes -= removed[0].jpeg.length;
    if (removed[0].scene && frames[start]) frames[start].scene = true;
  }

  trim(now) {
    while (this.frames.length && (this.frames.length > this.seconds * 5 + 1 ||
           now - this.frames[0].at > this.seconds)) {
      const removed = this.frames.shift();
      if (removed.jpeg !== this.frames[0]?.jpeg) this.bytes -= removed.jpeg.length;
    }
    while (this.frames.length && this.bytes > this.limit) this.thin(now);
    if (!this.frames.length) this.bitmap = undefined;
  }

  append(at, image, jpeg) {
    let last = this.frames.at(-1);
    if (last && at <= last.at) return;
    if (last && at - last.at > 1) {
      this.clear();
      last = undefined;
    }
    if (!image && !last) return;
    const encoded = image ? jpeg || image.toJPEG(84) : last.jpeg;
    if (!encoded.length || encoded.length > this.limit) return;
    if (last && (last.jpeg === encoded || last.jpeg.equals(encoded))) {
      const { width, height, band, search } = last;
      this.frames.push({ at, jpeg: last.jpeg, width, height, band, search });
    } else {
      const { width, height } = image.getSize();
      if (last && (last.width !== width || last.height !== height)) this.clear();
      // The display ID can survive a capture gap, permission loss or resolution change.
      if (!this.frames.length) this.capture = Symbol();
      const small = image.resize({ [width >= height ? 'width' : 'height']: Math.min(640, Math.max(width,height)), quality: 'good' });
      const bitmap = { ...small.getSize(), pixels: small.toBitmap() };
      const motion = compareFrames(this.bitmap, bitmap);
      const band = highlightedLine(bitmap);
      this.frames.push({ width, height, at, jpeg: encoded, ...motion, band, search: {} });
      this.bytes += encoded.length;
      this.bitmap = bitmap;
    }
    this.trim(at);
  }

  match(reference, now) {
    this.trim(now);
    if (now - reference.at > this.seconds || reference.at > now + 0.1) return;
    const match = selectMoment(this.frames, reference);
    if (!match) return;
    const { pointer, selection, change } = match;
    const score = (pointer ? 4 : 0) + (selection ? 3 : 0) + (change ? 1 : 0);
    return { ...match, capture: this.capture, monitor: this.index, bounds: this.bounds, score };
  }
}

module.exports = { ScreenBuffer, historySeconds, DEFAULT_HISTORY_SECONDS };
