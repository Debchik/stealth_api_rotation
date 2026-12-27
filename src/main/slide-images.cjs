const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { MAX_FILE_BYTES, IMAGE_EXTENSIONS } = require('../knowledge/file-formats.cjs');
const { imageInput } = require('../providers/image-attachment.cjs');
const { UiError } = require('../shared/errors.cjs');

const formats = new Set(['pdf', 'ppt', 'pptx', 'pptm', 'ppsx', 'ppsm', 'potx', 'potm', 'odp', 'otp', ...IMAGE_EXTENSIONS]);
const isImage = extension => IMAGE_EXTENSIONS.includes(extension);
const failed = 'Could not render the slides. Try a PDF or turn off visual analysis.';

function validateDecks(decks, count) {
  if (!Array.isArray(decks) || !decks.length || !count) throw new UiError(failed);
  let pages = 0, size = 0;
  for (const deck of decks) {
    if (!formats.has(deck?.extension) || !(deck.bytes instanceof Uint8Array) || !deck.bytes.byteLength ||
        deck.bytes.byteLength > MAX_FILE_BYTES || !Number.isSafeInteger(deck.count) || deck.count < 1 ||
        (isImage(deck.extension) && deck.count !== 1)) throw new UiError(failed);
    pages += deck.count;
    size += deck.bytes.byteLength;
  }
  if (pages !== count) throw new UiError(failed);
  if (size > 64 * 1024 * 1024) throw new UiError('Use up to 64 MB of slides or turn off visual analysis.');
}

// Render complete pages so vector shapes, axes and legends stay in context.
// The caller supplies file bytes only. No path from a renderer is opened here.
async function* renderDeck({ extension, count, bytes }, { runFile, macOS, captureBinary, program, convert }, signal) {
  signal.throwIfAborted();
  if (isImage(extension)) {
    yield Buffer.from(bytes);
    return;
  }
  const temp = await fs.mkdtemp(path.join(tmpdir(), 'artemio-slides-'));
  try {
    let file = path.join(temp, 'speech.' + extension);
    await fs.writeFile(file, bytes, { mode: 0o600, signal });
    if (extension !== 'pdf') {
      try { file = await convert(file, temp, signal); }
      catch (error) {
        if (error.code === 'ENOENT') throw new UiError('Install LibreOffice or save this file as a PDF and try again.');
        throw error;
      }
    }
    for (let number = 1; number <= count; number++) {
      signal.throwIfAborted();
      const page = String(number);
      const args = macOS ? ['--slide-image', file, '--page', page, '--pages', String(count)] :
        ['-f', page, '-l', page, '-singlefile', '-cropbox', '-scale-to', '1440', '-jpeg', '-jpegopt', 'quality=88', file];
      const { stdout } = await runFile(macOS ? captureBinary : program('pdftoppm'), args,
        { signal, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 30000, windowsHide: true });
      yield stdout;
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof UiError) throw error;
    if (!macOS && error.code === 'ENOENT') throw new UiError('Install Poppler (pdftoppm) to render slides or turn off visual analysis.');
    throw new UiError(failed);
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

async function* slideBatches(decks, tools, signal) {
  // Leave room for base64 expansion, instructions and source text on providers
  // with a 10 MB request limit. No slide is dropped to meet the limit.
  let number = 0, batch = [], size = 0;
  for (const deck of decks) {
    for await (const bytes of renderDeck(deck, tools, signal)) {
      signal.throwIfAborted();
      const image = tools.slideImage(bytes, ++number, isImage(deck.extension));
      const length = imageInput(image).length;
      if (!length || length > 6_000_000) throw new UiError(failed);
      if (batch.length && size + length > 6_000_000) {
        yield batch;
        signal.throwIfAborted();
        batch = [];
        size = 0;
      }
      batch.push(image);
      size += length;
      if (batch.length === 8) {
        yield batch;
        batch = [];
        size = 0;
      }
    }
  }
  if (batch.length) yield batch;
}

module.exports = { formats, slideBatches, validateDecks };
