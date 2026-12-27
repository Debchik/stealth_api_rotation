const { ipcRenderer } = require('electron');
const { document, window } = globalThis;

window.addEventListener('DOMContentLoaded', () => {
  const selection = document.getElementById('selection');
  const label = document.querySelector('output');
  const params = new URLSearchParams(window.location.search);
  const hint = params.get('hint');
  const edit = JSON.parse(params.get('edit'));
  const editor = document.getElementById('editor');
  const limits = edit?.limits ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  label.textContent = hint;
  let start, region = edit?.rect;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function point(event) {
    const x = Math.round(event.clientX), y = Math.round(event.clientY);
    // In edit mode clamp the result, not the mouse, since the handles extend past the edges.
    return edit ? { x, y } : { x: clamp(x, 0, limits.right), y: clamp(y, 0, limits.bottom) };
  }

  function rectangle(event) {
    const end = point(event);
    if (edit) {
      const { x, y, width, height } = start.original;
      const dx = end.x - start.x, dy = end.y - start.y;
      const edge = start.edge;
      if (!edge) return {
        x: clamp(x + dx, limits.left, limits.right - width),
        y: clamp(y + dy, limits.top, limits.bottom - height), width, height,
      };
      // Anchor the opposite side and keep even a one-point selection valid.
      const left = edge.includes('w') ? clamp(x + dx, limits.left, x + width - 1) : x;
      const top = edge.includes('n') ? clamp(y + dy, limits.top, y + height - 1) : y;
      const right = edge.includes('e') ? clamp(x + width + dx, x + 1, limits.right) : x + width;
      const bottom = edge.includes('s') ? clamp(y + height + dy, y + 1, limits.bottom) : y + height;
      return { x: left, y: top, width: right - left, height: bottom - top };
    }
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
    if (edit) {
      selection.classList.toggle('narrow', width < 24);
      selection.classList.toggle('short', height < 24);
      document.getElementById('dimensions').textContent = `${width} × ${height} · ${x - edit.offset.x}, ${y - edit.offset.y}`;
      // If the crop fills the monitor, place the controls inside it clear of the handles.
      if (!start) {
        const above = y - limits.top, below = limits.bottom - y - height;
        const room = Math.max(above, below);
        const inset = room < editor.offsetHeight + 40 ? room + 20 : 20;
        editor.style.top = above > below ? limits.top + inset + 'px' : 'auto';
        editor.style.bottom = above > below ? 'auto' : window.innerHeight - limits.bottom + inset + 'px';
      }
    }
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
  window.addEventListener('blur', () => { if (!edit && !start) reset(); });
  if (edit) {
    document.body.classList.add('editing');
    label.hidden = true;
    for (const edge of ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw']) {
      const handle = document.createElement('span');
      handle.dataset.edge = edge;
      selection.append(handle);
    }
    const save = document.getElementById('save');
    const dismiss = document.getElementById('cancel');
    document.getElementById('hint').textContent = hint;
    save.textContent = edit.save;
    dismiss.textContent = edit.cancel;
    save.onclick = confirmSelection;
    dismiss.onclick = cancel;
    editor.hidden = false;
    draw(region);
  } else if (document.hasFocus?.()) preview();

  function confirmSelection() { ipcRenderer.send('region-selected', region); }
  function cancel() { ipcRenderer.send('region-selected', null); }
  window.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === 'Escape') return cancel();
    if (start || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Tab' && !event.altKey) {
      if (edit) return;
      event.preventDefault();
      if (!event.repeat) ipcRenderer.send('region-switch-display', event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === 'Enter' && !event.altKey && !event.shiftKey) {
      if (edit && event.target?.localName === 'button') return;
      event.preventDefault();
      if (event.repeat) return;
      if (selection.hidden) return preview();
      return confirmSelection();
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    if (!region) preview();
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    const position = horizontal ? 'x' : 'y';
    const size = horizontal ? 'width' : 'height';
    const min = horizontal ? limits.left : limits.top;
    const limit = horizontal ? limits.right : limits.bottom;
    const step = event.altKey ? 1 : 10;
    const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -step : step;
    if (event.shiftKey) region[size] = clamp(region[size] + delta, 1, limit - region[position]);
    else region[position] = clamp(region[position] + delta, min, limit - region[size]);
    draw(region);
    if (edit) return;
    label.textContent = `${region.x}, ${region.y} · ${region.width} × ${region.height}`;
    label.style.top = region.y >= 54 ? '8px' : 'auto';
    label.style.bottom = region.y >= 54 ? 'auto' : '8px';
  });
  window.addEventListener('contextmenu', event => { event.preventDefault(); cancel(); });
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('pointerdown', event => {
    if (event.button !== 0 || start) return;
    if (edit && !selection.contains(event.target) && !event.target.closest('#position')) return;
    document.body.setPointerCapture(event.pointerId);
    start = { ...point(event), id: event.pointerId };
    if (edit) {
      start.original = region;
      start.edge = event.target.dataset.edge;
      document.body.style.cursor = start.edge ? start.edge + '-resize' : 'move';
      return;
    }
    region = undefined;
    reset();
  });
  window.addEventListener('pointermove', event => {
    if (event.pointerId !== start?.id) return;
    const rect = rectangle(event);
    draw(rect);
    if (edit) return;
    const { x, y, width, height } = rect;
    label.textContent = width + ' × ' + height;
    label.style.left = Math.max(72, Math.min(window.innerWidth - 72, x + width / 2)) + 'px';
    label.style.top = (y >= 54 ? y - 50 : Math.min(window.innerHeight - 46, y + height + 12)) + 'px';
  });
  window.addEventListener('pointerup', event => {
    if (event.pointerId !== start?.id) return;
    const rect = rectangle(event);
    if (edit) {
      start = undefined;
      document.body.style.cursor = '';
      region = rect;
      return draw(region);
    }
    if (rect.width && rect.height) return ipcRenderer.send('region-selected', rect);
    start = undefined;
    reset();
  });
});
