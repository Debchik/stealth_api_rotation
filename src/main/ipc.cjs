const { ipcMain } = require('electron');
const { errorNotice } = require('../shared/errors.cjs');

function createIpc(parts) {
  const lifecycleState = parts.lifecycle.state;
  const windowsState = parts.windows.state;

  // Ask the two editors to finish queued changes before any services they
  // depend on shut down. A hung window must not prevent quitting indefinitely.
  let sequence = 0;
  const waiting = new Map();
  async function flushEdits() {
    const windows = [windowsState.dashboard, windowsState.win].filter(win => win && !win.isDestroyed());
    const results = await Promise.all(windows.map(async win => {
      const sender = win.webContents;
      const request = ++sequence;
      const { promise, resolve } = Promise.withResolvers();
      waiting.set(request, { sender, resolve });
      const timeout = setTimeout(() => resolve(false), 5000);
      try {
        sender.send('flush-edits', request);
        return await promise;
      } catch {
        return false;
      } finally {
        clearTimeout(timeout);
        waiting.delete(request);
      }
    }));
    return results.every(Boolean);
  }

  function registerHandlers() {
    ipcMain.handle('edits-flushed', (event, request, ok) => {
      const editor = waiting.get(request);
      if (editor && editor.sender === event.sender) editor.resolve(ok === true);
    });
    ipcMain.handle('commit-edits', event => {
      if (!event.sender || (event.sender !== windowsState.dashboard?.webContents && event.sender !== windowsState.win?.webContents)) return false;
      return parts.persistence.commitEdits();
    });
    ipcMain.handle('snapshot', event => {
      if (event?.sender === windowsState.win?.webContents) parts.presentation.resetPanelTranscript();
      return parts.presentation.snapshot();
    });
    ipcMain.handle('save-workspace', (event, state) => {
      if (lifecycleState.quitting || !event.sender) return;
      if (event.sender === windowsState.win?.webContents) parts.windows.rememberWorkspace('panel', state);
      else if (event.sender === windowsState.dashboard?.webContents) parts.windows.rememberWorkspace('dashboard', state);
    });
    ipcMain.handle('record-shortcut', event => {
      if (!lifecycleState.quitting && event.sender === windowsState.dashboard?.webContents && windowsState.dashboard.isFocused()) return parts.shortcuts.startShortcutRecording();
      return null;
    });
    ipcMain.handle('cancel-shortcut-recording', event => {
      if (event.sender === windowsState.dashboard?.webContents) parts.shortcuts.finishShortcutRecording();
    });
    ipcMain.handle('save-draft', (_, draft) => {
      const current = parts.sessions.active();
      const text = typeof draft === 'string' ? draft : draft?.text;
      if (!current || typeof text !== 'string' || (typeof draft !== 'string' && draft.sessionId !== current.id)) return;
      current.draft = text;
      if (!current.incognito) return parts.persistence.checkpoint();
    });
    ipcMain.handle('file-mention-search', (event, request) => {
      if (event.sender !== windowsState.win?.webContents) return;
      if (request === null) parts.attachments.clearFileMentionSearch();
      else if (request && typeof request === 'object') return parts.attachments.startFileMentionSearch(event.sender, request);
    });
    ipcMain.handle('attach-files', async (event, sessionId, files) => {
      if (!windowsState.win || event.sender !== windowsState.win.webContents || lifecycleState.quitting ||
          !sessionId || parts.sessions.active()?.id !== sessionId || !Array.isArray(files) || !files.length) return false;
      try { return await parts.attachments.attachFilesToChat(files); }
      catch (error) { parts.presentation.report(error); return false; }
    });
    ipcMain.handle('read-teleprompter-file', async (event, sessionId, file) => {
      const current = () => windowsState.win && event.sender === windowsState.win.webContents &&
        !lifecycleState.quitting && sessionId && parts.sessions.active()?.id === sessionId;
      if (!current()) return null;
      try {
        const result = await parts.attachments.readDocumentFile(file, path =>
          parts.teleprompter.readDocument(path, sessionId, file.speechSource === true));
        return current() ? result : null;
      } catch (error) {
        return { notice: errorNotice(error, 'Could not read the file. Check that it is readable and try again.') };
      }
    });
    ipcMain.handle('action', async (event, name, payload) => {
      if (['mcp-settings', 'mcp-ask', 'mcp-describe', 'webhook-settings', 'share-answer', 'history-sync', 'background-task'].includes(name)) {
        const dashboard = ['mcp-settings', 'webhook-settings', 'history-sync'].includes(name) ||
          (name === 'background-task' && event.sender === windowsState.dashboard?.webContents);
        const owner = dashboard ? windowsState.dashboard : windowsState.win;
        if (!owner || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame || lifecycleState.quitting) {
          return { ok: false, error: parts.presentation.ui('Access was denied. Check your permissions and try again.') };
        }
      }
      if (['detach-view', 'dock-view'].includes(name) &&
          (!windowsState.win || event.sender !== windowsState.win.webContents)) {
        return { ok: false, error: parts.presentation.ui('Access was denied. Check your permissions and try again.') };
      }
      if (['capture-windows', 'select-capture-target', 'saved-region', 'preview-display', 'window-text', 'named-workspace'].includes(name) &&
          (!event.sender || (event.sender !== windowsState.win?.webContents && event.sender !== windowsState.dashboard?.webContents))) {
        return { ok: false, error: parts.presentation.ui('Access was denied. Check your permissions and try again.') };
      }
      if (['export-json', 'preview-import', 'import-json', 'cancel-import', 'preview-material', 'connect-obsidian', 'obsidian-meeting-vault',
        'obsidian-meeting-folder', 'obsidian-task-notes', 'export-themes', 'preview-theme-import', 'import-themes', 'cancel-theme-import'].includes(name) &&
          (!windowsState.dashboard || event.sender !== windowsState.dashboard.webContents)) {
        return { ok: false, error: parts.presentation.ui('Access was denied. Check your permissions and try again.') };
      }
      if (typeof name === 'string' && (name.startsWith('live-') || name.startsWith('teleprompter-')) &&
          (!windowsState.win || event.sender !== windowsState.win.webContents)) {
        return { ok: false, error: parts.presentation.ui('Access was denied. Check your permissions and try again.') };
      }
      if (['test-vocabulary', 'save-vocabulary', 'check-updates', 'install-update', 'open-releases', 'response-statistics', 'usage-statistics', 'search-history', 'configure-api', 'save-api-settings', 'setup-browser-microphone', 'export-browser-microphone'].includes(name) && event.sender !== windowsState.dashboard?.webContents) return { ok: false, error: parts.presentation.ui('Access was denied. Check your permissions and try again.') };
      if (['run-code', 'code-task', 'cancel-run-code', 'tracker-plan', 'tracker-mark', 'tracker-auto', 'tracker-check', 'pointer-region', 'lock-interaction', 'toggle-click-through', 'answer-painted', 'resolve-request-preview', 'quick-settings', 'resize-widget', 'preview-panel-opacity', 'attach-file-mention', 'choose-file-search-directory', 'save-teleprompter', 'focus-teleprompter', 'codex-project', 'check-audio', 'stop-audio-check'].includes(name) && event.sender !== windowsState.win?.webContents) return { ok: false, error: parts.presentation.ui('Access was denied. Check your permissions and try again.') };
      try { return { ok: true, value: await parts.actions.action(name, payload) }; }
      catch (error) {
        const notice = ['save-api-settings', 'save-vocabulary', 'teleprompter-generate', 'mcp-settings', 'webhook-settings', 'history-sync'].includes(name) ? errorNotice(error) : parts.presentation.report(error);
        return { ok: false, error: parts.presentation.showMessage(notice), notice };
      }
    });
  }

  return { registerHandlers, flushEdits };
}

module.exports = { createIpc };
