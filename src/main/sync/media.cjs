const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { imageKey } = require('../../shared/note-canvas.js');
const { check } = require('../transfer-format.cjs');
const { readFile } = require('../transfer.cjs');
const { digest, portable, localHistory } = require('./merge.cjs');
const { MAX_BYTES } = require('./vault.cjs');

async function captureMedia(sessions, directory, nativeImage) {
  const sources = new Map(), blobs = new Map(), existing = new Map();
  function source(item) {
    if (item.kind === 'canvas') {
      check(imageKey(item.image));
      return path.join(directory, item.image + '.png');
    }
    if (item.inline) {
      check(/^data:image\/(png|jpeg);base64,/.test(item.inline));
      return item.inline;
    }
    check(typeof item.path === 'string' && path.dirname(item.path) === directory && item.path.endsWith('.png'));
    return item.path;
  }
  localHistory(sessions, item => { sources.set(source(item), null); return 0; });
  let used = 0;
  for (const file of sources.keys()) {
    let encoded;
    if (file.startsWith('data:image/jpeg;')) {
      const image = nativeImage.createFromDataURL(file);
      check(!image.isEmpty());
      encoded = image.toPNG().toString('base64');
    } else encoded = file.startsWith('data:') ? file.split(',')[1] : (await readFile(file, used)).toString('base64');
    const key = digest(encoded);
    if (!blobs.has(key)) used += encoded.length;
    check(used <= MAX_BYTES);
    const id = imageKey(path.basename(file, '.png'));
    if (id) existing.set(key, id);
    sources.set(file, key);
    blobs.set(key, encoded);
  }
  return { blobs, existing, image(item) {
    const key = sources.get(source(item));
    check(key);
    return key;
  } };
}

function mediaStore(directory, local, images = {}) {
  const blobs = new Map(Object.entries(images));
  for (const [id, encoded] of blobs) check(typeof encoded === 'string' && id === digest(encoded));
  const remoteImage = item => {
    check(blobs.has(item.image));
    return item.image;
  };

  // A text-only device can edit a conversation without dropping its saved images.
  // Match by position and text so an image never appears on an unrelated message.
  function carry(chat, previous) {
    if (!chat || !previous) return chat;
    const old = portable(previous, false, remoteImage);
    function preserve(row, prior) {
      if (row.text !== prior?.text || row.role !== prior.role) return;
      if (prior.images) row.images = prior.images;
      if (prior.sentDocuments) row.sentDocuments = prior.sentDocuments;
      row.answerVersions?.forEach((version, i) => preserve(version, prior.answerVersions?.[i]));
    }
    for (const list of ['messages', 'transcriptReplies']) chat[list].forEach((row, i) => preserve(row, old[list][i]));
    const canvases = new Map(old.noteFiles.filter(note => note.format === 'canvas').map(note => [note.canvasId, note]));
    for (const note of chat.noteFiles) {
      if (note.format !== 'canvas') continue;
      const prior = canvases.get(note.canvasId);
      if (prior) note.shapes.unshift(...prior.shapes.filter(shape => shape.tool === 'image'));
    }
    return chat;
  }
  function pack(merged, records) {
    const previous = new Map(records);
    for (const [key, value] of local?.blobs || []) blobs.set(key, value);
    const used = new Map();
    const history = merged.records.map(([id, value]) => {
      if (!value) return [id, null];
      const data = local ? value : carry(structuredClone(value), previous.get(merged.copies.get(id) || id));
      return [id, portable(data, false, item => {
        const key = remoteImage(item);
        used.set(key, blobs.get(key));
        return key;
      })];
    });
    return { history, images: Object.fromEntries(used) };
  }

  async function restore(changes, undo, decodeImage) {
    const files = new Map(), byId = new Map();
    let previewSize = 0;
    for (const [id, row] of changes) {
      if (!row) continue;
      const chat = portable(row, false, item => {
        const key = remoteImage(item);
        if (!files.has(key)) {
          const existing = local.existing.get(key);
          const file = { id: existing || randomUUID(), existing, ...decodeImage(blobs.get(key)) };
          files.set(key, file);
          byId.set(file.id, file);
        }
        return files.get(key).id;
      });
      function restoreRow(message) {
        if (message.images) message.images = message.images.map(({ image, ...fields }) => {
          const preview = byId.get(image).preview;
          check((previewSize += preview.length) <= MAX_BYTES);
          return { ...fields, preview, path: path.join(directory, image + '.png'), id: randomUUID() };
        });
        message.answerVersions?.forEach(restoreRow);
      }
      chat.messages.forEach(restoreRow);
      chat.transcriptReplies.forEach(restoreRow);
      changes.set(id, chat);
    }
    if (files.size) await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    for (const { id, bytes, existing } of files.values()) {
      if (existing) continue;
      const file = path.join(directory, id + '.png');
      const handle = await fs.open(file, 'wx', 0o600);
      undo.push(() => fs.rm(file, { force: true }));
      try { await handle.writeFile(bytes); } finally { await handle.close(); }
    }
  }
  return { remoteImage, pack, restore };
}

module.exports = { captureMedia, mediaStore };
