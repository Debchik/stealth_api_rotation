const fs = require('node:fs/promises');
const { watch } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { scanFolder, inspect, locate, relativeName, inside, matchFiles } = require('./folders.cjs');
const { noteText } = require('./obsidian.cjs');

const keyOf = doc => doc.folderKey ?? doc.id;
const belongs = (source, doc) => !doc.memory && doc.profileId === source.profileId && keyOf(doc) === source.key;

function enabledAfterSync(source, { previous, relative }) {
  // Keep individual exclusions on moves and explicit opt-ins on ordinary edits.
  // An enabled file entering a different branch inherits its destination's rules.
  if (previous?.enabled === false) return false;
  if (!source.folder || (previous && path.posix.dirname(relativeName(previous)) === path.posix.dirname(relative))) return true;
  return source.disabled.findLast(rule => inside(relative, rule.path))?.enabled ?? true;
}

// The only persistent absolute paths live in this local registry. Profile
// exports contain portable document labels and text, never filesystem grants.
class LinkedSources {
  constructor({ library, dataDir, extract, invalidate }) {
    this.library = library;
    this.dataDir = dataDir;
    this.extract = extract;
    this.invalidate = invalidate;
    this.sources = [];
    this.failures = new WeakMap();
    this.watchers = new Map();
    this.branches = new WeakMap();
    // Keep actual paths from successful scans in memory only. Never resolve a
    // document's display name or a folder label from a profile archive on disk.
    this.originals = new WeakMap();
  }

  documents(source) {
    if (!source.folder) {
      const doc = this.library.documents.get(source.key);
      return doc && belongs(source, doc) ? [doc] : [];
    }
    return [...this.library.documents.values()].filter(doc => belongs(source, doc));
  }

  async load() {
    const sources = await this.library.store.getSources() ?? [];
    this.sources = sources.filter(source =>
      source && typeof source.path === 'string' && path.isAbsolute(source.path) && path.basename(source.path) &&
      typeof source.key === 'string' && typeof source.folder === 'boolean' &&
      Array.isArray(source.ignored) && Array.isArray(source.disabled) &&
      (source.obsidian === true && source.folder && typeof source.label === 'string' ||
        this.documents(source).some(doc => Boolean(doc.folderPath) === source.folder)));
    this.saved = JSON.stringify(this.sources);
    this.markLinked();
  }

  markLinked() {
    const keys = new Set(this.sources.filter(source => !source.paused).map(source => source.profileId + ':' + source.key));
    for (const doc of this.library.documents.values()) doc.linked = keys.has(doc.profileId + ':' + keyOf(doc));
  }

  async save() {
    const active = new Set([...this.library.documents.values()].map(doc => doc.profileId + ':' + keyOf(doc)));
    // A newly created vault may be a meeting destination before its first note.
    this.sources = this.sources.filter(source => source.obsidian || active.has(source.profileId + ':' + source.key));
    const data = JSON.stringify(this.sources);
    if (data !== (this.saved ?? '[]')) {
      await this.library.store.setSources(this.sources);
      this.saved = data;
    }
    this.markLinked();
    if (this.refresh) this.updateWatchers();
  }

  labelFor(source, file) {
    const base = path.basename(file).normalize('NFC');
    const taken = new Set([...this.library.documents.values()]
      .filter(doc => doc.folderPath && doc.profileId === source.profileId && !belongs(source, doc))
      .map(doc => doc.folderPath.split('/', 1)[0]));
    for (const other of this.sources) {
      if (other !== source && other.obsidian && other.profileId === source.profileId) taken.add(other.label);
    }
    let label = base;
    for (let i = 2; taken.has(label); i++) label = base + ' (' + i + ')';
    return label;
  }

