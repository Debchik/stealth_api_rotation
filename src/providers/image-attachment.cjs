const { readFile } = require('node:fs/promises');

// The symbol survives object spreads for retries, but the full PNG is omitted
// from structured-cloned renderer snapshots and JSON. Its lifetime is the chat's.
const imageBuffer = Symbol('imageBuffer');
const imageInput = image => image[imageBuffer] ?? image.path;

async function imageBytes(image) {
  return Buffer.isBuffer(image) ? image : readFile(image);
}

const formats = new Map([['8950', 'image/png'], ['ffd8', 'image/jpeg']]);

// Preserve the two-byte signature check used by all three adapters.
function imageMimeType(bytes) {
  return formats.get(bytes.toString('hex', 0, 2));
}

function codexImageInput(source) {
  if (!Buffer.isBuffer(source)) return { type: 'localImage', path: source };
  const mime = imageMimeType(source);
  if (!mime) throw new Error('Select an image in PNG or JPEG format.');
  return { type: 'image', url: `data:${mime};base64,${source.toString('base64')}` };
}

module.exports = { imageMimeType, imageBytes, imageBuffer, imageInput, codexImageInput };
