const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID, randomBytes } = require('node:crypto');
const { credentials, remoteStore, failed } = require('./vault.cjs');
const { captureMedia, mediaStore } = require('./media.cjs');
const { names, captureProfile, reconcileProfile, stageProfile } = require('./profile.cjs');
const { digest, localHistory, fingerprints, same, reconcile, applyChanges } = require('./merge.cjs');
const { UiError } = require('../../shared/errors.cjs');
const { reviewWindow } = require('../review-window.cjs');
const { canvasImageIds } = require('../../conversation/note-files.cjs');
const { DATABASE } = require('../history-database.cjs');

const wait = () => new UiError('Sync will resume when the session is idle.');
const storageError = () => new UiError('Could not save connection settings.');

function createSync({ dataDir, linux }, parts, { safeStorage, BrowserWindow, nativeImage }) {
  const file = path.join(dataDir, 'sync.json');
  let auth, encrypted, timer, controller, running, configuring, lastSync, error, tag, deferred, conflicts = 0;
  const directory = path.join(dataDir, 'images');
  let groupBase = {}, pending = [];
  let base = new Map(), restoreProblem = false;
  const stopped = () => parts.lifecycle.state.quitting;
  function idle() {
    return !stopped() && !parts.persistence.state.readOnly && !parts.persistence.state.historyProblem &&
      !parts.sessions.active()?.incognito && !parts.sessions.state.deletingHistory &&
      !parts.recording.state.sessionRunning && !parts.recording.state.audioBusy && !parts.recording.state.permissionsOnboarding &&
      !parts.materials.state.importingKnowledgeProfileId && !parts.materials.state.deletingMaterialProfile &&
      !parts.providers.profileChangeLocked() && !parts.live.liveStatus() && !parts.transfer.isBusy();
  }
  function syncStatus() {
    return { enabled: !!auth, scopes: Object.keys(auth?.scopes || {}), pending: pending.map(item => item.key), busy: !!running || !!configuring, sessionOnly: !!auth && !encrypted,
      lastSync, error: error && parts.presentation.ui(error), restoreProblem, deferred, conflicts };
  }
  async function secure() {
    if (!safeStorage || (linux && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))) return false;
    return safeStorage.isAsyncEncryptionAvailable();
  }
  async function persist() {
    if (!encrypted) return;
    const temp = file + '.' + randomUUID();
    try {
      await fs.writeFile(temp, JSON.stringify({ version: 1, encrypted, base: [...base], groupBase, lastSync, tag: deferred ? undefined : tag }), { mode: 0o600, flag: 'wx' });
      await fs.rename(temp, file);
    } catch { throw storageError(); }
    finally { await fs.rm(temp, { force: true }).catch(() => {}); }
  }
  function schedule() {
    clearTimeout(timer);
    if (!auth || stopped()) return;
    timer = setTimeout(() => { void syncNow().catch(() => {}); }, 60000);
    timer.unref();
  }

  async function loadSync() {
    try {
      const row = JSON.parse(await fs.readFile(file, 'utf8'));
      if (row.version !== 1 || !Array.isArray(row.base) || !await secure()) throw storageError();
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(row.encrypted, 'base64'));
      const saved = credentials(JSON.parse(result));
      // Reusing the connection with a missing database is a restore, never a
      // request to propagate deletion of every chat from the old installation.
      const database = await fs.stat(path.join(dataDir, DATABASE)).catch(e => {
        if (e.code !== 'ENOENT') throw e;
      });
      base = new Map(database ? row.base : []);
      groupBase = database && row.groupBase || {};
      encrypted = row.encrypted;
      auth = saved;
      lastSync = row.lastSync;
      tag = database && row.tag;
    } catch (e) {
      if (e.code !== 'ENOENT') {
        restoreProblem = true;
        error = 'Could not restore sync. Reconnect this device.';
      }
    }
  }

  async function exchange(signal, choice) {
    const remote = remoteStore(auth, signal);
    const sessions = parts.sessions.state;
    const profile = await captureProfile(parts, auth.scopes);
    const media = auth.scopes.attachments && await captureMedia(sessions.sessions, directory, nativeImage);
    const local = localHistory(sessions.sessions, media?.image);
    const hashes = fingerprints(local);
    const unchanged = () => idle() && profile.unchanged() && same(hashes, fingerprints(localHistory(sessions.sessions, media?.image)));
    for (let attempt = 0; attempt < 3; attempt++) {
      const clean = Object.entries(profile.source).every(([key, value]) => groupBase[key] === digest(value));
      const result = await remote.read(!choice && clean && !pending.length && !deferred && same(hashes, base) ? tag : undefined);
      signal.throwIfAborted();
      if (result.unchanged) return;
      if (!unchanged()) throw wait();
      const activeId = parts.sessions.active()?.id;
      const legacy = Array.isArray(result.records);
      const vault = legacy ? { history: result.records } : result.records;
      if (!legacy && (vault?.version !== 2 || !Array.isArray(vault.history) ||
          !vault.groups || Array.isArray(vault.groups) || typeof vault.groups !== 'object')) throw failed();
      const files = mediaStore(directory, media, vault.images);
      const merged = reconcile(local, vault.history, base, activeId, media ? files.remoteImage : undefined);
      const groups = reconcileProfile(profile, vault.groups || {}, groupBase, choice);
      const writing = merged.dirty || groups.dirty || !result.tag;
      const extended = vault.version === 2 || Object.keys(auth.scopes).length > 0;
      const data = writing && extended ? { version: 2, groups: groups.groups, ...files.pack(merged, vault.history) } : merged.records;
      const nextTag = writing ? await remote.write(data, result.tag) : result.tag;
      if (!nextTag) continue;
      signal.throwIfAborted();
      // The app remains usable during network requests. Never overwrite edits,
      // switch a live chat or revive locally removed data from an old snapshot.
      if (writing && (activeId !== parts.sessions.active()?.id || !unchanged())) throw wait();
      if (merged.changes.size || Object.keys(groups.incoming).length) {
        const undo = [], replaced = new Set();
        if (media) for (const chat of sessions.sessions) {
          if (!merged.changes.has(chat.id)) continue;
          for (const row of chat.messages) for (const image of row.images || []) replaced.add(image.path);
          for (const id of canvasImageIds(chat.noteFiles)) replaced.add(path.join(directory, id + '.png'));
        }
        try {
          if (media) await files.restore(merged.changes, undo, parts.transfer.decodeImage);
          const apply = await stageProfile(parts, profile, groups, undo);
          signal.throwIfAborted();
          if (activeId !== parts.sessions.active()?.id || !unchanged()) throw wait();
          if (merged.changes.size) undo.push(applyChanges(parts, merged, !!media));
          apply();
          if (!await parts.persistence.flush()) throw storageError();
        } catch (reason) {
          for (const rollback of undo.reverse()) {
            try { await rollback(); } catch (error) { parts.presentation.report(error); }
          }
          throw reason;
        }
        for (const file of replaced) await parts.attachments.deleteUnusedImage({ path: file });
        if (groups.incoming.materials) {
          parts.materials.invalidateKnowledge();
          await parts.materials.finishKnowledgeRemovals();
          parts.materials.state.semanticIndex?.refresh();
        }
        if (groups.incoming.settings) {
          parts.windows.applyTheme();
          parts.windows.applyAppearance();
        }
      }
      groupBase = groups.next;
      pending = groups.pending;
      signal.throwIfAborted();
      base = merged.next;
      deferred = merged.deferred;
      conflicts += merged.conflicts;
      tag = nextTag;
      lastSync = Date.now();
      await persist();
      return;
    }
    throw failed();
  }

  function syncNow(choice) {
    if (running) return running;
    if (!auth || stopped()) return false;
    clearTimeout(timer);
    controller = new AbortController();
    const { signal } = controller;
    running = Promise.resolve().then(async () => {
      if (!idle() || !await parts.persistence.commitEdits()) throw wait();
      signal.throwIfAborted();
      await exchange(signal, choice);
      lastSync = Date.now();
      error = undefined;
      return true;
    }).catch(reason => {
      if (signal.aborted) return false;
      const problem = reason instanceof UiError ? reason : failed();
      error = problem.notice.key;
      throw problem;
    }).finally(() => {
      running = controller = undefined;
      schedule();
      if (!stopped()) parts.presentation.update();
    });
    parts.presentation.update();
    return running;
  }

  async function configure(input) {
    if (stopped() || !input || configuring) return false;
    if (input.operation === 'list') return { ...syncStatus(), url: auth?.url };
    if (input.operation === 'generate') return randomBytes(32).toString('base64url');
    if (input.operation === 'resolve') {
      const match = pending.find(item => item.key === input.key);
      if (running || !match || !['local', 'remote'].includes(input.side)) return false;
      return syncNow({ ...match, side: input.side });
    }
    if (input.operation === 'now') return syncNow();
    if (input.operation !== 'disable' && input.operation !== 'enable') return false;
    const local = configuring = new AbortController();
    try {
      if (input.operation === 'disable') {
        controller?.abort();
        await running?.catch(() => {});
        clearTimeout(timer);
        await fs.rm(file, { force: true });
        auth = encrypted = tag = lastSync = deferred = error = undefined;
        restoreProblem = false;
        conflicts = 0;
        base.clear();
        groupBase = {};
        pending = [];
        return true;
      }
      if (auth || !idle()) throw wait();
      const next = credentials(input);
      const { ui } = parts.presentation;
      const accepted = await reviewWindow(parts, BrowserWindow, {
        title: 'Enable encrypted sync?', source: 'Artёmio', apply: 'Enable sync',
        changes: [
          ...Object.keys(next.scopes).map(key => ({ name: ui('Encrypted sync'), text: ui(names[key]) })),
          { name: ui('Server address'), text: next.url },
          { name: ui('History'), text: ui('Sync chat text, transcripts and notes. Deletions sync too. Save the key separately.') },
        ],
      }, local.signal, () => !stopped() && idle());
      if (!accepted) return false;
      if (await secure()) encrypted = (await safeStorage.encryptStringAsync(JSON.stringify(next))).toString('base64');
      else await fs.rm(file, { force: true });
      local.signal.throwIfAborted();
      restoreProblem = false;
      auth = next;
      try {
        if (!await syncNow()) return false;
      } catch (problem) {
        clearTimeout(timer);
        auth = encrypted = tag = deferred = lastSync = undefined;
        conflicts = 0;
        base.clear();
        groupBase = {};
        pending = [];
        throw problem;
      }
      return true;
    } finally {
      configuring = undefined;
      if (!stopped()) parts.presentation.update();
    }
  }
  function stopSync() {
    clearTimeout(timer);
    configuring?.abort();
    controller?.abort();
    return running;
  }
  return {
    includeAttachments: () => !!auth?.scopes.attachments,
    actions: { 'history-sync': configure }, syncStatus, loadSync, stopSync,
    startSync() { if (auth) void syncNow().catch(() => {}); },
  };
}

module.exports = { createSync };