  async select(selected, profileId, { folder, reconnectId, obsidian = false }) {
    const file = await fs.realpath(selected);
    if (!path.basename(file)) throw new Error('Choose a project folder instead of an entire drive.');
    const { identity } = await inspect(file, folder);
    const existing = this.sources.find(source => source.profileId === profileId && source.folder === folder &&
      (source.path === file || (identity && source.identity === identity)));
    if (existing) {
      if (!!existing.obsidian !== obsidian) {
        throw new Error('This folder is already connected. Remove it from the knowledge base before changing how it is connected.');
      }
      if (reconnectId && existing.key !== reconnectId) throw new Error('This file is already linked.');
      if (folder && existing.path !== file) existing.label = this.labelFor(existing, file);
      existing.path = file;
      if (identity !== existing.identity) delete existing.meetingOutput;
      existing.paused = false;
      if (!obsidian) existing.ignored = [];
      return existing;
    }
    const source = { path: file, identity, folder, profileId, ignored: [], disabled: [] };
    if (obsidian) source.obsidian = true;
    if (folder) {
      // The first folder importer persisted only this path hash.
      const legacy = createHash('sha256').update(file).digest('hex');
      const old = obsidian ? undefined : [...this.library.documents.values()].find(doc => doc.profileId === profileId && doc.folderKey === legacy);
      source.key = old ? legacy : randomUUID();
      source.label = old?.folderPath.split('/', 1)[0] || this.labelFor(source, file);
    } else if (reconnectId) {
      const doc = this.library.documents.get(reconnectId);
      if (!doc || doc.memory || doc.folderPath || doc.profileId !== profileId) throw new Error('Knowledge base item not found.');
      source.key = doc.id;
    }
    return source;
  }

  // Manual exclusions have to survive rescans, including across relaunches.
  exclude(doc) {
    const source = this.sources.find(item => item.folder && belongs(item, doc));
    if (source) source.ignored.push({ path: relativeName(doc), identity: doc.fileIdentity });
  }

  changeBranch(profileId, folderPath, enabled) {
    const [label, ...parts] = folderPath.split('/');
    const source = this.sources.find(item => item.folder && item.profileId === profileId && item.label === label);
    if (!source) return;
    const branch = parts.join('/');
    const identity = this.branches.get(source)?.get(branch);
    if (enabled === undefined) {
      if (branch) source.ignored.push({ path: branch, identity });
      else if (source.obsidian) this.sources = this.sources.filter(item => item !== source);
      return;
    }
    source.disabled = source.disabled.filter(item => !inside(item.path, branch));
    source.disabled.push({ path: branch, identity, enabled });
  }

