const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { noteFile, identifyCanvases, exportName, exportNote } = require('../../conversation/note-files.cjs');

function bindNotepad(window, parts, initialIndex, dialog, hide) {
  const session = parts.sessions.active();
  if (session.noteFiles) identifyCanvases(session.noteFiles);
  const web = window.webContents;
  const current = () => !window.isDestroyed() && !parts.lifecycle.state.quitting && session === parts.sessions.active();
  const allowed = event => current() && event.senderFrame === web.mainFrame;
  const images = parts.attachments.openNoteImages(session);
  web.once('destroyed', () => void images.close().catch(parts.presentation.report));

  web.ipc.handle('put-note-image', async (event, bytes) => {
    if (!allowed(event)) return;
    const id = await images.put(bytes);
    if (current()) return id;
  });
  web.ipc.handle('read-note-image', async (event, id) => {
    if (!allowed(event)) return;
    const bytes = await images.read(id);
    if (current()) return bytes;
  });

  // Send the files once, never on a transcript or streaming answer update.
  web.on('did-finish-load', () => {
    if (!current()) return;
    web.send('tab-content', {
      locale: parts.settings.state.preferences.uiLocale, incognito: !!session.incognito,
      files: session.noteFiles || [], index: initialIndex ?? session.noteIndex, mac: process.platform === 'darwin',
    });
    initialIndex = undefined;
  });
  // Cmd+N normally starts a chat. In this window it belongs to the editor.
  web.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !current() || !(input.meta || input.control) ||
        input.alt || input.shift || input.code !== 'KeyN') return;
    event.preventDefault();
    if (!input.isAutoRepeat) web.send('tab-content', { create: true });
  });

  web.ipc.on('hide-notepad', event => {
    if (allowed(event) && window.isVisible()) hide();
  });

  web.ipc.on('select-note', (event, index) => {
    if (!allowed(event) || !Number.isInteger(index) || !session.noteFiles?.[index] || session.noteIndex === index) return;
    session.noteIndex = index;
    if (!session.incognito) parts.persistence.save();
  });

  // One writer per chat. Apply changes in IPC order before waiting for SQLite.
  web.ipc.handle('edit-note', (event, index, value) => {
    if (!allowed(event) || !Number.isInteger(index) || index < 0) return false;
    const files = session.noteFiles || [];
    const size = files.length;
    if (value === null) {
      if (index >= size) return false;
      files.splice(index, 1);
    } else {
      const file = noteFile(value, { mapImage: images.lookup });
      if (!file || index > size) return false;
      if (file.format === 'canvas') {
        // The renderer edits the drawing, never its sync identity.
        file.canvasId = files[index]?.canvasId ?? randomUUID();
      }
      files[index] = file;
    }
    if (files.length) {
      session.noteFiles = files;
      session.noteIndex = Math.min(index, files.length - 1);
    } else {
      delete session.noteFiles;
      delete session.noteIndex;
    }
    if (size !== files.length) parts.presentation.update();
    return session.incognito || parts.persistence.checkpoint();
  });

  // Only process file bytes supplied by the editor. The renderer never gets
  // a local path. WordML exposes text and styles without loading HTML resources.
  if (process.platform === 'darwin') web.ipc.handle('read-note-rtf', async (event, bytes) => {
    if (!allowed(event) || !(bytes instanceof Uint8Array) || bytes.length > 20_000_000 ||
        Buffer.from(bytes.subarray(0, 5)).toString() !== '{\\rtf') return;
    const xml = await new Promise(resolve => {
      const task = execFile('/usr/bin/textutil',
        ['-format', 'rtf', '-stdin', '-convert', 'wordml', '-stdout', '-strip', '-noload', '-nostore'],
        { timeout: 10000, maxBuffer: 40_000_000 }, (error, output) => resolve(error ? undefined : output));
      task.stdin.on('error', () => resolve());
      task.stdin.end(bytes);
    });
    if (current()) return xml;
  });

  let exporting = false;
  web.ipc.handle('export-note', async (event, index, png) => {
    if (!allowed(event) || !Number.isInteger(index) || session.incognito || exporting ||
        !window.isVisible() || parts.attachments.state.capturing) return false;
    const file = session.noteFiles?.[index];
    if (!file) return false;
    const canvas = file.format === 'canvas';
    if (png !== undefined && (!canvas || !(png instanceof Uint8Array) || png.length > 32_000_000 ||
        Buffer.from(png.subarray(0, 8)).toString('hex') !== '89504e470d0a1a0a')) return false;
    const format = canvas ? (png ? 'png' : 'svg') : file.format;
    exporting = true;
    try {
      const { ui } = parts.presentation;
      const result = await dialog.showSaveDialog(window, {
        title: ui('Export note'), defaultPath: exportName({ name: file.name, format }),
        filters: [{ name: format === 'md' ? 'Markdown' : format === 'txt' ? ui('Text files') : format.toUpperCase(), extensions: [format] }],
      });
      if (result.canceled || !current()) return;
      const assets = canvas && !png ? await images.forExport(file) : undefined;
      if (!current()) return;
      await parts.transfer.writeExport(result.filePath, png ?? exportNote(file, assets));
      return true;
    } catch {
      return false;
    } finally { exporting = false; }
  });
}

module.exports = { bindNotepad };
