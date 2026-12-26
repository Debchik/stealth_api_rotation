const path = require('node:path');
const { DOCUMENT_EXTENSIONS, extensionOf } = require('../knowledge/file-formats.cjs');
const { prompt } = require('../prompts/registry.cjs');
const { externalWindow } = require('./capture-target.cjs');
const { textFile } = require('./file-search.cjs');
const { documentBytes } = require('./local-document.cjs');
const { WINDOW_TEXT_LIMIT } = require('./window-reader.cjs');

const privateKey = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;

function protectedFile(file, dataDir) {
  if (!file) return false;
  if (typeof file !== 'string' || (dataDir && (file === dataDir || file.startsWith(dataDir + path.sep)))) return true;
  return file.split(/[\\/]/).some(name =>
    /^(?:\.env|\.ssh|\.gnupg|\.aws|keychains|passwords?|credentials?|secrets?)(?:[._-]|$)/i.test(name)) ||
    /\.(?:pem|p12|pfx|key|kdbx)$/i.test(file);
}

// An accessibility attribute is supplied by another application. It must
// never grant file access, even if it looks exactly like a local filename.
function candidate(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file) !== file ||
      /^[\\/]{2}/.test(file) || /[\p{Cc}\p{Cf}]/u.test(file)) return false;
  const relative = file.slice(path.parse(file).root.length);
  if (relative.includes(':') || relative.split(path.sep).some(name =>
    name.startsWith('.') || /^(appdata|library)$/i.test(name))) return false;
  if (/^(dev|proc|run|sys|etc|system|windows|programdata|program files|private)([\\/]|$)/i.test(relative)) return false;
  const extension = extensionOf(file);
  return textFile(file) || extension === 'pdf' || DOCUMENT_EXTENSIONS.includes(extension);
}

function createWindowContext(environment, parts, { dialog }, generation) {
  const preferences = () => parts.settings.state.preferences;
  // Neither the approved path nor its contents belong in settings or IPC.
  const approvedFiles = new WeakMap();
  const targetWindow = () => {
    const target = preferences().contextTarget;
    if (!environment.wayland && target?.kind === 'window' && externalWindow(target)) return target;
  };

  function configure({ id, field, enabled } = {}) {
    const target = targetWindow();
    if (!target || target.id !== id || !['selection', 'document'].includes(field) ||
        typeof enabled !== 'boolean' || parts.lifecycle.state.quitting) return false;
    if (target.text?.[field] !== enabled) {
      target.text = { ...target.text, [field]:enabled };
      parts.answers.cancelScreenPreview();
      parts.presentation.update();
    }
    return true;
  }

  function windowCurrent({ session, options, id, revision }) {
    const target = targetWindow();
    return !!target && target.id === id && target.text === options && revision !== null && revision === generation() &&
      session === parts.sessions.active() && !session.incognito && !preferences().transcribeMode &&
      parts.settings.currentMode().id !== 'plain' && !parts.lifecycle.state.quitting;
  }

  async function savedDocument(file, capture) {
    if (!candidate(file)) return;
    if (approvedFiles.get(capture.options) !== file) {
      const { canceled, filePaths } = await dialog.showOpenDialog(parts.windows.dialogParent(), {
        message: parts.presentation.ui('To share the saved text, choose the document open in the selected window. Artёmio will reread it for each manual question.'),
        properties: ['openFile'],
      });
      if (canceled || filePaths.length !== 1 || filePaths[0] !== file || !windowCurrent(capture)) return;
      approvedFiles.set(capture.options, file);
    }
    const bytes = await documentBytes(file);
    if (!bytes || !windowCurrent(capture)) return;
    // Decode the bounded snapshot through the existing attachment reader. Do
    // not let a path change between validation and a PDF or Office subprocess.
    const doc = await parts.attachments.readDocumentFile({ name:path.basename(file), bytes }, undefined, { incognito:true });
    return doc.text;
  }

  async function readWindow({ session, kind, request }) {
    const target = targetWindow();
    if (!target?.text || kind !== 'assist' || request.screenText || environment.uiFixture) return;
    const options = target.text;
    const selection = options.selection === true, document = options.document === true;
    const capture = { session, options, id:target.id, revision:generation() };
    if ((!selection && !document) || !windowCurrent(capture)) return;
    let result;
    try { result = await parts.attachments.readWindowText(target, { selection, document }); }
    catch { /* Never log helper errors or include their output in a request. */ }
    // A stale capture must cancel the pending send, even when it has no text.
    if (!windowCurrent(capture)) return capture;
    const data = {};
    const notes = [];
    const { ui } = parts.presentation;
    const protectedResult = () => ({ ...capture, prompt:'', notice:ui('Protected fields are excluded.') });
    if (protectedFile(result?.path, environment.dataDir) || privateKey.test(result?.selection) ||
        privateKey.test(result?.document) || result?.unavailable === 'protected') return protectedResult();
    let reason = result?.unavailable;
    const blocked = ['permission', 'not-found', 'unsupported'].includes(reason);
    function include(key, value) {
      if (blocked || typeof value !== 'string' || !value.trim() || value.includes('\0')) return false;
      if (value.length > WINDOW_TEXT_LIMIT) {
        reason = 'too-large';
        return false;
      }
      data[key] = value;
      return true;
    }
    if (selection) notes.push(ui(include('selection', result?.selection) ? 'Selected text included.' : 'No selected text included.'));
    if (document) {
      if (include('document', result?.document)) notes.push(ui('Active document included.'));
      else if (!blocked && result?.path && !result.document && reason !== 'too-large') {
        let text;
        try { text = await savedDocument(result.path, capture); }
        catch (error) {
          // All three local document decoders use the same length error.
          // Never forward arbitrary parser diagnostics or paths to the UI.
          if (error?.message === 'This document is too long. Import an excerpt of up to 100,000 characters.') reason = 'too-large';
        }
        if (!windowCurrent(capture)) return capture;
        if (privateKey.test(text)) return protectedResult();
        if (include('savedDocument', text)) notes.push(ui('Saved document included. Unsaved edits may be missing.'));
        else notes.push(ui(reason === 'too-large' ? 'No active document included.'
          : 'Saved text unavailable. Choose the same local document or attach it manually.'));
      } else notes.push(ui('No active document included.'));
    }
    if ((selection && !data.selection) || (document && !data.document && !data.savedDocument)) {
      if (reason === 'permission' && environment.macOS) notes.push(ui('Allow Artёmio in System Settings → Privacy & Security → Accessibility.'));
      else if (reason === 'too-large') notes.push(ui('Text over 100,000 characters is omitted. Select a shorter passage.'));
      else if (reason === 'not-found') notes.push(ui('The selected window is unavailable. Choose a window again.'));
      else if (!result?.path) notes.push(ui('Keep the chosen window active. If the app does not share text, paste it into your question.'));
    }
    capture.notice = notes.join(' ');
    capture.prompt = Object.keys(data).length ? '\n\n' + prompt('system/window-text', 'en', { data:JSON.stringify(data) }) : '';
    return capture;
  }

  return { readWindow, windowCurrent, actions: { 'window-text':configure } };
}

module.exports = { createWindowContext };