  async sync(source, { stopped, failed, progress, advance, manual = false }) {
    const docs = this.documents(source);
    const original = manual ? await inspect(source.path, source.folder) : await locate(source);
    if (!original) {
      for (const doc of docs) this.library.setUnavailable(doc, true);
      return;
    }
    if (source.folder && original.file !== source.path) source.label = this.labelFor(source, original.file);
    source.path = original.file;
    source.identity = original.identity;
    let files;
    const legacy = [];
    if (source.folder) {
      const branches = new Map();
      files = await scanFolder(source, { dataDir: this.dataDir, stopped, failed, branches });
      if (stopped()) return;
      this.branches.set(source, branches);
      for (const missing of matchFiles(files, docs)) {
        this.library.setUnavailable(missing, true);
        if (manual && !missing.fileIdentity) legacy.push(missing);
      }
    } else {
      const name = path.basename(original.file).normalize('NFC');
      files = [{ ...original, name, label: name, previous: docs[0] }];
    }
    if (progress && source.folder) progress.total = files.length;
    const skipped = this.failures.get(source);
    const failures = new Map();
    this.failures.set(source, failures);
    for (const entry of files) {
      if (stopped()) return;
      advance?.();
      const { previous, name, folderPath, file, stamp, identity } = entry;
      try {
        if (previous && previous.fileStamp === stamp && previous.name === name &&
            (previous.fileIdentity === identity || (source.folder && !previous.fileIdentity))) {
          if (previous.folderPath !== folderPath || previous.fileIdentity !== identity) {
            await this.library.relabelFile(entry, enabledAfterSync(source, entry));
          }
          if (source.folder && !this.sources.includes(source)) this.sources.push(source);
          this.library.setUnavailable(previous, false);
          this.originals.set(previous, file);
          continue;
        }
        if (!manual && skipped?.get(file) === stamp) {
          failures.set(file, stamp);
          continue;
        }
        // Extraction can take minutes or fail. Exclude the last readable
        // copy as soon as its move into an unchecked branch is known.
        if (previous?.enabled && !enabledAfterSync(source, entry)) {
          await this.library.relabelFile(entry, false);
        }
        // A long PDF extraction can separate enumeration and reading by minutes.
        const current = await inspect(file);
        if (current.identity !== identity || current.stamp !== stamp) throw new Error('The file changed during import.');
        const { text: extracted } = await this.extract(file).catch(error => {
          // Unreadable formats in a code tree can be numerous. Retry once
          // their metadata changes, on manual import, or after a restart.
          if (!error.code && !previous) failures.set(file, stamp);
          throw error;
        });
        if (stopped()) return;
        const after = await inspect(file);
        if (after.stamp !== stamp || after.identity !== identity) throw new Error('The file changed during import.');
        const text = source.obsidian ? noteText(extracted) : extracted;
        if (!text.trim()) throw new Error('No readable text found.');
        if (!previous && legacy.length) {
          const match = this.library.matchLegacyFile(legacy, text);
          if (match) {
            entry.previous = match;
            legacy.splice(legacy.indexOf(match), 1);
          }
        }
        const id = await this.library.importFile(entry, text, source.profileId, source.folder ? source.key : undefined,
          enabledAfterSync(source, entry), source.obsidian);
        this.originals.set(this.library.documents.get(id), file);
        this.changed = true;
        if (!source.folder) source.key = id;
        if (!this.sources.includes(source)) {
          // A manual relink supersedes the missing location only after a successful read.
          if (!source.folder && previous) this.sources = this.sources.filter(item => !belongs(item, previous));
          this.sources.push(source);
        }
        if (entry.previous) await this.invalidate(id);
      } catch (error) {
        if (previous) this.library.setUnavailable(previous, true);
        failed(entry.label, error);
        if (error.code === 'ENOSPC' || error.code === 'EDQUOT') throw error;
      } finally {
        if (progress) progress.processed++;
      }
    }
    // Imported files already have their new paths. Keep offline copies under
    // the same root so removing the renamed folder also stops its sync.
    if (source.folder) for (const { id } of docs) {
      if (stopped()) return;
      const previous = this.library.documents.get(id);
      if (!previous?.unavailable || inside(previous.folderPath, source.label)) continue;
      const [, ...parts] = previous.folderPath.split('/');
      const folderPath = [source.label, ...parts].join('/');
      try {
        await this.library.relabelFile({ previous, folderPath, identity: previous.fileIdentity });
      } catch (error) {
        failed(folderPath + '/' + previous.name, error);
        if (error.code === 'ENOSPC' || error.code === 'EDQUOT') throw error;
      }
    }
    if (manual && !files.length && !stopped()) {
      if (source.obsidian && this.branches.get(source)?.has('')) {
        const entries = await fs.readdir(source.path, { withFileTypes: true });
        if (entries.every(entry => entry.name.startsWith('.')) ||
            entries.some(entry => entry.name === '.obsidian' && entry.isDirectory())) {
          if (!this.sources.includes(source)) this.sources.push(source);
          return;
        }
      }
      failed(source.label, new Error(source.obsidian
        ? 'No Markdown notes found. Choose an Obsidian vault or a subfolder with .md files.'
        : 'No files found in this folder or its subfolders.'));
    }
  }

  // Notifications are hints. Rescan on startup and periodically as well, for
  // dropped events, moved folders, unmounted drives and network filesystems.
  start(refresh) {
    this.refresh = refresh;
    this.updateWatchers();
    this.poll ??= setInterval(() => this.schedule(0), 60_000).unref();
    if (this.sources.length) this.schedule(0);
  }

  schedule(delay = 650) {
    if (!this.refresh || !this.sources.some(source => !source.paused)) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, delay).unref();
  }

  updateWatchers() {
    const wanted = new Map();
    for (const source of this.sources) {
      if (source.paused) continue;
      const directory = source.folder ? source.path : path.dirname(source.path);
      wanted.set(directory, Boolean(source.folder || wanted.get(directory)));
    }
    for (const [directory, current] of this.watchers) {
      if (wanted.get(directory) === current.folder) continue;
      current.watcher.close();
      this.watchers.delete(directory);
    }
    for (const [directory, folder] of wanted) {
      if (this.watchers.has(directory)) continue;
      try {
        const recursive = folder && process.platform !== 'linux';
        const watcher = watch(directory, { recursive, persistent: false }, (_type, name) => {
          if (folder || !name || this.sources.some(item => item.path === path.join(directory, name))) this.schedule();
        });
        watcher.on('error', () => {
          watcher.close();
          this.watchers.delete(directory);
        });
        this.watchers.set(directory, { folder, watcher });
      } catch { /* Polling also covers paths that cannot be watched. */ }
    }
  }

  close() {
    this.refresh = undefined;
    clearTimeout(this.timer);
    clearInterval(this.poll);
    this.poll = undefined;
    for (const { watcher } of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }
}

module.exports = { LinkedSources };
