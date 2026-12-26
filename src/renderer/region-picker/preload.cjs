const { ipcRenderer } = require('electron');
const { document, window } = globalThis;

window.addEventListener('DOMContentLoaded', () => {
  const selection = document.getElementById('selection');
  const label = document.querySelector('output');
  const hint = new URLSearchParams(window.location.search).get('hint');
  label.textContent = hint;
  let start, region;

  function point(event) {
    return {
      x: Math.max(0, Math.min(window.innerWidth, Math.round(event.clientX))),
      y: Math.max(0, Math.min(window.innerHeight, Math.round(event.clientY))),
    };
  }

  function rectangle(event) {
    const end = point(event);
    return {
      x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y),
    };
  }

  function draw({ x, y, width, height }) {
    selection.hidden = false;
    Object.assign(selection.style, {
      left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px',
    });
  }

  function reset() {
    selection.hidden = true;
    label.textContent = hint;
    label.style.left = label.style.top = label.style.bottom = '';
  }

  // Only the focused monitor previews a keyboard selection. Each keeps its own draft.
  function preview() {
    if (start) return;
    const { innerWidth, innerHeight } = window;
    region ??= {
      x: Math.floor(innerWidth / 4), y: Math.floor(innerHeight / 4),
      width: Math.max(1, Math.floor(innerWidth / 2)), height: Math.max(1, Math.floor(innerHeight / 2)),
    };
    draw(region);
  }
  window.addEventListener('focus', preview);
  window.addEventListener('blur', () => { if (!start) reset(); });
  if (document.hasFocus?.()) preview();

  function cancel() { ipcRenderer.send('region-selected', null); }
  window.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === 'Escape') return cancel();
    if (start || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Tab' && !event.altKey) {
      event.preventDefault();
      if (!event.repeat) ipcRenderer.send('region-switch-display', event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === 'Enter' && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (selection.hidden) return preview();
      return ipcRenderer.send('region-selected', region);
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    if (!region) preview();
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    const position = horizontal ? 'x' : 'y';
    const size = horizontal ? 'width' : 'height';
    const limit = horizontal ? window.innerWidth : window.innerHeight;
    const step = event.altKey ? 1 : 10;
    const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -step : step;
    if (event.shiftKey) region[size] = Math.max(1, Math.min(limit - region[position], region[size] + delta));
    else region[position] = Math.max(0, Math.min(limit - region[size], region[position] + delta));
    draw(region);
    label.textContent = `${region.x}, ${region.y} · ${region.width} × ${region.height}`;
    label.style.top = region.y >= 54 ? '8px' : 'auto';
    label.style.bottom = region.y >= 54 ? 'auto' : '8px';
  });
  window.addEventListener('contextmenu', event => { event.preventDefault(); cancel(); });
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('pointerdown', event => {
    if (event.button !== 0 || start) return;
    document.body.setPointerCapture(event.pointerId);
    region = undefined;
    reset();
    start = { ...point(event), id: event.pointerId };
  });
  window.addEventListener('pointermove', event => {
    if (event.pointerId !== start?.id) return;
    const rect = rectangle(event);
    draw(rect);
    const { x, y, width, height } = rect;
    label.textContent = width + ' × ' + height;
    label.style.left = Math.max(72, Math.min(window.innerWidth - 72, x + width / 2)) + 'px';
    label.style.top = (y >= 54 ? y - 50 : Math.min(window.innerHeight - 46, y + height + 12)) + 'px';
  });
  window.addEventListener('pointerup', event => {
    if (event.pointerId !== start?.id) return;
    const rect = rectangle(event);
    if (rect.width && rect.height) return ipcRenderer.send('region-selected', rect);
    start = undefined;
    reset();
  });
});
