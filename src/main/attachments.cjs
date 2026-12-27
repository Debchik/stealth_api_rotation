const electron = require('electron');
const { desktopCapturer, screen, dialog, nativeImage } = electron;
const { createCapturePicker } = require('./capture-picker.cjs');
const { openNoteImages } = require('./note-images.cjs');
const { canvasImageIds } = require('../conversation/note-files.cjs');
const { createScreenReader } = require('./screen-reader.cjs');
const { readWindowText } = require('./window-reader.cjs');
const { documentBytes, documentStatus, sameVersion } = require('./local-document.cjs');
const { imageBuffer } = require('../providers/image-attachment.cjs');
const { cropRegion, regionDisplay, findWindow } = require('./capture-target.cjs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { searchFiles } = require('./file-search.cjs');
const { MAX_FILE_BYTES, IMAGE_EXTENSIONS, DOCUMENT_EXTENSIONS, extensionOf, ocrImage, decodePlainText } = require('../knowledge/file-formats.cjs');
const { textMessage } = require('../shared/i18n.js');
const { UiError, withNotice, errorNotice, audioErrorNotice } = require('../shared/errors.cjs');
const { QUICK_REPLY_PROMPTS } = require('../conversation/answer-actions.cjs');
const { ATTACHED_TEXT_LIMIT, sessionFiles } = require('../conversation/session-request.cjs');

function createAttachments(environment, parts) {
  const { captureBinary, dataDir, launchFolder, linux, macOS, python, root, runFile, wayland, windows } = environment;
  const answersState = parts.answers.state;
  const attachmentsState = parts.attachments.state;
  const lifecycleState = parts.lifecycle.state;
  const sessionsState = parts.sessions.state;
  const settingsState = parts.settings.state;
  const windowsState = parts.windows.state;

  Object.assign(attachmentsState, {
    capturing: false,
    readingAttachments: false,
    restorePanelAfterCapture: false,
    fileMentionSearch: undefined,
    quickReplyAttachments: QUICK_REPLY_PROMPTS.map(()=>[]),
    editingQuickReplyAttachments: false,
  });

  const MAX_IMAGE_SIZE = 1920;
  const capturePicker = createCapturePicker(environment, parts, electron);
  // Only a live attachment in this chat is linked to a local document. Neither
  // an exported chat, a retry nor a restored draft can regain file access.
  const documentSources = new WeakMap();

  // Live reserves the answer slot for the entire call. Its draft is editable
  // once connected, except while a capture, import or upload owns the queue.
  function attachmentLocked() {
    return attachmentsState.capturing || (answersState.requesting && parts.live.liveStatus()?.phase !== 'connected');
  }

  // CoreGraphics can assign different numeric IDs after reconnecting a USB
  // display. Keep the UUID for selection and use the live ID for desktopCapturer.
  let displayIds = new Map();
  function displayKey(display) {
    return displayIds.get(String(display.id)) || String(display.id);
  }

  async function refreshDisplayIds() {
    if (!macOS) return;
    const pending = displayIds = new Map();
    try {
      const { stdout } = await runFile(captureBinary, ['--displays'], { timeout: 2000 });
      if (displayIds !== pending) return;
      const { displays } = JSON.parse(stdout);
      for (const [id, uuid] of Object.entries(displays)) {
        if (typeof uuid === 'string' && uuid) pending.set(id, 'mac:' + uuid);
      }
      const preferences = settingsState.preferences;
      preferences.contextDisplays = preferences.contextDisplays.map(id => pending.get(id) || id);
      const upgraded = pending.get(preferences.displayId);
      if (upgraded) preferences.displayId = upgraded;
      for (const target of [preferences.screenshotTarget, preferences.contextTarget, ...preferences.savedRegions]) {
        if (target?.kind === 'region' && pending.has(target.displayId)) target.displayId = pending.get(target.displayId);
      }
    } catch {
      // Older helpers only support numeric IDs. Never guess a missing UUID by label.
    }
  }

  function screenshotDisplay(displayId) {
    return displayId ? screen.getAllDisplays().find(display => displayKey(display) === displayId)
      : screen.getDisplayMatching(windowsState.win.getBounds());
  }

  function thumbnailSize({ width, height }) {
    const longest = Math.max(width, height);
    const scale = longest > MAX_IMAGE_SIZE ? MAX_IMAGE_SIZE / longest : 1;
    return { width: Math.round(width * scale), height: Math.round(height * scale) };
  }

  async function displaySource(display, explicit, region) {
    // Keep detail in small regions of a large display. Apply the size limit
    // to the crop, not to the entire desktop.
    const options = { types: ['screen'], thumbnailSize: region ? display.size : thumbnailSize(display.size) };
    const available = await desktopCapturer.getSources(options);
    const target = String(display.id);
    const match = available.find(item => item.display_id === target);
    if (match) return match;
    // A portal may supply only its own selection. On macOS a different
    // display is never a substitute, even when following the panel.
    if (macOS && available.some(item => item.display_id)) {
      throw new Error('The selected monitor is disconnected. Choose another monitor.');
    }
    if (!macOS && !explicit) return available[0];
  }

  async function captureWindow(target) {
    if (target.id) {
      const sources = await desktopCapturer.getSources({
        types: ['window'], thumbnailSize: { width: MAX_IMAGE_SIZE, height: MAX_IMAGE_SIZE },
      });
      const source = findWindow(sources, target);
      if (source && !source.thumbnail.isEmpty()) {
        target.name = source.name;
        return scaleAttachment(source.thumbnail, MAX_IMAGE_SIZE);
      }
      if (!source) target.id = '';
    }
    throw new UiError('The selected window is unavailable. Choose a window again.');
  }

  async function captureScreen(forRequest = false) {
    if (parts.recording.capturePermissions.isChecking('screen')) throw new Error('Wait for the screen access check to finish.');
    if (forRequest ? attachmentsState.capturing : attachmentLocked()) throw new Error('Wait until screen capture or sending finishes.');
    const session = parts.sessions.active();
    attachmentsState.capturing=true;parts.presentation.update();
    const liveCapture = parts.live.liveStatus()?.phase === 'connected';
    let transparentStyle, restoreDashboard, restoreTabs;
    let focused=false;
    try {
      focused=windowsState.win.isFocused();
      // On Wayland the portal asks for a source for each capture. Leave any
      // saved X11 window or region untouched for the next X11 session.
      const { screenshotTarget: target, displayId } = wayland ? {} : settingsState.preferences;
      parts.windows.displayHighlight.hide();
      if (target?.kind === 'window') {
        const image = await captureWindow(target);
        await setScreenshot(session, image.toPNG());
        return;
      }
      const currentIds = displayIds;
      const display = target ? regionDisplay(target, screen.getAllDisplays(), displayKey) : screenshotDisplay(displayId);
      if (target && !display) throw new UiError('The selected region is unavailable. Select a region again.');
      if (!display) throw new Error('The selected monitor is disconnected. Choose another monitor.');
      restoreDashboard = parts.windows.hideDashboardForCapture();
      restoreTabs = parts.windows.detached?.hideForCapture();
      // Hiding the panel ends the microphone session. Make it transparent
      // during this capture while preserving real hide/minimize events.
      if (liveCapture) {
        if (linux) transparentStyle = await windowsState.win.webContents.insertCSS('html { opacity: 0 !important }');
        else windowsState.win.setOpacity(0);
      } else {
        attachmentsState.restorePanelAfterCapture = windowsState.win.isVisible();
        windowsState.win.hide();
      }
      await new Promise(r => setTimeout(r, 180));
      const source = await displaySource(display, !!target || !!displayId, target);
      if (target && regionDisplay(target, screen.getAllDisplays(), displayKey)?.id !== display.id) {
        throw new UiError('The selected region is unavailable. Select a region again.');
      }
      if (currentIds !== displayIds) throw new Error('The selected monitor is disconnected. Choose another monitor.');
      if (!source || source.thumbnail.isEmpty()) throw new Error(macOS
        ? 'Enable Artёmio under System Settings → Privacy & Security → Screen & System Audio Recording, then reopen the app.'
        : linux ? 'Could not capture this display. Check your Linux screen-sharing settings or select another display.'
          : 'Could not capture this display. Unlock your Windows session or select another monitor.');
      const image = target ? scaleAttachment(cropRegion(source.thumbnail, target), MAX_IMAGE_SIZE) : source.thumbnail;
      await setScreenshot(session, image.toPNG());
    } catch (error) {
      const notice = audioErrorNotice(error, macOS, 'Could not capture the screen. Check screen access and try again.');
      throw withNotice(error, notice);
    } finally {
      attachmentsState.capturing=false;
      if (transparentStyle && !windowsState.win.isDestroyed()) await windowsState.win.webContents.removeInsertedCSS(transparentStyle);
      if (liveCapture && !linux) parts.windows.applyAppearance();
      const showPanel = attachmentsState.restorePanelAfterCapture;
      attachmentsState.restorePanelAfterCapture = false;
      parts.presentation.update();
      if (showPanel) parts.windows.showWindow({focus:focused});
      restoreDashboard?.();
      restoreTabs?.();
    }
  }

  function scaleAttachment(image, limit) {
    if (image.isEmpty()) throw new Error('Select an image in PNG or JPEG format.');
    if (!limit) return image;
    const { width, height } = image.getSize();
    const axis = width >= height ? 'width' : 'height';
    return Math.max(width, height) > limit ? image.resize({ [axis]: limit }) : image;
  }

  const imageDirectory = path.join(dataDir, 'images');

  function slideImage(bytes, number, standalone) {
    const image = scaleAttachment(nativeImage.createFromBuffer(bytes), 1440);
    // The local page renderer already produces a scaled JPEG. Re-encode user
    // images to strip metadata and preserve transparency in PNG diagrams.
    const data = standalone ? (bytes[0] === 0x89 ? image.toPNG() : image.toJPEG(88)) : bytes;
    return {
      name: parts.presentation.ui('Slide {number}', { number }),
      preview: scaleAttachment(image, 480).toDataURL(),
      [imageBuffer]: data,
    };
  }

  async function storeImage(image, session) {
    // The preview stays in the chat. The full PNG is only read on request.
    const thumbnail = scaleAttachment(image, 320);
    const preview = thumbnail.toDataURL();
    const png = image.toPNG();
    if (session?.incognito) return { [imageBuffer]: png, preview };
    const file = path.join(imageDirectory, randomUUID() + '.png');
    await fs.writeFile(file, png, { mode: 0o600 });
    return { path: file, preview };
  }

  async function createImageAttachment(session, bytes, name, source, maxSize) {
    const decoded = nativeImage.createFromBuffer(bytes);
    const stored = await storeImage(scaleAttachment(decoded, maxSize), session);
    return { id: randomUUID(), ...stored, name, source };
  }

  function restoreMessageImage(preview, session) {
    const data = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)$/i.exec(preview);
    if (!data) throw new UiError('Could not open the saved screenshot.');
    return createImageAttachment(session, Buffer.from(data[1], 'base64'), 'Screen', 'screen', MAX_IMAGE_SIZE);
  }

  async function setScreenshot(session, bytes) {
    if (lifecycleState.quitting || session !== parts.sessions.active()) return;
    const image = await createImageAttachment(session, bytes, 'Screen', 'screen');
    if (lifecycleState.quitting || session !== parts.sessions.active()) return deleteUnusedImage(image);
    const replaceScreens = !settingsState.preferences.multiScreenshot;
    const kept = [];
    const discarded = [];
    for (const queued of session.attachments || []) {
      if (replaceScreens && queued.source === 'screen') discarded.push(queued);
      else kept.push(queued);
    }
    kept.push(image);
    session.attachments = kept;
    for (const old of discarded) await deleteUnusedImage(old);
    parts.persistence.save();
    parts.presentation.update();
  }

  function isReferenced(file) {
    const contains = files => files?.some(item => item.path === file);
    if (attachmentsState.quickReplyAttachments.some(contains)) return true;
    return sessionsState.sessions.some(session =>
      session.messages.some(message => contains(message.images)) ||
      canvasImageIds(session.noteFiles).includes(path.basename(file, '.png')) ||
      contains(session.attachments) || contains(session.lastPreparedRequest?.images));
  }

  async function deleteUnusedImage({ path: file }) {
    if (!file || path.dirname(file) !== imageDirectory || isReferenced(file)) return;
    try {
      await fs.rm(file, { force: true });
    } catch (error) {
      parts.presentation.report(error, 'Could not delete the attachment.');
    }
  }

  function imagesForRequest(request, session) {
    return sessionFiles(session, request, attachmentsState.quickReplyAttachments).filter(item => item.kind !== 'document');
  }

  async function checkImportFile(file) {
    const info = await fs.stat(file);
    if (!info.isFile()) throw new Error('Choose a file instead of a folder.');
    if (info.size > MAX_FILE_BYTES) throw new Error('Select a file under 20 MB.');
    return info;
  }

  async function extractDocument(file, { forKnowledgeBase = false, slides = false } = {}) {
    const info = await checkImportFile(file);
    const name = path.basename(file);
    const extension = extensionOf(file);
    const takesOcr = extension === 'pdf' || ocrImage(extension, macOS);
    if (!takesOcr && !DOCUMENT_EXTENSIONS.includes(extension)) {
      const bytes = await fs.readFile(file);
      if (bytes.length > MAX_FILE_BYTES) throw new Error('Select a file under 20 MB.');
      return { name, text: decodePlainText(bytes, forKnowledgeBase), mtimeMs: info.mtimeMs };
    }
    const native = macOS && takesOcr;
    const command = native ? captureBinary : windows ? 'py.exe' : linux ? 'python3' : python;
    const args = native ? ['--read-document', file] : [
      ...(windows ? ['-3'] : []), macOS ? '-EsB' : '-B', path.join(root, 'src', 'knowledge', 'extract_document.py'), file,
    ];
    if (forKnowledgeBase) args.push('--knowledge');
    if (slides) args.push('--slides');
    try {
      const output = await runFile(command, args, {
        timeout: takesOcr ? 180000 : 30000, maxBuffer: forKnowledgeBase ? 8000000 : 2000000, windowsHide: true,
      });
      const { text, slides: pages } = JSON.parse(output.stdout);
      if (slides && Array.isArray(pages)) {
        if (!pages.length || !pages.every(page => typeof page === 'string')) throw new Error('No readable text found.');
        return { slides: pages };
      }
      if (!text?.trim()) throw new Error('No readable text found.');
      return { name, text: text.trim(), mtimeMs: info.mtimeMs };
    } catch (error) {
      if (takesOcr && error.killed) throw new Error('Document OCR timed out. Split the document and try again.');
      if (native && error.stdout) {
        let output;
        try { output = JSON.parse(error.stdout); } catch { /* The helper can terminate without structured output. */ }
        if (output?.message) throw new Error(output.message);
      }
      const detail = error.stderr?.match(/^ValueError: (.+)$/m)?.[1];
      if (detail) throw new Error(detail);
      if (native && error.code === 'ENOENT' && error.path === command) throw new Error('The local OCR helper is missing. Rebuild Artёmio.');
      if (windows && error.code === 'ENOENT') throw new Error('Install Python 3 with the Windows Python launcher (py.exe) to import documents.');
      if (linux && error.code === 'ENOENT') throw new Error('Install Python 3 to import documents on Linux.');
      if (error.stderr) throw new Error('Check that the file contains readable text.');
      throw error;
    }
  }

  function checkDroppedFile({ size, bytes }) {
    if (size > MAX_FILE_BYTES || bytes?.byteLength > MAX_FILE_BYTES) throw new Error('Select a file under 20 MB.');
    if (!ArrayBuffer.isView(bytes)) throw new Error('Could not read the file. Check that it is readable and try again.');
  }

  async function readDocumentFile(file, read = extractDocument, session = parts.sessions.active()) {
    if (file.path) return read(file.path);
    checkDroppedFile(file);
    // Virtual files have no native path. Only keep a safe extension for the
    // local document reader, never a path supplied by the page.
    const extension = extensionOf(file.name);
    if (session?.incognito && extension !== 'pdf' && !ocrImage(extension, macOS) && !DOCUMENT_EXTENSIONS.includes(extension)) {
      return { text: decodePlainText(file.bytes) };
    }
    const suffix = /^[a-z0-9]{1,12}$/.test(extension) ? '.' + extension : '';
    const temp = path.join(session?.incognito ? tmpdir() : dataDir, randomUUID() + suffix);
    await fs.writeFile(temp, file.bytes, { flag: 'wx', mode: 0o600 });
    try { return await read(temp); }
    finally { await fs.rm(temp, { force: true }); }
  }

  async function readImageText(image, file) {
    if (file) return (await extractDocument(file)).text;
    // Pasted images in private chats have no path. Feed OCR through stdin.
    const reader = createScreenReader(environment);
    try { return (await reader.read(image[imageBuffer]))?.trim(); }
    finally { reader.close(); }
  }

  async function readAttachment(file, source, session, dropped) {
    const name = path.basename(file);
    const extension = extensionOf(file);
    try {
      if (IMAGE_EXTENSIONS.includes(extension)) {
        if (dropped) checkDroppedFile(dropped);
        else await checkImportFile(file);
        const bytes = dropped ? Buffer.from(dropped.bytes) : await fs.readFile(file);
        const image = await createImageAttachment(session, bytes, name, source, source === 'quick-reply' ? MAX_IMAGE_SIZE : undefined);
        // Photos without readable text still work as image attachments.
        const text = await readImageText(image, dropped ? image.path : file).catch(() => undefined);
        return {...image, kind:'image', ...(text && {text})};
      }
      const local = session && !dropped && source !== 'quick-reply'
        ? await documentStatus(file).catch(() => undefined) : undefined;
      const { text } = await readDocumentFile(dropped || { path: file }, extractDocument, session);
      const item = {id:randomUUID(), kind:'document', name, text};
      if (local) documentSources.set(item, { session, ...local });
      return item;
    } catch (error) {
      throw new UiError('Could not attach “{name}”. {detail}', {
        name, detail: errorNotice(error, 'Could not read the file. Check that it is readable and try again.'),
      }, { cause: error });
    }
  }

  async function reviewDocuments(session) {
    const original = session.attachments?.slice() || [];
    const current = () => !lifecycleState.quitting && session === parts.sessions.active() &&
      original.length === (session.attachments?.length || 0) && original.every((item, i) => session.attachments[i] === item);
    if (!current()) return false;
    const { ui } = parts.presentation;
    let updated;
    for (const [index, item] of original.entries()) {
      const source = documentSources.get(item);
      if (source?.session !== session) continue;
      const status = await documentStatus(source.file).catch(() => undefined);
      if (!current()) return false;
      const available = status?.file === source.file;
      if (available && sameVersion(source.info, status.info)) continue;
      const buttons = [ui('Go back'), ui('Send attached copy')];
      if (available) buttons.push(ui('Load new version'));
      const { response } = await dialog.showMessageBox(parts.windows.dialogParent(), {
        type:'question', buttons, defaultId:0, cancelId:0,
        message:ui(available ? '“{name}” has changed since you attached it.' : 'The original file for “{name}” is unavailable.', {name:item.name}),
      });
      if (!current()) return false;
      if (response === 1) continue;
      if (response !== 2 || !available) return false;
      try {
        const bytes = await documentBytes(source.file, status.info);
        if (!current()) return false;
        if (!bytes) throw new Error('Could not read the file. Check that it is readable and try again.');
        const { text } = await readDocumentFile({ name:item.name, bytes }, undefined, { incognito:true });
        if (!current()) return false;
        // Keep the queued original until the reviewed request actually sends.
        updated ||= original.slice();
        updated[index] = { ...item, text };
      } catch (error) {
        throw new UiError('Could not attach “{name}”. {detail}', {
          name:item.name, detail:errorNotice(error, 'Could not read the file. Check that it is readable and try again.'),
        });
      }
    }
    if (updated) return { attachments:updated, updated:true };
  }

  async function attachFilesToChat(files) {
    if (attachmentLocked()) throw new Error('Wait until screen capture or sending finishes.');
    const session = parts.sessions.active();
    attachmentsState.capturing = true;
    parts.presentation.update();
    try {
      if (!files) {
        const result = await parts.windows.chooseFiles('Choose files to attach');
        if (result.canceled || lifecycleState.quitting) return false;
        files = result.filePaths.map(path => ({ path }));
      }
      attachmentsState.readingAttachments = true;
      parts.presentation.update();
      const failures = [];
      for (const file of files) {
        if (lifecycleState.quitting || session !== parts.sessions.active()) return false;
        try {
          const attachment = await readAttachment(file.path || file.name, 'file', session, file.path ? undefined : file);
          if (lifecycleState.quitting || session !== parts.sessions.active()) {
            if (attachment.path) await deleteUnusedImage(attachment);
            return false;
          }
          session.attachments.push(attachment);
          if (file.path) session.lastAttachmentDirectory = path.dirname(file.path);
          parts.persistence.save();
          parts.presentation.update();
        } catch (error) {
          failures.push(errorNotice(error));
        }
      }
      if (failures.length) parts.presentation.report(failures);
      return true;
    } finally {
      attachmentsState.readingAttachments = attachmentsState.capturing = false;
      parts.presentation.update();
    }
  }

  function defaultFileSearchDirectory(session) {
    const directory = [session.codexTarget?.cwd, session.claudeTarget?.cwd, session.antigravityTarget?.cwd, session.lastAttachmentDirectory, launchFolder]
      .find(folder => typeof folder === 'string' && path.isAbsolute(folder) && folder !== path.parse(folder).root);
    return directory || path.join(dataDir, 'workspace');
  }

  async function fileSearchDirectory(session) {
    const folder = session.fileSearchDirectory || defaultFileSearchDirectory(session);
    return await fs.realpath(folder).catch(() => folder);
  }

  function clearFileMentionSearch() {
    if (!attachmentsState.fileMentionSearch) return;
    attachmentsState.fileMentionSearch.controller.abort();
    attachmentsState.fileMentionSearch = undefined;
    parts.presentation.update();
  }

  async function startFileMentionSearch(sender, { requestId, sessionId, query }) {
    const session = parts.sessions.active();
    if (lifecycleState.quitting || session?.id !== sessionId || !Number.isSafeInteger(requestId) ||
        typeof query !== 'string' || query.length > 240 || /\p{Cc}/u.test(query)) return;
    attachmentsState.fileMentionSearch?.controller.abort();
    const controller = new AbortController();
    const search = attachmentsState.fileMentionSearch = { requestId, sessionId, controller, files: new Map() };
    parts.panelLayout.fitPanelControls();
    parts.presentation.update();
    const directory = await fileSearchDirectory(session);
    const excluded = await fs.realpath(dataDir).catch(() => dataDir);
    const ids = new Map();
    function publish({ nearby, elsewhere, searching }) {
      if (controller.signal.aborted || sessionId !== sessionsState.activeId || windowsState.win.isDestroyed()) return;
      const project = files => files.map(({file, name}) => {
        let id = ids.get(file);
        if (!id) { id = randomUUID(); ids.set(file, id); }
        search.files.set(id, file);
        return { id, name, directory: path.dirname(file) };
      });
      sender.send('file-mention-results', {
        requestId, sessionId, directory, nearby: project(nearby), elsewhere: project(elsewhere), searching,
      });
    }
    try {
      await searchFiles({ directory, query, excluded, signal: controller.signal, publish });
    } catch {
      publish({ nearby: [], elsewhere: [], searching: false });
    }
  }

  async function chooseFileSearchDirectory(sessionId) {
    const session = parts.sessions.active();
    if (session?.id !== sessionId || attachmentLocked() || lifecycleState.quitting) return false;
    attachmentsState.capturing = true;
    parts.presentation.update();
    try {
      const result = await dialog.showOpenDialog(windowsState.win, {
        title: parts.presentation.ui('Choose a file search folder'), defaultPath: await fileSearchDirectory(session), properties: ['openDirectory'],
      });
      if (result.canceled || !result.filePaths[0] || sessionsState.activeId !== sessionId || lifecycleState.quitting) return false;
      session.fileSearchDirectory = result.filePaths[0];
      parts.persistence.save();
      return true;
    } finally { attachmentsState.capturing = false; parts.presentation.update(); }
  }

  async function attachFileMention({ requestId, sessionId, id } = {}) {
    const search = attachmentsState.fileMentionSearch;
    const session = parts.sessions.active();
    const file = search && search.requestId === requestId && search.sessionId === sessionId ? search.files.get(id) : undefined;
    if (!file || session?.id !== sessionId || lifecycleState.quitting) return false;
    if (attachmentLocked()) throw new Error('Wait until screen capture or sending finishes.');
    attachmentsState.capturing = attachmentsState.readingAttachments = true;
    parts.presentation.update();
    try {
      if (!(await fs.lstat(file).catch(() => null))?.isFile()) {
        throw new UiError('Could not attach “{name}”. {detail}', {
          name: path.basename(file), detail: textMessage('Could not read the file. Check that it is readable and try again.'),
        });
      }
      const attachment = await readAttachment(file, 'file-mention', session);
      if (lifecycleState.quitting || session.id !== sessionsState.activeId) {
        if (attachment.path) await deleteUnusedImage(attachment);
        return false;
      }
      session.attachments.push(attachment);
      parts.persistence.save();
      return true;
    } finally { attachmentsState.readingAttachments = attachmentsState.capturing = false; parts.presentation.update(); }
  }

  async function editQuickReplyFiles(index, removeId) {
    parts.answers.quickReplyPrompt(index);
    if (attachmentsState.editingQuickReplyAttachments || answersState.busy || answersState.requesting) throw new Error('Wait for the current attachment change or answer.');
    attachmentsState.editingQuickReplyAttachments = true;
    const previous = attachmentsState.quickReplyAttachments[index];
    const added = [];
    try {
      let removed;
      if (removeId === undefined) {
        const result = await parts.windows.chooseFiles('Choose files to attach');
        if (result.canceled || !result.filePaths.length || lifecycleState.quitting) return;
        let documentChars = previous.reduce((total, item) => total + (item.text?.length || 0), 0);
        for (const file of result.filePaths) {
          const item = await readAttachment(file, 'quick-reply');
          added.push(item);
          documentChars += item.text?.length || 0;
          if (documentChars > ATTACHED_TEXT_LIMIT) throw new Error('Documents in one quick reply are limited to 200,000 characters.');
        }
      } else {
        removed = previous.find(item => item.id === removeId);
        if (!removed) return;
      }
      if (lifecycleState.quitting || answersState.busy || answersState.requesting) throw new Error('Wait for the current attachment change or answer.');
      attachmentsState.quickReplyAttachments[index] = [...previous.filter(item => item !== removed), ...added];
      if (!await parts.persistence.writeState()) {
        attachmentsState.quickReplyAttachments[index] = previous;
        parts.persistence.save();
        throw new Error('Could not save quick reply attachments.');
      }
      if (removed?.kind === 'image') await deleteUnusedImage(removed);
      parts.presentation.update();
    } catch (error) {
      for (const item of added) if (item.kind === 'image') await deleteUnusedImage(item);
      throw error;
    } finally {
      attachmentsState.editingQuickReplyAttachments = false;
    }
  }

  const actions = {
    ...capturePicker.actions,
    'add-quick-reply-files': async (payload) => { await editQuickReplyFiles(payload); return parts.presentation.snapshot(); },
    'remove-quick-reply-file': async (payload) => { await editQuickReplyFiles(payload?.index, payload?.id ?? null); return parts.presentation.snapshot(); },
    'screen': async () => { await captureScreen(); return parts.presentation.snapshot(); },
    'image-preview': async (payload) => {
      if(typeof payload!=='string' || !payload) return null;
      const moment = parts.screenContext.preview(payload);
      if (moment) return moment;
      const image=parts.sessions.sessionImages(parts.sessions.active()).find(item=>item.id===payload);
      if (image?.[imageBuffer]) return `data:image/png;base64,${image[imageBuffer].toString('base64')}`;
      if(!image?.path || path.dirname(image.path) !== imageDirectory) return null;
      const bytes=await fs.readFile(image.path).catch(()=>null);
      return bytes ? `data:image/png;base64,${bytes.toString('base64')}` : null;
    },
    'remove-image': async (payload) => {
      if(attachmentLocked()) throw new Error('Wait until screen capture or sending finishes.');
      const queue=parts.sessions.active().attachments || [];const image=queue.find(i=>i.id===payload);
      parts.sessions.active().attachments=queue.filter(i=>i!==image);
      if(image) await deleteUnusedImage(image);
      parts.persistence.save();parts.presentation.update();return parts.presentation.snapshot();
    },
    'image': async () => { await attachFilesToChat(); return parts.presentation.snapshot(); },
    'attach-file-mention': async (payload) => { return attachFileMention(payload); },
    'choose-file-search-directory': async (payload) => { return chooseFileSearchDirectory(payload); },
  };

  return {
    cancelCapturePicker: capturePicker.cancel,
    openNoteImages: session => openNoteImages(imageDirectory, session, parts),
    readWindowText: (target, options) => readWindowText(environment, target, options),
    captureScreen, fileSearchDirectory, checkImportFile, extractDocument, readDocumentFile, reviewDocuments, deleteUnusedImage, imagesForRequest, restoreMessageImage, slideImage,
    screenshotDisplay, displayKey, refreshDisplayIds, clearFileMentionSearch, startFileMentionSearch, attachFilesToChat, actions,
  };
}

module.exports = { createAttachments };
