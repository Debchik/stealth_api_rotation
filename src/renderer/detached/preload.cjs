const { contextBridge, ipcRenderer } = require('electron');

let colors = [];
ipcRenderer.on('appearance', (_, variables, windows) => {
  const root = globalThis.document.documentElement;
  root.toggleAttribute('data-fluent', !!windows);
  for (const key of colors) root.style.removeProperty(key);
  for (const [key, value] of Object.entries(variables)) root.style.setProperty(key, value);
  colors = Object.keys(variables);
});

contextBridge.exposeInMainWorld('tab', {
  onContent: listener => ipcRenderer.on('tab-content', (_, content) => listener(content)),
  onAnswer: listener => ipcRenderer.on('tab-answer', (_, answer) => listener(answer)),
  command: (name, text) => ipcRenderer.invoke('tab-command', name, text),
  dock: () => ipcRenderer.send('dock-tab'),
  toolbar: name => ipcRenderer.send('toolbar-action', name),
  editNote: (index, file) => ipcRenderer.invoke('edit-note', index, file),
  putNoteImage: bytes => ipcRenderer.invoke('put-note-image', bytes),
  readNoteImage: id => ipcRenderer.invoke('read-note-image', id),
  readNoteRtf: bytes => ipcRenderer.invoke('read-note-rtf', bytes),
  selectNote: index => ipcRenderer.send('select-note', index),
  hideNotepad: () => ipcRenderer.send('hide-notepad'),
  exportNote: (index, png) => ipcRenderer.invoke('export-note', index, png),
});
