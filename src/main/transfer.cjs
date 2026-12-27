const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { dialog, nativeImage } = require('electron');
const { UiError } = require('../shared/errors.cjs');
const { memoryKey, memoryKeys } = require('../knowledge/profile-memory.cjs');
const { createThemeTransfer } = require('./theme-transfer.cjs');
const { imageKey } = require('../shared/note-canvas.js');
const { copyRecord } = require('../prompts/overrides.cjs');
const { check, exportData, readData, previewData, importCustomThemes, importPrompts, importMaterials, importChats, builtinIds } = require('./transfer-format.cjs');

const LIMIT = 128 * 1024 * 1024;
const filters = [{ name: 'Artёmio JSON', extensions: ['json'] }];

function checkSize(bytes) {
  if (bytes > LIMIT) throw new UiError('JSON files are limited to 128 MB. Export fewer chats at a time.');
}

function parseFile(bytes) {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new UiError('Invalid Artёmio JSON file.'); }
}

async function readFile(file, used = 0) {
  const stat = await fs.lstat(file);
  check(stat.isFile());
  checkSize(used + stat.size);
  const bytes = await fs.readFile(file);
  checkSize(used + bytes.length);
  return bytes;
}

function decodeImage(encoded) {
  const bytes = Buffer.from(encoded, 'base64');
  check(bytes.length >= 33 && bytes.toString('base64') === encoded &&
    bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' && bytes.toString('ascii', 12, 16) === 'IHDR');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  check(width && height && width <= 32768 && height <= 32768 && width * height <= 40000000);
  const image = nativeImage.createFromBuffer(bytes);
  check(!image.isEmpty());
  const preview = image.resize(width >= height ? { width: 320 } : { height: 320 }).toDataURL();
  return { bytes, preview };
}

function createTransfer({ dataDir }, parts) {
  const imageDir = path.join(dataDir, 'images');
  const { knowledgeBase } = parts.materials;
  const materials = parts.materials.state;
  const settings = parts.settings.state;
  const sessions = parts.sessions.state;
  const attachments = parts.attachments.state;
  let pending, busy = false;

  function requireIdle() {
    if (parts.lifecycle.state.quitting || parts.providers.profileChangeLocked() || parts.live.liveStatus() ||
        parts.recording.state.sessionRunning || sessions.deletingHistory || attachments.editingQuickReplyAttachments ||
        materials.importingKnowledgeProfileId || materials.deletingMaterialProfile) {
      throw new UiError('Finish the current operation and stop recording before transferring data.');
    }
  }

  async function writeExport(filePath, text) {
    const parent = await fs.realpath(path.dirname(filePath));
    const relative = path.relative(await fs.realpath(dataDir), parent);
    if (!(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))) {
      throw new UiError('Save the JSON file outside the Artёmio data folder.');
    }
    const temporary = path.join(parent, '.artemio-' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, filePath);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }

  async function exportFile({ scope, ids }) {
    requireIdle();
    const profile = scope === 'profile';
    check(profile || (scope === 'history' && Array.isArray(ids)));
    const selected = new Set(profile ? [] : ids);
    const chats = sessions.sessions.filter(chat => parts.sessions.hasHistory(chat) && (profile || selected.has(chat.id)));
    if (!profile && (!chats.length || chats.length !== selected.size)) throw new UiError('Select at least one saved chat.');
    const { canceled, filePath } = await dialog.showSaveDialog(parts.windows.dialogParent(), {
      title: parts.presentation.ui(profile ? 'Export profile' : 'Export chats'),
      defaultPath: profile ? 'artemio-profile.json' : 'artemio-chats.json', filters,
    });
    if (canceled || !filePath) return false;
    requireIdle();
    const documents = [];
    let used = 0;
    if (profile) {
      for (const { id, profileId, name, memory, automatic, enabled, folderPath, obsidian } of knowledgeBase.list()) {
        // A connected vault can contain an entire personal archive. Keep its index local.
        if (obsidian || materials.pendingKnowledgeRemovals.has(id)) continue;
        check(/^[0-9a-f-]{36}$/.test(id));
        const record = await knowledgeBase.read(id);
        check(typeof record?.text === 'string');
        // The extracted text is portable. Local paths, sync rules and vectors stay here.
        const document = { profileId, name, text: record.text, memory, automatic, enabled, folderPath };
        used += Buffer.byteLength(JSON.stringify(document));
        checkSize(used);
        documents.push(document);
      }
    }
    const sources = new Map();
    const data = exportData(parts, chats, item => {
      if (item.kind === 'canvas') {
        check(imageKey(item.image));
        item = { path: path.join(imageDir, item.image + '.png') };
      }
      if (item.inline) {
        check(typeof item.inline === 'string' && /^data:image\/(png|jpeg);base64,/.test(item.inline));
      } else if (!item.path || path.dirname(item.path) !== imageDir || !item.path.endsWith('.png')) {
        throw new UiError('Could not read an attachment from this profile.');
      }
      const source = item.inline || item.path;
      if (!sources.has(source)) sources.set(source, sources.size);
      return sources.get(source);
    }, profile ? documents : undefined);
    data.images = [];
    used = Buffer.byteLength(JSON.stringify(data));
    checkSize(used);
    for (const source of sources.keys()) {
      let encoded;
      if (source.startsWith('data:image/png;')) encoded = source.split(',')[1];
      else if (source.startsWith('data:image/jpeg;')) {
        const image = nativeImage.createFromDataURL(source);
        check(!image.isEmpty());
        encoded = image.toPNG().toString('base64');
      } else encoded = (await readFile(source, used)).toString('base64');
      used += encoded.length + 3;
      checkSize(used);
      data.images.push(encoded);
    }
    const text = JSON.stringify(data);
    checkSize(Buffer.byteLength(text));
    await writeExport(filePath, text);
    return true;
  }

  async function openFile(scope) {
    requireIdle();
    check(scope === 'profile' || scope === 'history');
    pending = undefined;
    const { canceled, filePaths } = await dialog.showOpenDialog(parts.windows.dialogParent(), {
      title: parts.presentation.ui(scope === 'profile' ? 'Import profile' : 'Import chats'),
      properties: ['openFile'], filters,
    });
    if (canceled || !filePaths?.length) return null;
    const data = readData(parseFile(await readFile(filePaths[0])), scope);
    const preview = { ...previewData(data), token: randomUUID(), name: path.basename(filePaths[0]) };
    pending = { data, preview };
    return preview;
  }

  async function importFile({ token, sections, chats, includeFiles }) {
    requireIdle();
    if (!pending || pending.preview.token !== token) throw new UiError('Choose the JSON file again.');
    const { data, preview } = pending;
    check(Array.isArray(sections) && sections.every(key => preview.sections.includes(key)));
    check(Array.isArray(chats) && chats.every(i => Number.isInteger(i) && i >= 0 && i < data.chats.length));
    check(sections.length + chats.length > 0 && typeof includeFiles === 'boolean');
    if (parts.persistence.state.readOnly) throw new UiError('Could not save imported data.');
    const selected = new Set(sections);
    const indices = new Set(chats);
    const { profile } = data;
    const images = new Map();
    let previewBytes = 0;
    function restoreFiles(rows) {
      if (!includeFiles) return [];
      return rows.map(({ image, ...item }) => {
        const file = { id: randomUUID(), ...item };
        if (item.kind === 'document') return file;
        if (!images.has(image)) {
          images.set(image, { ...decodeImage(data.images[image]), path: path.join(imageDir, randomUUID() + '.png') });
        }
        const stored = images.get(image);
        previewBytes += stored.preview.length;
        checkSize(previewBytes);
        return { ...file, path: stored.path, preview: stored.preview };
      });
    }

    const modeIds = new Map(Array.from(builtinIds, id => [id, id]));
    const profileIds = new Map([['global', 'global']]);
    const next = copyRecord(settings.preferences, selected.has('settings') ? profile.settings : {});
    if (selected.has('settings') && profile.settings.customThemes) importCustomThemes(next, settings.preferences.customThemes);
    const modes = selected.has('prompts') && importPrompts(profile.prompts, next, settings.modes, modeIds);
    const added = selected.has('materials') ? importMaterials(profile.materials, next, profileIds) : null;
    const oldReplies = attachments.quickReplyAttachments;
    let replies;
    if (selected.has('replies')) {
      next.quickReplies = profile.replies.map(slot => slot.text);
      if (includeFiles && preview.repliesFiles) replies = profile.replies.map(slot => restoreFiles(slot.attachments));
    }
    const imported = importChats(data.chats, indices, parts.sessions.sessionRecord, modeIds, profileIds, restoreFiles);

    const written = [], documents = [];
    const previousKeys = settings.preferences.shortcuts;
    const undo = [];
    const replace = (target, key, value) => {
      const old = target[key];
      undo.push(() => { target[key] = old; });
      target[key] = value;
    };
    try {
      if (images.size) await fs.mkdir(imageDir, { recursive: true, mode: 0o700 });
      for (const image of images.values()) {
        const handle = await fs.open(image.path, 'wx', 0o600);
        written.push(image.path);
        try { await handle.writeFile(image.bytes); }
        finally { await handle.close(); }
      }
      const memories = added && memoryKeys(knowledgeBase);
      for (const doc of added?.documents || []) {
        if (doc.memory) {
          const key = memoryKey(doc.profileId, doc.text);
          if (memories.has(key)) continue;
          memories.add(key);
        }
        documents.push(await knowledgeBase.add(doc.name, doc.text, doc.profileId, doc));
      }
      requireIdle();
      if (selected.has('shortcuts')) {
        next.shortcuts = { ...previousKeys, ...profile.shortcuts };
        await parts.shortcuts.saveShortcuts(next.shortcuts);
        undo.push(() => parts.shortcuts.saveShortcuts(previousKeys));
      }
      if (selected.size) replace(settings, 'preferences', next);
      if (modes) replace(settings, 'modes', modes);
      if (replies) replace(attachments, 'quickReplyAttachments', replies);
      if (added) {
        replace(materials, 'materialProfiles', [...materials.materialProfiles, ...added.profiles]);
        replace(materials, 'contextItems', [...materials.contextItems, ...added.context]);
      }
      if (imported.length) replace(sessions, 'sessions', [...imported, ...sessions.sessions]);
      if (!await parts.persistence.flush()) throw new UiError('Could not save imported data.');
    } catch (error) {
      for (const revert of undo.reverse()) {
        try { await revert(); } catch (failure) { parts.presentation.report(failure); }
      }
      await Promise.allSettled([
        ...written.map(file => fs.rm(file, { force: true })),
        // A running semantic index may have picked up these files before commit.
        ...documents.map(id => parts.materials.removeKnowledgeDocument(id)),
      ]);
      parts.presentation.update();
      throw error;
    }
    pending = undefined;
    if (replies) {
      for (const item of oldReplies.flat()) if (item.path) await parts.attachments.deleteUnusedImage(item);
    }
    if (documents.length) materials.semanticIndex?.refresh();
    if (selected.has('settings')) {
      parts.windows.applyTheme();
      if (!next.autoReply) parts.answers.clearAutoReply();
      parts.recording.state.audio?.setEngine?.(parts.recording.speechEngine(next), next.whisperLanguage);
      parts.recording.state.audioStatus = parts.recording.idleAudioStatus();
      parts.windows.applyAppearance();
      parts.windows.applyTopLevel();
      parts.windows.applyPrivacy();
      parts.windows.updateApplicationMenu();
      parts.windows.updateTray();
    }
    parts.presentation.update();
    return parts.presentation.snapshot();
  }

  const themes = createThemeTransfer(parts, { dialog, filters, writeExport });
  const exclusive = handler => async payload => {
    if (busy || parts.lifecycle.state.quitting) throw new UiError('A transfer is already in progress.');
    busy = true;
    try { return await handler(payload); }
    finally { busy = false; }
  };
  return {
    isBusy: () => busy,
    writeExport, decodeImage,
    actions: {
      'export-themes': exclusive(themes.exportFile),
      'preview-theme-import': exclusive(themes.preview),
      'import-themes': exclusive(themes.importFile),
      'cancel-theme-import': token => { if (!busy) themes.cancel(token); },
      'export-json': exclusive(exportFile),
      'preview-import': exclusive(openFile),
      'import-json': exclusive(importFile),
      'cancel-import': token => { if (!busy && pending?.preview.token === token) pending = undefined; },
    },
  };
}

module.exports = { createTransfer, readFile, decodeImage };
