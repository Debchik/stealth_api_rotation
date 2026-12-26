// Analysis uses small BGRA thumbnails. Store normalized geometry, never a
// full bitmap per sample. A pointer in a shared video is part of the pixels.
function distance(a, i, b, j) {
  return Math.max(Math.abs(a[i] - b[j]), Math.abs(a[i+1] - b[j+1]), Math.abs(a[i+2] - b[j+2]));
}

function region(x, y, w, h, width, height) {
  return { x: (x + w / 2) / width, y: (y + h / 2) / height, w: w / width, h: h / height };
}

// A single coloured band with different surroundings can be a selection
// even if the speaker highlighted it before capture began.
function highlightedLine({ pixels, width, height }) {
  const reach = Math.max(4, Math.round(height * 0.035));
  let best, score = 0;
  for (let y = reach; y < height - reach; y += 2) {
    let count = 0, start = 0, last = -1;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const b = pixels[i], g = pixels[i+1], r = pixels[i+2];
      if (Math.max(b,g,r) - Math.min(b,g,r) < 34) continue;
      const above = i - reach * width * 4, below = i + reach * width * 4;
      if (distance(pixels,i,pixels,above) < 24 || distance(pixels,i,pixels,below) < 24 ||
          distance(pixels,above,pixels,below) > 40) continue;
      if (x - last > 6 || !count) {
        count = 0;
        start = x;
      }
      last = x;
      count++;
      if (count > score && count > width * 0.07 && count >= (x-start) * 0.58) {
        score = count;
        best = region(start, y, x-start+1, 1, width, height);
      }
    }
  }
  return best;
}

// Find separate regions of motion, so an arrow disappearing at A and
// reappearing at B does not look like a change across the entire editor.
function compareFrames(old, frame) {
  const { pixels, width, height } = frame;
  if (!old || old.width !== width || old.height !== height) return {};
  const size = width * height;
  const mask = new Uint8Array(size);
  let count = 0;
  for (let p = 0; p < size; p++) {
    if (distance(old.pixels, p*4, pixels, p*4) < 26) continue;
    mask[p] = 1;
    count++;
  }
  if (count > size * 0.14) return { scene: true };
  if (count < 4) return {};

  const queue = new Uint32Array(count);
  let pointer, selection, change;
  let pointerScore = 0, selectedSize = 0, changedSize = 0;
  for (let p = 0; p < size; p++) {
    if (!mask[p]) continue;
    let left = width, right = 0, top = height, bottom = 0, contrast = 0, color = 0;
    let end = 1;
    mask[p] = 0;
    queue[0] = p;
    for (let k = 0; k < end; k++) {
      const q = queue[k], x = q % width, y = Math.floor(q / width), i = q * 4;
      left = Math.min(left,x);
      right = Math.max(right,x);
      top = Math.min(top,y);
      bottom = Math.max(bottom,y);
      // The arriving pointer adds sharp edges. Its old position loses them.
      if (x && y) {
        for (const j of [i-4, i-4*width]) contrast += distance(pixels,i,pixels,j) - distance(old.pixels,i,old.pixels,j);
      }
      color += Math.max(pixels[i],pixels[i+1],pixels[i+2]) - Math.min(pixels[i],pixels[i+1],pixels[i+2]);
      for (let dy = -1; dy <= 1; dy++) {
        const row = q + dy*width;
        for (let n = row - (x > 0 ? 1 : 0); n <= row + (x+1 < width ? 1 : 0); n++) {
          if (!mask[n]) continue;
          mask[n] = 0;
          queue[end++] = n;
        }
      }
    }
    const w = right-left+1, h = bottom-top+1;
    const box = region(left, top, w, h, width, height);
    if (end >= 5 && w >= 2 && h >= 3 && w <= 19 && h <= 23 && w <= h * 1.5 && contrast > Math.max(130, pointerScore)) {
      pointer = box;
      pointerScore = contrast;
    }
    if (end > selectedSize && w > Math.max(12, h*3) && h >= 2 && box.h < 0.09 && color / end > 22 && end > w*h*0.4) {
      selection = box;
      selectedSize = end;
    }
    if (end > Math.max(changedSize, 12) && (w > 16 || h > 23)) {
      change = box;
      changedSize = end;
    }
  }
  return { pointer, selection, change, content: count > size * 0.012 };
}

function onSide(box, side) {
  if (!box || !side) return !!box;
  if (side === 'left') return box.x < 0.55;
  if (side === 'right') return box.x > 0.45;
  if (side === 'top') return box.y < 0.55;
  return box.y > 0.45;
}

function cropFor({ width, height }, focus, side) {
  const horizontal = side === 'left' || side === 'right';
  const w = focus ? Math.min(width, Math.max(800, width * (focus.w + 0.22), width * 0.52))
    : width * (side && horizontal ? 0.6 : 1);
  const h = focus ? Math.min(height, Math.max(340, height * (focus.h + 0.24), height * 0.38))
    : height * (side && !horizontal ? 0.6 : 1);
  const cx = focus ? focus.x : side === 'right' ? 1 : 0;
  const cy = focus ? focus.y : side === 'bottom' ? 1 : 0;
  const start = (center, extent, length) => Math.round(Math.max(0, Math.min(length-extent, center*length-extent/2)));
  const cropWidth = Math.round(w), cropHeight = Math.round(h);
  return { x:start(cx,cropWidth,width), y:start(cy,cropHeight,height), width:cropWidth, height:cropHeight };
}

function selectMoment(frames, reference) {
  // Always look backwards. A slightly nearer future sample can already be
  // a different window. Do not bridge capture gaps, permission loss or sleep.
  let index = frames.findLastIndex(frame => frame.at <= reference.at);
  if (index < 0 || reference.at - frames[index].at > 1) return;
  if (reference.previous) {
    let transition;
    for (let i = index; i > 0; i--) {
      if (frames[i].at - frames[i-1].at > 1) break;
      if (frames[i].scene) { transition = i; break; }
      if (!transition && frames[i].content) transition = i;
    }
    if (!transition) return;
    index = transition - 1;
  }
  const frame = frames[index];
  let pointer, selection, change, before;
  for (let i = index; i >= 0; i--) {
    const sample = frames[i];
    const age = frame.at - sample.at;
    if (age > 2.5 || sample.scene) break;
    if (age <= 1.25) pointer ||= sample.pointer;
    selection ||= sample.selection;
    change ||= sample.change;
    if (!i || sample.at - frames[i-1].at > 1) break;
    if (sample.content || sample.change || sample.selection || sample.pointer) before = frames[i-1];
    if (sample.content) break;
  }
  selection ||= frame.band;
  const side = reference.side;
  const focus = [selection, pointer, change].find(box => onSide(box, side));
  const rect = cropFor(frame, focus, side);
  return { frame, rect, pointer, selection, change, before };
}

module.exports = { compareFrames, highlightedLine, selectMoment };
