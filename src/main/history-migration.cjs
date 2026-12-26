const fs = require('node:fs/promises');
const path = require('node:path');
const { DATABASE, readHistory } = require('./history-database.cjs');

async function importLegacyHistory(from, to) {
  const history = path.join(to, 'history.json');
  if (await fs.stat(path.join(to, DATABASE)).catch(missing) || await fs.stat(history).catch(missing)) return;
  // The old JSON can still exist after the source profile moved to SQLite.
  // Read a committed snapshot instead of copying a live database without its WAL.
  let state = readHistory(from);
  if (!state) {
    const content = await fs.readFile(path.join(from, 'history.json'), 'utf8').catch(missing);
    if (!content) return;
    state = JSON.parse(content);
  }
  const oldImages = path.join(from, 'images');
  function moveImagePath(image) {
    if (typeof image?.path !== 'string' || !path.isAbsolute(image.path)) return;
    const relative = path.relative(oldImages, image.path);
    if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
      image.path = path.join(to, 'images', relative);
    }
  }
  for (const slot of state.quickReplyAttachments || []) {
    for (const image of slot || []) moveImagePath(image);
  }
  for (const session of state.sessions || []) {
    // A different profile must make its own choice in the native folder picker.
    delete session.codexProject;
    for (const image of session.attachments || []) moveImagePath(image);
    for (const message of session.messages || []) {
      for (const image of message.images || []) moveImagePath(image);
    }
    for (const image of session.lastPreparedRequest?.images || []) moveImagePath(image);
    for (const image of session.lastPreparedRequest?.transcribedImages || []) moveImagePath(image);
  }

  await fs.mkdir(to, { recursive: true, mode: 0o700 });
  for (const name of ['images', 'diagnostics', 'workspace']) {
    await fs.cp(path.join(from, name), path.join(to, name), { recursive: true, force: false, verbatimSymlinks: true }).catch(missing);
  }
  const temporary = path.join(to, 'history.import.tmp');
  await fs.writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
  await fs.rename(temporary, history);
}

function missing(error) {
  if (error.code !== 'ENOENT') throw error;
}

module.exports = { importLegacyHistory };
