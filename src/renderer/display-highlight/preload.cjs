const { ipcRenderer } = require('electron');

ipcRenderer.on('highlight-region', (_, rect) => {
  const frame = globalThis.document.body;
  frame.classList.toggle('region', !!rect);
  frame.style.left = rect ? rect.x + 'px' : '';
  frame.style.top = rect ? rect.y + 'px' : '';
  frame.style.width = rect ? rect.width + 'px' : '';
  frame.style.height = rect ? rect.height + 'px' : '';
  frame.hidden = false;
});
