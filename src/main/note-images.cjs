const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { canvasImageIds } = require('../conversation/note-files.cjs');
const { imageKey } = require('../shared/note-canvas.js');

const privateImages = new WeakMap();

// An editor can only use images already in its chat or pasted during its
// lifetime. Keep removed images available for undo until the editor closes.
function openNoteImages(directory, session, parts) {
  const ids = new Set(canvasImageIds(session.noteFiles));
  const filename = id => path.join(directory, id + '.png');
  const lookup = id => ids.has(id) ? imageKey(id) : undefined;
  const discard = id => parts.attachments.deleteUnusedImage({ path: filename(id) });
  const memory = session.incognito && (privateImages.get(session) || new Map());
  if (memory) privateImages.set(session, memory);
  let closed = false;

  async function put(data) {
    if (!(data instanceof Uint8Array) || data.length < 33 || data.length > 32_000_000) return;
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR') return;
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    if (!width || !height || Math.max(width, height) > 4096) return;
    const id = randomUUID();
    if (memory) memory.set(id, bytes);
    else {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.writeFile(filename(id), bytes, { flag: 'wx', mode: 0o600 });
      if (closed) return discard(id);
    }
    ids.add(id);
    return id;
  }

  async function read(id) {
    if (!lookup(id)) return;
    return memory ? memory.get(id) : fs.readFile(filename(id));
  }

  async function forExport(file) {
    const images = new Map();
    let size = 0;
    for (const id of canvasImageIds([file])) {
      if (!images.has(id)) images.set(id, await read(id));
      size += images.get(id).length;
      if (size > 128 * 1024 * 1024) throw new Error('Canvas too large for SVG');
    }
    return images;
  }

  async function close() {
    closed = true;
    const keep = new Set(canvasImageIds(session.noteFiles));
    const removed = Array.from(ids).filter(id => !keep.has(id));
    if (memory) for (const id of removed) memory.delete(id);
    else if (removed.length && await parts.persistence.commitEdits()) {
      for (const id of removed) await discard(id);
    }
  }

  return { lookup, put, read, forExport, close };
}

module.exports = { openNoteImages };
