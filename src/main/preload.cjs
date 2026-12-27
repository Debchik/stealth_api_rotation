const { ipcRenderer: ipc, contextBridge: bridge, webUtils } = require('electron');

// Only fixed channels cross the bridge. Neither the IPC event nor extra arguments are forwarded.
function subscription(channel) {
  return callback => ipc.on(channel, (_, payload) => callback(payload));
}

// Only Chromium can supply the native path behind a dropped File. Keep it
// out of the main world and out of the generic action(name, payload) API.
async function droppedFile(file) {
  const path = webUtils.getPathForFile(file);
  // macOS may discard its floating screenshot as soon as the drop ends.
  // Start reading every such file now, before OCR of the first one runs.
  if (path && !path.includes('/TemporaryItems/')) return { path };
  const { name, size } = file;
  if (size > 20 * 1024 * 1024) return { name, size };
  const bytes = await file.arrayBuffer().then(buffer => new Uint8Array(buffer), () => null);
  if (!bytes && path) return { path };
  return { name, size, bytes };
}

const api = {
  snapshot: () => ipc.invoke('snapshot'),
  action: (name, value) => ipc.invoke('action', name, value),
  attachFiles: async (sessionId, files) => ipc.invoke('attach-files', sessionId, await Promise.all(Array.from(files, droppedFile))),
  readTeleprompterFile: async (sessionId, file, source = false) => {
    const dropped = await droppedFile(file);
    if (source === true) dropped.speechSource = true;
    return ipc.invoke('read-teleprompter-file', sessionId, dropped);
  },
  saveDraft: text => ipc.invoke('save-draft', text),
  commitEdits: () => ipc.invoke('commit-edits'),
  onFlushEdits(callback) {
    ipc.on('flush-edits', async (_, request) => {
      let saved = false;
      try { saved = await callback() === true; }
      finally { await ipc.invoke('edits-flushed', request, saved); }
    });
  },
  saveWorkspace: state => ipc.invoke('save-workspace', state),
  recordShortcut: () => ipc.invoke('record-shortcut'),
  cancelShortcutRecording: () => ipc.invoke('cancel-shortcut-recording'),
  searchFileMentions: query => ipc.invoke('file-mention-search', query),
  onState: subscription('state'),
  onAnswerStart: subscription('answer-start'),
  onAnswerDelta: subscription('answer-delta'),
  onAnswerComplete: subscription('answer-complete'),
  onCommand: subscription('command'),
  onNavigate: subscription('navigate'),
  onScroll: subscription('scroll'),
  onLevel: subscription('level'),
  onAudioCheck: subscription('audio-check'),
  onFileMentionResults: subscription('file-mention-results'),
  onShortcutModifiers: subscription('shortcut-modifiers'),
};

const counts = {};
function count(event, field) {
  counts[field] = 0;
  window.addEventListener(event, () => { counts[field] += 1; }, true);
}
count('keydown', 'keys');
count('pointerdown', 'clicks');
count('input', 'inputs');
count('error', 'errors');
count('unhandledrejection', 'rejections');

ipc.on('input-health-ping', (_, sequence) => {
  const focused = document.hasFocus();
  const visible = document.visibilityState === 'visible';
  ipc.send('input-health', { sequence, ...counts, focused, visible });
});
bridge.exposeInMainWorld('artemio', api);
