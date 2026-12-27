const { contextBridge, ipcRenderer } = require('electron');

let colors = [];
ipcRenderer.on('appearance', (_, variables, windows) => {
  globalThis.document.documentElement.toggleAttribute('data-fluent', !!windows);
  const { style } = globalThis.document.documentElement;
  for (const key of colors) style.removeProperty(key);
  for (const [key, value] of Object.entries(variables)) style.setProperty(key, value);
  colors = Object.keys(variables);
});

contextBridge.exposeInMainWorld('aboutResource', action => ipcRenderer.invoke('about-resource', action));
