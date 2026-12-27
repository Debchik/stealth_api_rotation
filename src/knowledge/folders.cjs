const fs = require('node:fs/promises');
const path = require('node:path');

// Labels from the index or a profile archive are never resolved on disk.
function validFolderPath(value) {
  return typeof value === 'string' && value.length <= 32768 && !/^[a-z]:/i.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\\0]/u.test(part));
}

function visible(name) {
  return !name.startsWith('.') && !name.startsWith('~$');
}

async function inspect(file, directory = false) {
  const stat = await fs.lstat(file, { bigint: true });
  if (!(directory ? stat.isDirectory() : stat.isFile()) || await fs.realpath(file) !== file) {
    throw new Error('The file or folder could not be found.');
  }
  return {
    file,
    identity: stat.ino ? [stat.dev, stat.ino, stat.birthtimeNs].join(':') : undefined,
    stamp: [stat.size, stat.mtimeNs, stat.ctimeNs].join(':'),
  };
}

// Standalone files and roots may change name in their own parent. Never
// search other folders for them or follow a replaced root into a new tree.
async function locate(source) {
  const current = await inspect(source.path, source.folder).catch(() => null);
  if (current && (!source.identity || current.identity === source.identity)) return current;
  if (source.identity) {
    const parent = path.dirname(source.path);
    if (await fs.realpath(parent) !== parent) return;
    const entries = await fs.readdir(parent, { withFileTypes: true });
    for (const entry of entries) {
      if (!visible(entry.name) || !(source.folder ? entry.isDirectory() : entry.isFile())) continue;
      const file = path.join(parent, entry.name);
      const stat = await fs.lstat(file, { bigint: true }).catch(() => null);
      if (stat && [stat.dev, stat.ino, stat.birthtimeNs].join(':') === source.identity) return inspect(file, source.folder);
    }
  }
  // Editors often replace the original file with a temporary file on save.
  if (!source.folder) return current;
}

function relativeName(doc) {
  return doc.folderPath ? (doc.folderPath + '/' + doc.name).split('/').slice(1).join('/') : doc.name;
}

const inside = (name, branch) => !branch || name === branch || name.startsWith(branch + '/');

// Reserve identity matches before matching by path. A rename followed by
// creating another file at the old name must not steal the renamed file's ID.
function matchFiles(files, documents) {
  const byName = new Map(), byIdentity = new Map();
  for (const doc of documents) {
    byName.set(relativeName(doc), doc);
    if (doc.fileIdentity) byIdentity.set(doc.fileIdentity, byIdentity.has(doc.fileIdentity) ? null : doc);
  }
  const claimed = new Set();
  for (const entry of files) {
    const old = byIdentity.get(entry.identity);
    if (old && !claimed.has(old)) {
      entry.previous = old;
      claimed.add(old);
    }
  }
  for (const entry of files) {
    const old = byName.get(entry.relative);
    if (!entry.previous && old && !claimed.has(old)) {
      entry.previous = old;
      claimed.add(old);
    }
  }
  return documents.filter(doc => !claimed.has(doc));
}

async function scanFolder(source, { dataDir, stopped, failed, branches }) {
  const privateDir = await fs.realpath(dataDir).catch(() => path.resolve(dataDir));
  const files = [];
  const pending = [{ directory: source.path, prefix: '' }];
  while (pending.length && !stopped()) {
    const { directory, prefix } = pending.pop();
    if (directory === privateDir || directory === path.join(privateDir, 'knowledge')) continue;
    const folderPath = prefix ? source.label + '/' + prefix : source.label;
    let entries;
    try {
      const { identity } = await inspect(directory, true);
      if (identity) {
        if (source.ignored.some(rule => rule.identity === identity)) continue;
        branches.set(prefix, identity);
        for (const rule of source.disabled) if (rule.identity === identity) rule.path = prefix;
      }
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      failed(folderPath, error);
      continue;
    }
    for (const entry of entries) {
      if (stopped()) break;
      if (!visible(entry.name) || entry.isSymbolicLink()) continue;
      const file = path.join(directory, entry.name);
      const name = entry.name.normalize('NFC');
      const relative = prefix ? prefix + '/' + name : name;
      if (source.ignored.some(rule => inside(relative, rule.path))) continue;
      if (entry.isDirectory()) {
        if (!name.toLowerCase().endsWith('.app')) pending.push({ directory: file, prefix: relative });
      } else if (entry.isFile()) {
        if (source.obsidian && path.extname(name).toLowerCase() !== '.md') continue;
        const label = folderPath + '/' + name;
        try {
          const info = await inspect(file);
          if (info.identity && source.ignored.some(rule => rule.identity === info.identity)) continue;
          files.push({ ...info, name, label, relative, folderPath });
        } catch (error) { failed(label, error); }
      }
    }
  }
  return files;
}

module.exports = { scanFolder, validFolderPath, inspect, locate, relativeName, inside, matchFiles };
