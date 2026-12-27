window.createNoteCanvas = ({ $, save, status, report }) => {
  const { drawing, bounds, path, palette, weights, fontSize, strokeWidth } = window.ArtemioCanvas;
  const board = $('board'), sheet = $('sheet'), input = $('canvas-label');
  const ctx = sheet.getContext('2d');
  const paths = new WeakMap();
  const pictures = new Map();
  const buttons = Array.from(document.querySelectorAll('[data-tool]'));
  const keys = { v: 'select', h: 'hand', p: 'pen', m: 'marker', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', t: 'text', e: 'eraser' };
  const dark = ['#e5e9f2', '#80a9ff', '#bf98ff', '#ff8594', '#ffc069', '#63ddb7', '#64d4eb'];
  let file, view, drag, editing, frame;
  let colors = palette;
  const target = () => file.shapes[view.selected];
  const point = n => Math.round(n * 10) / 10;
  const font = item => fontSize(item) + 'px Helvetica, Arial, sans-serif';
  const ink = item => colors[palette.indexOf(item.color)];

  function geometry(item) {
    if (!paths.has(item)) paths.set(item, new Path2D(path(item)));
    return paths.get(item);
  }

  function paint(context, shapes, onScreen) {
    context.lineCap = context.lineJoin = 'round';
    for (const [index, shape] of shapes.entries()) {
      if (onScreen && index === editing?.index) continue;
      if (shape.tool === 'image') {
        const bitmap = pictures.get(shape.image)?.bitmap;
        const [x, y, x2, y2] = shape.points;
        if (bitmap) context.drawImage(bitmap, x, y, x2 - x, y2 - y);
        else if (!onScreen) throw new Error('Missing canvas image');
        if (onScreen) {
          context.strokeStyle = colors === dark ? '#ffffff38' : '#18254329';
          context.lineWidth = 1 / view.scale;
          context.strokeRect(x, y, x2 - x, y2 - y);
        }
        continue;
      }
      const color = onScreen ? ink(shape) : shape.color;
      context.fillStyle = context.strokeStyle = color;
      if (shape.tool === 'text') {
        context.font = font(shape);
        context.fillText(shape.label, shape.points[0], shape.points[1] + fontSize(shape));
        continue;
      }
      const line = geometry(shape);
      if (shape.fill) {
        context.globalAlpha = .18;
        context.fill(line);
      }
      context.globalAlpha = shape.tool === 'marker' ? .35 : 1;
      context.lineWidth = strokeWidth(shape);
      context.stroke(line);
      context.globalAlpha = 1;
    }
  }

  function handles(shape) {
    const [x, y, x2, y2] = shape.points;
    if (['line', 'arrow'].includes(shape.tool)) return [[x, y], [x2, y2]];
    if (['rect', 'ellipse', 'image'].includes(shape.tool)) return [[x, y], [x2, y2], [x, y2], [x2, y]];
    return [];
  }

  function render() {
    frame = undefined;
    if (!file || board.hidden) return;
    const { x, y, scale, selected } = view;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(sheet.clientWidth * ratio), height = Math.round(sheet.clientHeight * ratio);
    if (width !== sheet.width || height !== sheet.height) {
      sheet.width = width;
      sheet.height = height;
    }
    const grid = 20 * scale * (scale < .5 ? 4 : 1);
    board.style.backgroundSize = grid + 'px ' + grid + 'px';
    board.style.backgroundPosition = (x - grid / 2) + 'px ' + (y - grid / 2) + 'px';
    ctx.resetTransform();
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.setTransform(scale * ratio, 0, 0, scale * ratio, x * ratio, y * ratio);
    const shapes = drag?.preview || file.shapes;
    $('paste-hint').hidden = !!(shapes.length || editing || drag);
    paint(ctx, shapes, true);
    const selectedShape = shapes[selected];
    if (selectedShape && !editing) {
      const box = bounds([selectedShape], 3 / scale);
      ctx.strokeStyle = '#6682ee';
      ctx.lineWidth = 1.4 / scale;
      ctx.setLineDash([4 / scale, 3 / scale]);
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      ctx.setLineDash([]);
      ctx.fillStyle = 'white';
      for (const [a, b] of handles(selectedShape)) {
        ctx.beginPath();
        ctx.arc(a, b, 4 / scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
    if (editing) positionInput();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }
  new ResizeObserver(() => {
    if (file && view.autoFit && !board.hidden) fit();
    else schedule();
  }).observe(board);

  function update() {
    if (!file) return;
    sheet.dataset.tool = view.tool;
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.tool === view.tool));
    for (const [i, button] of Array.from($('inks').children).entries()) {
      button.style.setProperty('--paint', colors[i]);
      button.setAttribute('aria-pressed', String(palette[i] === view.color));
    }
    for (const [i, button] of Array.from($('weights').children).entries()) {
      button.setAttribute('aria-pressed', String(weights[i] === view.weight));
    }
    $('draw-fill').setAttribute('aria-pressed', String(view.fill));
    $('draw-fill').disabled = !['rect', 'ellipse'].includes(target()?.tool || view.tool);
    $('draw-delete').disabled = !target();
    $('draw-undo').disabled = !view.undo.length;
    $('draw-redo').disabled = !view.redo.length;
    $('reset').textContent = Math.round(view.scale * 100) + '%';
    $('smaller').disabled = view.scale <= .05;
    $('larger').disabled = view.scale >= 5;
    schedule();
  }

  function theme() {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--ink');
    colors = parseInt(value, 10) > 128 ? dark : palette;
    update();
  }
  new MutationObserver(theme).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', theme);

  function fit() {
    view.autoFit = file.shapes.length > 0;
    if (!file.shapes.length) Object.assign(view, { x: 0, y: 0, scale: 1 });
    else {
      const b = bounds(file.shapes, 24);
      const w = sheet.clientWidth, h = sheet.clientHeight;
      view.scale = Math.max(.001, Math.min(1, w / b.w, h / b.h));
      view.x = (w - b.w * view.scale) / 2 - b.x * view.scale;
      view.y = (h - b.h * view.scale) / 2 - b.y * view.scale;
    }
    update();
  }

  function zoom(scale, x = sheet.clientWidth / 2, y = sheet.clientHeight / 2) {
    view.autoFit = false;
    scale = Math.max(.05, Math.min(5, scale));
    view.x = x - (x - view.x) * scale / view.scale;
    view.y = y - (y - view.y) * scale / view.scale;
    view.scale = scale;
    update();
  }

  async function loadPicture(id, picture) {
    try {
      const bytes = await window.tab.readNoteImage(id);
      if (pictures.get(id) !== picture) return;
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      if (pictures.get(id) !== picture) return bitmap.close();
      picture.bitmap = bitmap;
      schedule();
    } catch {
      if (pictures.get(id) === picture) report('Could not load the image.');
    }
  }

  // Undo snapshots retain only the IDs. Release decoded pixels when an image
  // leaves the active document, including when switching between tabs.
  function syncPictures(shapes) {
    const ids = new Set();
    for (const shape of shapes) {
      if (shape.tool !== 'image') break;
      const id = shape.image;
      ids.add(id);
      if (!pictures.has(id)) {
        const picture = {};
        pictures.set(id, picture);
        picture.ready = loadPicture(id, picture);
      }
    }
    for (const [id, picture] of pictures) {
      if (ids.has(id)) continue;
      picture.bitmap?.close();
      pictures.delete(id);
    }
  }

  async function pastePicture(source, entry) {
    // Re-encode just the pixels. Clipboard HTML, metadata and file paths are
    // never saved, and a high-DPI capture keeps its detail at export time.
    const bitmap = await createImageBitmap(source);
    const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await canvas.convertToBlob();
    if (entry !== file) return;
    if (blob.size > 32_000_000) return report('Could not paste the image.');
    const image = await window.tab.putNoteImage(new Uint8Array(await blob.arrayBuffer()));
    if (entry !== file) return;
    if (!image) return report('Could not paste the image.');
    finish();
    const w = sheet.clientWidth, h = sheet.clientHeight;
    const ratio = Math.min(1, Math.max(1, w - 48) / width, Math.max(1, h - 48) / height) / view.scale;
    const left = (w / 2 - view.x) / view.scale - width * ratio / 2;
    const top = (h / 2 - view.y) / view.scale - height * ratio / 2;
    const points = [left, top, left + width * ratio, top + height * ratio];
    const index = file.shapes.findLastIndex(item => item.tool === 'image') + 1;
    const next = file.shapes.toSpliced(index, 0, { tool: 'image', image, points });
    view.autoFit = false;
    view.selected = -1;
    if (['eraser', 'select', 'hand', 'text'].includes(view.tool)) view.tool = 'pen';
    if (!file.shapes.length && view.color === palette[0]) view.color = palette[3];
    // Reuse the pixels instead of immediately reading the same PNG back over IPC.
    pictures.set(image, { bitmap: canvas.transferToImageBitmap() });
    if (commit(next)) sheet.focus();
    else syncPictures(file.shapes);
  }

  document.addEventListener('paste', event => {
    if (!file || event.defaultPrevented || !event.clipboardData || $('confirm').open ||
        event.target.closest?.('input, textarea, [contenteditable]')) return;
    const source = Array.from(event.clipboardData.files).find(item => /^image\/(png|jpeg|webp)$/.test(item.type));
    if (!source) return;
    event.preventDefault();
    const entry = file;
    const pending = (view.pending || Promise.resolve()).then(() => pastePicture(source, entry)).catch(() => {
      if (entry === file) report('Could not paste the image.');
    }).finally(() => {
      if (entry.view.pending !== pending) return;
      delete entry.view.pending;
      if (entry === file) status();
    });
    view.pending = pending;
    status();
  });

  function mount(entry) {
    file = entry;
    const first = !file.view;
    view = file.view ||= {
      tool: 'pen', color: palette[0], weight: 2, fill: false, selected: -1,
      undo: [], redo: [], x: 0, y: 0, scale: 1,
    };
    board.hidden = false;
    syncPictures(file.shapes);
    theme();
    if (first) fit();
    sheet.focus();
  }

  function leave() {
    finishText();
    finishDrag();
    syncPictures([]);
    file = view = undefined;
    board.hidden = true;
  }

  // Snapshot arrays share unchanged shapes. A brush stroke or eraser drag
  // produces just one undo step and one history write on pointer release.
  function commit(next, extend = false) {
    if (!next || next === file.shapes) return update();
    const clean = drawing(next);
    if (!clean) {
      report('Canvas is full');
      return update();
    }
    if (!extend) view.undo.push(file.shapes);
    if (view.undo.length > 80) view.undo.shift();
    view.redo.length = 0;
    file.shapes = next;
    syncPictures(next);
    file.text = clean.text;
    save(file);
    update();
    return true;
  }

  function history(op) {
    finishText();
    if (drag || !view[op].length) return;
    view[op === 'undo' ? 'redo' : 'undo'].push(file.shapes);
    view.selected = -1;
    file.shapes = view[op].pop();
    syncPictures(file.shapes);
    file.text = drawing(file.shapes).text;
    save(file);
    update();
  }

  function remove() {
    finishText();
    if (!target()) return;
    const index = view.selected;
    view.selected = -1;
    commit(file.shapes.toSpliced(index, 1));
  }

  function pick(tool) {
    finishText();
    view.selected = -1;
    view.tool = tool;
    sheet.focus();
    update();
  }

  function measure(shape) {
    ctx.font = font(shape);
    shape.width = Math.ceil(ctx.measureText(shape.label).width) || 1;
    return shape;
  }

  function restyle(key, value) {
    finishText();
    view[key] = value;
    if (target() && target().tool !== 'image') {
      const item = { ...target(), [key]: value };
      if (!item.fill) delete item.fill;
      if (item.tool === 'text') measure(item);
      commit(file.shapes.with(view.selected, item));
    } else update();
    sheet.focus();
  }

  function choice(parent, label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.dataset.i18nAttrs = 'title,aria-label';
    button.onclick = action;
    $(parent).append(button);
    return button;
  }
  const names = ['Black', 'Blue', 'Purple', 'Red', 'Orange', 'Green', 'Teal'];
  palette.forEach((value, i) => choice('inks', names[i], () => restyle('color', value)));
  weights.forEach((value, i) => {
    const button = choice('weights', ['Thin', 'Medium', 'Thick'][i], () => restyle('weight', value));
    button.style.setProperty('--dot', (value + 3) + 'px');
  });
  for (const button of buttons) button.onclick = () => pick(button.dataset.tool);
  $('draw-tools').onmousedown = event => {
    if (document.activeElement === sheet && event.target.closest('button')) event.preventDefault();
  };
  function shortcuts() {
    for (const button of buttons) {
      const key = Object.keys(keys).find(k => keys[k] === button.dataset.tool).toUpperCase();
      button.title = button.getAttribute('aria-label') + ' · ' + key;
      button.setAttribute('aria-keyshortcuts', key);
    }
  }
  $('draw-fill').onclick = () => restyle('fill', !view.fill);
  $('draw-delete').onclick = remove;
  $('draw-undo').onclick = () => history('undo');
  $('draw-redo').onclick = () => history('redo');
  $('fit').onclick = fit;

  function hit(items, x, y, erase = false) {
    // The paint transform is restored after every frame, so hit testing is in
    // document coordinates, even on a Retina display or zoomed-out board.
    ctx.lineCap = ctx.lineJoin = 'round';
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (erase && item.tool === 'image') continue;
      if (item.tool === 'text' || item.tool === 'image') {
        const b = bounds([item]);
        if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return i;
        continue;
      }
      const line = geometry(item);
      ctx.lineWidth = strokeWidth(item) + 10 / view.scale;
      if (ctx.isPointInStroke(line, x, y) || ((item.fill || (!erase && ['rect', 'ellipse'].includes(item.tool))) &&
          ctx.isPointInPath(line, x, y))) return i;
    }
    return -1;
  }

  function positionInput() {
    const { shape } = editing;
    const size = Math.max(12, Math.min(64, fontSize(shape) * view.scale));
    const width = Math.min(sheet.clientWidth - 16, Math.max(110, (input.value.length + 2) * size * .72));
    Object.assign(input.style, {
      left: Math.max(8, Math.min(view.x + shape.points[0] * view.scale, sheet.clientWidth - width - 8)) + 'px',
      top: Math.max(8, Math.min(view.y + shape.points[1] * view.scale, sheet.clientHeight - size * 1.4 - 8)) + 'px',
      color: ink(shape), fontSize: size + 'px', height: size * 1.4 + 'px', width: width + 'px',
    });
  }

  function startText(index, x, y) {
    const original = file.shapes[index];
    const shape = original || { tool: 'text', points: [x, y], color: view.color, weight: view.weight };
    editing = { shape, before: file.shapes, index: original ? index : file.shapes.length };
    input.value = shape.label || '';
    input.hidden = false;
    positionInput();
    input.focus();
    input.select();
    schedule();
  }

  function saveText() {
    if (!editing) return;
    const { shape, before, index, changed } = editing;
    const label = input.value.trim().toWellFormed();
    if (label === (file.shapes[index]?.label || '')) return;
    const item = label ? measure({ ...shape, label }) : undefined;
    // Keep an in-progress label safe on window close, with one undo step.
    const next = item ? before.toSpliced(index, 1, item) : before.toSpliced(index, 1);
    if (commit(next, changed)) editing.changed = true;
  }
  function finishText() {
    if (!editing) return;
    saveText();
    editing = undefined;
    input.hidden = true;
    schedule();
  }
  input.oninput = () => { positionInput(); saveText(); };
  input.onblur = finishText;
  input.onkeydown = event => {
    if (event.isComposing || event.key !== 'Enter') return;
    event.preventDefault();
    finishText();
    sheet.focus();
  };

  function position(event) {
    const rect = sheet.getBoundingClientRect();
    return [point((event.clientX - rect.left - view.x) / view.scale), point((event.clientY - rect.top - view.y) / view.scale)];
  }

  sheet.onpointerdown = event => {
    if (!file || drag || event.button > 1) return;
    event.preventDefault();
    view.autoFit = false;
    finishText();
    sheet.focus();
    const [x, y] = position(event);
    const tool = event.button === 1 || event.altKey ? 'hand' : view.tool;
    const selected = target();
    const grip = selected ? handles(selected).findIndex(([a, b]) => Math.hypot(a - x, b - y) * view.scale < 9) : -1;
    if (tool === 'text') {
      const index = hit(file.shapes, x, y);
      return startText(file.shapes[index]?.tool === 'text' ? index : -1, x, y);
    }
    if (tool === 'select' && grip < 0) {
      view.selected = hit(file.shapes, x, y);
      const item = target();
      if (item && item.tool !== 'image') Object.assign(view, { color: item.color, weight: item.weight, fill: !!item.fill });
      update();
      if (!item) return;
    }
    sheet.setPointerCapture(event.pointerId);
    drag = {
      tool, grip, id: event.pointerId, x, y, startX: event.clientX, startY: event.clientY,
      offsetX: view.x, offsetY: view.y, points: [x, y], preview: file.shapes,
    };
    if (tool !== 'select') move(event);
  };

  function move(event) {
    if (!drag || drag.id !== event.pointerId) return;
    let [x, y] = position(event);
    const { tool, grip, preview } = drag;
    const dx = x - drag.x, dy = y - drag.y;
    if (tool === 'hand') {
      view.x = drag.offsetX + event.clientX - drag.startX;
      view.y = drag.offsetY + event.clientY - drag.startY;
    } else if (tool === 'eraser') {
      const index = hit(preview, x, y, true);
      if (index >= 0) drag.preview = preview.toSpliced(index, 1);
    } else if (tool === 'select') {
      const shape = target();
      if (!shape) return;
      const points = shape.points.slice();
      if (grip < 0) {
        if (!dx && !dy) return;
        for (let i = 0; i < points.length; i++) {
          const n = points[i] + (i % 2 ? dy : dx);
          points[i] = shape.tool === 'image' ? n : point(n);
        }
      } else if (shape.tool === 'image') {
        // Project the pointer onto the diagonal, keeping the opposite corner fixed.
        const [ax, ay] = handles(shape)[grip ^ 1];
        const [bx, by] = handles(shape)[grip];
        const w = bx - ax, h = by - ay;
        const scale = Math.max(12 / (view.scale * Math.max(Math.abs(w), Math.abs(h))),
          ((x - ax) * w + (y - ay) * h) / (w * w + h * h));
        points[grip === 0 || grip === 2 ? 0 : 2] = ax + w * scale;
        points[grip === 0 || grip === 3 ? 1 : 3] = ay + h * scale;
      } else {
        points[[0, 2, 0, 2][grip]] = x;
        points[[1, 3, 3, 1][grip]] = y;
      }
      drag.preview = file.shapes.with(view.selected, { ...shape, points });
    } else {
      let points;
      if (tool === 'pen' || tool === 'marker') {
        const line = drag.points;
        if (Math.hypot(x - line.at(-2), y - line.at(-1)) * view.scale > 1) line.push(x, y);
        points = line;
      } else {
        if (event.shiftKey && (tool === 'rect' || tool === 'ellipse')) {
          const side = Math.max(Math.abs(dx), Math.abs(dy));
          x = drag.x + (dx < 0 ? -side : side);
          y = drag.y + (dy < 0 ? -side : side);
        } else if (event.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) y = drag.y;
          else x = drag.x;
        }
        points = [drag.x, drag.y, x, y];
      }
      const item = { tool, points, color: view.color, weight: view.weight };
      if (view.fill && (tool === 'rect' || tool === 'ellipse')) item.fill = true;
      drag.preview = [...file.shapes, item];
    }
    schedule();
  }

  function finishDrag() {
    if (!drag) return;
    const { preview, id } = drag;
    drag = undefined;
    if (sheet.hasPointerCapture(id)) sheet.releasePointerCapture(id);
    commit(preview);
  }
  sheet.onpointermove = event => {
    if (!drag) return;
    const samples = event.getCoalescedEvents?.();
    if (samples?.length && ['pen', 'marker', 'eraser'].includes(drag.tool)) {
      for (const sample of samples) move(sample);
    } else move(event);
  };
  sheet.onpointerup = event => {
    if (drag?.id !== event.pointerId) return;
    if (drag.tool !== 'eraser') move(event);
    finishDrag();
  };
  sheet.onlostpointercapture = finishDrag;
  sheet.ondblclick = event => {
    if (view.tool !== 'select') return;
    const [x, y] = position(event);
    const index = hit(file.shapes, x, y);
    if (file.shapes[index]?.tool === 'text') startText(index, x, y);
  };
  sheet.onwheel = event => {
    event.preventDefault();
    if (drag) return;
    view.autoFit = false;
    if (event.ctrlKey || event.metaKey) zoom(view.scale * Math.exp(-event.deltaY * .01), event.offsetX, event.offsetY);
    else {
      view.x -= event.deltaX;
      view.y -= event.deltaY;
      schedule();
    }
  };

  sheet.onkeydown = event => {
    if (drag || event.isComposing || event.altKey) return;
    const key = event.code.replace(/^Key/, '').toLowerCase();
    if (event.metaKey || event.ctrlKey) {
      if (key === 'z' || key === 'y') history(key === 'y' || event.shiftKey ? 'redo' : 'undo');
      else return;
    } else if (key === 'backspace' || key === 'delete') remove();
    else if (keys[key]) pick(keys[key]);
    else return;
    event.preventDefault();
  };

  function finish() {
    finishText();
    finishDrag();
  }
  window.addEventListener('blur', finish);

  async function png({ clipboard = false } = {}) {
    const entry = file;
    if (view.pending) await view.pending;
    if (entry !== file || (clipboard && !entry.shapes.length)) throw new Error('No drawing to copy');
    const { shapes } = file;
    await Promise.all(Array.from(pictures.values(), picture => picture.ready));
    // Keep the original screenshot edges when copying. Annotations outside
    // the image still extend the bounds, even when panned out of view.
    const crop = clipboard && shapes[0]?.tool === 'image';
    const b = bounds(shapes, crop ? 0 : 24);
    let density = crop && shapes[1]?.tool !== 'image' ? 0 : 2;
    for (const shape of shapes) {
      if (shape.tool !== 'image') break;
      const { bitmap } = pictures.get(shape.image);
      density = Math.max(density, bitmap.width / (shape.points[2] - shape.points[0]));
    }
    const scale = Math.min(density, 4096 / Math.max(b.w, b.h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(b.w * scale - 1e-6));
    canvas.height = Math.max(1, Math.ceil(b.h * scale - 1e-6));
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.setTransform(scale, 0, 0, scale, -b.x * scale, -b.y * scale);
    paint(context, shapes, false);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    if (!blob) throw new Error('Could not encode the canvas');
    return blob;
  }
  return { mount, leave, finish, history, png, shortcuts, zoom: delta => zoom(delta ? view.scale * Math.pow(1.2, delta) : 1) };
};
