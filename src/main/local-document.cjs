const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const { MAX_FILE_BYTES } = require('../knowledge/file-formats.cjs');

function sameVersion(first, second) {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size &&
    first.mtimeMs === second.mtimeMs && first.ctimeMs === second.ctimeMs && first.nlink === second.nlink;
}

async function documentStatus(file) {
  const info = await fs.lstat(file);
  if (info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= MAX_FILE_BYTES) {
    return { file:await fs.realpath(file), info };
  }
}

// Only read the regular file whose metadata the user just approved. Avoid
// reopening its path in parsers and bound reads even if it grows concurrently.
async function documentBytes(file, approved) {
  const status = await documentStatus(file);
  if (!status || status.file !== file || (approved && !sameVersion(status.info, approved))) return;
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameVersion(status.info, opened) || await fs.realpath(file) !== file) return;
    const bytes = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) return;
      offset += bytesRead;
    }
    if (sameVersion(opened, await handle.stat())) return bytes;
  } finally { await handle.close(); }
}

module.exports = { documentBytes, documentStatus, sameVersion };
