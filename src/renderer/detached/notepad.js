const $ = id => document.getElementById(id);
const tabs = $('files');
const title = $('name');
const format = $('format');
const confirmDelete = $('confirm');
const copyCanvas = $('copy-canvas');
let copying = false, copiedTimer;
let locale, t, incognito, mac, active, exporting = false;
let revision = 0, statusKey = '', problem = '', zoom = 100;
const files = [];
const current = () => active;
const translate = key => t(key);
const formatting = window.createNoteFormat({ $, current, save, changeFormat, focusEditor, translate });
const search = window.createNoteSearch({ $, current, focusEditor, translate, preview: formatting.preview });
const canvas = window.createNoteCanvas({ $, save, status, report(message) { problem = message; status(); } });
const onCanvas = () => active?.format === 'canvas';

function status() {
  const pasting = !!active.view?.pending;
  const copied = copyCanvas.classList.contains('copied') && statusKey !== 'Unsaved';
  $('status').classList.toggle('error', statusKey === 'Unsaved' || !!problem);
  const saved = incognito ? 'Incognito · Not saved to history' : pasting ? 'Saving…' : statusKey;
  $('status').textContent = t(problem || (copied ? 'Copied' : saved));
  copyCanvas.disabled = copying || (!pasting && !active.shapes?.length);
  $('length').textContent = ArtemioI18n.count(locale, active.text.length, 'characters');
  $('delete').disabled = active.draft;
  $('duplicate').disabled = active.draft || pasting;
  $('export-svg').disabled = $('export').disabled = active.draft || exporting || pasting;
  $('export-svg').hidden = incognito || !onCanvas();
  for (const [id, label] of [['export', onCanvas() ? 'Export as PNG' : 'Export note'],
    ['smaller', onCanvas() ? 'Zoom out' : 'Decrease text size'], ['larger', onCanvas() ? 'Zoom in' : 'Increase text size']]) {
    $(id).title = t(label);
    $(id).setAttribute('aria-label', t(label));
  }
}

function defaultName(except, pattern = 'Note {number}') {
  const names = new Set(files.filter(file => file !== except).map(file => file.name));
  let number = 1;
  while (names.has(t(pattern, { number }))) number++;
  return t(pattern, { number });
}

function label(file) {
  file.tab.title = file.tab.textContent = file.format === 'canvas' ? file.name : file.name + '.' + file.format;
}

function add(file) {
  const entry = file ? { ...file } : { name: defaultName(), text: '', format: 'txt', draft: true };
  entry.tab = document.createElement('button');
  entry.tab.type = 'button';
  entry.tab.dir = 'auto';
  entry.tab.onclick = () => select(entry);
  label(entry);
  tabs.append(entry.tab);
  files.push(entry);
  return entry;
}

function focusEditor() {
  if (!$('preview').hidden) return $('preview').focus();
  if (active.rich) {
    if (!active.rich.hasFocus()) active.rich.setSelection(active.range.index, active.range.length);
  } else active.editor.focus();
}

function localize(file) {
  if (file.format === 'canvas') return;
  const element = file.rich?.root || file.editor;
  element.setAttribute('aria-label', t('Note text'));
  if (file.rich) element.dataset.placeholder = t('Start typing…');
  else element.placeholder = t('Start typing…');
}

function mount(file) {
  const rich = file.format === 'rtf';
  const editor = file.editor = document.createElement(rich ? 'div' : 'textarea');
  document.querySelector('main').append(editor);
  if (rich) {
    file.range ||= { index: 0, length: 0 };
    formatting.mount(file);
  } else {
    editor.value = file.text;
    editor.maxLength = 20_000_000;
    editor.spellcheck = false;
    editor.dir = 'auto';
    editor.oninput = () => {
      file.text = editor.value;
      save(file);
    };
  }
  localize(file);
}

function select(file) {
  clearCopied();
  if (active) {
    if (onCanvas()) canvas.leave();
    if (file.format === 'canvas' && !$('search').hidden) search.close();
    if (!$('preview').hidden) formatting.preview(false);
    active.tab.removeAttribute('aria-current');
    active.editor.hidden = true;
  }
  active = file;
  const drawing = onCanvas();
  $('tools').hidden = format.hidden = $('find').hidden = drawing;
  $('fit').hidden = copyCanvas.hidden = !drawing;
  if (!file.draft) window.tab.selectNote(files.indexOf(file));
  title.value = file.name;
  document.body.dataset.format = format.value = file.format;
  tabs.hidden = files.length < 2;
  file.tab.setAttribute('aria-current', 'true');
  file.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  // Each open file keeps an independent undo history, selection and scroll position.
  if (drawing) file.editor = $('sheet');
  else if (!file.editor) mount(file);
  file.editor.classList.toggle('markdown', file.format === 'md');
  file.editor.hidden = false;
  $('wrap').hidden = !!file.rich || drawing;
  $('draw-tools').hidden = !drawing;
  if (drawing) canvas.mount(file);
  else {
    if (!file.rich) file.editor.wrap = $('wrap').getAttribute('aria-pressed') === 'true' ? 'soft' : 'off';
    setZoom(zoom);
    focusEditor();
    formatting.update();
    search.refresh();
  }
  problem = '';
  status();
}

async function edit(index, value) {
  const pending = ++revision;
  clearCopied();
  problem = '';
  statusKey = 'Saving…';
  status();
  const ok = await window.tab.editNote(index, value).catch(() => false);
  if (pending !== revision) return;
  statusKey = ok ? 'Saved' : 'Unsaved';
  status();
}

function snapshot({ name, format, text, styles, shapes }) {
  if (format === 'canvas') return { name, format, text, shapes };
  return { name, format, text, ...(format === 'rtf' && { styles: styles || [] }) };
}

function save(file) {
  file.draft = false;
  search.refresh();
  void edit(files.indexOf(file), snapshot(file));
}

function create() {
  if (confirmDelete.open) return;
  if (!active.draft) {
    const file = add();
    file.format = onCanvas() ? 'txt' : active.format;
    label(file);
    select(file);
  }
  save(active);
  focusEditor();
}

function changeFormat(next) {
  const file = active;
  if (file.format === next) return;
  if (!$('preview').hidden) formatting.preview(false);
  const oldRange = file.rich ? file.range : {
    index: file.editor.selectionStart, length: file.editor.selectionEnd - file.editor.selectionStart,
  };
  if (file.rich || next === 'rtf') {
    file.editor.remove();
    file.rich = undefined;
    file.styles = [];
    file.range = oldRange;
    file.format = next;
    mount(file);
    if (!file.rich) file.editor.setSelectionRange(oldRange.index, oldRange.index + oldRange.length);
  }
  file.format = next;
  label(file);
  select(file);
  save(file);
}

$('new').onclick = create;
$('new-canvas').onclick = () => {
  if (active.draft) {
    files.pop();
    active.tab.remove();
    active.editor.remove();
  }
  select(add({ name: defaultName(undefined, 'Canvas {number}'), format: 'canvas', shapes: [], text: '', draft: true }));
  save(active);
};
title.oninput = () => {
  active.name = title.value.trim() || defaultName(active, onCanvas() ? 'Canvas {number}' : 'Note {number}');
  label(active);
  save(active);
};
title.onblur = () => { title.value = active.name; };
title.onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing) focusEditor();
};
format.onchange = () => {
  const next = format.value;
  if (active.format === 'rtf' && active.styles?.length && next !== 'rtf') {
    format.value = active.format;
    confirmAction(t('Remove formatting? This keeps the text only.'), t('Remove formatting'), () => changeFormat(next));
  } else changeFormat(next);
};

function confirmAction(message, action, callback) {
  $('prompt').textContent = message;
  $('remove').textContent = action;
  $('remove').onclick = () => {
    confirmDelete.close();
    callback();
  };
  confirmDelete.showModal();
}
$('cancel').onclick = () => confirmDelete.close();
$('delete').onclick = () => confirmAction(t('Delete “{name}”?', { name: active.tab.textContent }), t('Delete'), () => {
  const index = files.indexOf(active);
  files.splice(index, 1);
  active.tab.remove();
  if (!onCanvas()) active.editor.remove();
  select(files[index] || files.at(-1) || add());
  void edit(index, null);
});
$('duplicate').onclick = () => {
  select(add({ ...snapshot(active), name: t('Copy of {name}', { name: active.name }).slice(0, 100).toWellFormed(), draft: true }));
  save(active);
};
$('actions').addEventListener('click', event => {
  if (event.target.closest('button')) $('actions').hidePopover();
}, true);
$('wrap').onclick = () => {
  const wrap = $('wrap').getAttribute('aria-pressed') !== 'true';
  $('wrap').setAttribute('aria-pressed', String(wrap));
  active.editor.wrap = wrap ? 'soft' : 'off';
  focusEditor();
};
$('focus').onclick = () => {
  const focused = document.body.classList.toggle('focus');
  $('focus').textContent = t(focused ? 'Exit focus mode' : 'Focus mode');
  focusEditor();
};
for (const command of ['undo', 'redo']) $(command).onclick = () => {
  if (!$('preview').hidden) formatting.preview(false);
  focusEditor();
  if (onCanvas()) canvas.history(command);
  else if (active.rich) active.rich.history[command]();
  else document.execCommand(command);
};

function setZoom(value) {
  zoom = Math.max(50, Math.min(250, value));
  document.body.style.setProperty('--zoom', zoom / 100);
  $('reset').textContent = zoom + '%';
  $('smaller').disabled = zoom === 50;
  $('larger').disabled = zoom === 250;
}
$('smaller').onclick = () => onCanvas() ? canvas.zoom(-1) : setZoom(zoom - 10);
$('larger').onclick = () => onCanvas() ? canvas.zoom(1) : setZoom(zoom + 10);
$('reset').onclick = () => onCanvas() ? canvas.zoom(0) : setZoom(100);

async function openFiles(items) {
  let failed = false;
  for (const file of items) {
    try {
      const entry = await window.readArtemioNote(file, mac);
      if (active.draft) {
        files.pop();
        active.tab.remove();
        active.editor.remove();
      }
      select(add({ ...entry, name: entry.name || defaultName(), draft: true }));
      save(active);
    } catch { failed = true; }
  }
  if (failed) {
    problem = 'Could not open one or more files.';
    status();
  }
}
$('open').onclick = () => $('import').click();
$('import').onchange = () => {
  void openFiles([...$('import').files]);
  $('import').value = '';
};
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  document.body.classList.add('dropping');
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) document.body.classList.remove('dropping');
});
document.addEventListener('drop', event => {
  document.body.classList.remove('dropping');
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  event.stopPropagation();
  if (!confirmDelete.open) void openFiles([...event.dataTransfer.files]);
}, true);

function clearCopied() {
  clearTimeout(copiedTimer);
  copyCanvas.classList.remove('copied');
}

async function copyDrawing() {
  if (!onCanvas() || confirmDelete.open || copying) return;
  canvas.finish();
  if (!active.shapes.length && !active.view.pending) return;
  const file = active;
  clearCopied();
  copying = true;
  status();
  try {
    // Start the clipboard write during the user gesture, before PNG encoding
    // finishes. Nothing is written to a temporary file or sent to the chat.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': canvas.png({ clipboard: true }) })]);
    if (active !== file) return;
    problem = '';
    copyCanvas.classList.add('copied');
    copiedTimer = setTimeout(() => { clearCopied(); status(); }, 1800);
  } catch {
    if (active === file) problem = 'Could not copy to the clipboard. Try again.';
  } finally {
    copying = false;
    status();
  }
}

copyCanvas.onclick = () => { focusEditor(); void copyDrawing(); };

// The native Edit menu can dispatch copy directly without a keydown.
function canvasCopy(event) {
  if (!onCanvas() || confirmDelete.open || event.defaultPrevented ||
      event.target.closest?.('input, textarea, [contenteditable]')) return;
  event.preventDefault();
  if (!event.repeat) void copyDrawing();
}
document.addEventListener('copy', canvasCopy);

async function exportCurrent(svg) {
  if (exporting || incognito || active.draft) return;
  if (onCanvas()) canvas.finish();
  const file = active;
  exporting = true;
  status();
  let result;
  try {
    const blob = onCanvas() && !svg ? await canvas.png() : undefined;
    const png = blob && new Uint8Array(await blob.arrayBuffer());
    if (file === active) result = await window.tab.exportNote(files.indexOf(file), png);
  } catch { result = false; }
  exporting = false;
  problem = result === false ? 'Could not export the note.' : '';
  status();
}
$('export').onclick = () => exportCurrent(false);
$('export-svg').onclick = () => exportCurrent(true);

document.addEventListener('keydown', event => {
  if (!active || confirmDelete.open || event.isComposing || event.defaultPrevented) return;
  if (event.key === 'Escape') {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        document.querySelector(':popover-open')) return;
    event.preventDefault();
    if (!$('search').hidden) search.close();
    else {
      if (onCanvas()) canvas.finish();
      window.tab.hideNotepad();
    }
    return;
  }
  if (event.ctrlKey && event.code === 'Tab') {
    event.preventDefault();
    select(files[(files.indexOf(active) + (event.shiftKey ? -1 : 1) + files.length) % files.length]);
    return;
  }
  if (!(event.metaKey || event.ctrlKey)) return;
  if (event.code === 'KeyC' && !event.altKey && !event.shiftKey) return canvasCopy(event);
  if (onCanvas() && ['KeyF', 'KeyG'].includes(event.code)) return;
  const command = {
    KeyN: event.shiftKey ? () => $('new-canvas').click() : undefined,
    KeyS: () => event.shiftKey ? $('export').click() : save(active),
    KeyO: () => $('open').click(),
    KeyW: () => window.close(),
    KeyF: () => search.open(event.altKey),
    KeyG: () => $('search').hidden ? search.open() : search.move(event.shiftKey ? -1 : 1),
    Equal: () => $('larger').click(),
    Minus: () => $('smaller').click(),
    Digit0: () => $('reset').click(),
  }[event.code];
  const style = { KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' }[event.code];
  if (command) {
    event.preventDefault();
    command();
  } else if (style && event.target === active.editor && !active.rich && !onCanvas()) {
    event.preventDefault();
    formatting.apply(style);
  }
});

window.tab.onContent(content => {
  const index = Number.isInteger(content.index) ? content.index : -1;
  if (content.locale && content.locale !== locale) {
    locale = content.locale;
    t = ArtemioI18n.translator(locale);
    ArtemioI18n.localizeDocument(document, locale);
    $('new-canvas').title = t('New canvas') + ' · ' + ((content.mac ?? mac) ? 'Cmd' : 'Ctrl') + '+Shift+N';
    $('paste-key').textContent = (content.mac ?? mac) ? '⌘V' : 'Ctrl+V';
    copyCanvas.title = t('Copy as image') + ' · ' + ((content.mac ?? mac) ? '⌘C' : 'Ctrl+C');
    copyCanvas.setAttribute('aria-keyshortcuts', (content.mac ?? mac) ? 'Meta+C' : 'Control+C');
    canvas.shortcuts();
    document.title = t('My notes') + ' · Artёmio';
    for (const file of files) if (file.editor) localize(file);
    if (document.body.classList.contains('focus')) $('focus').textContent = t('Exit focus mode');
    if (active) status();
  }
  if (content.files) {
    incognito = content.incognito;
    mac = content.mac;
    if (mac) $('import').accept += ',.rtf';
    $('export').hidden = incognito;
    content.files.forEach(add);
    document.body.hidden = false;
    select(files[index] || files[0] || add());
  } else if (active && content.focus && !confirmDelete.open) {
    if (files[index]) select(files[index]);
    else if (!content.resume) focusEditor();
    else {
      // Reveal the original editor before reading its scroll offsets.
      if (!$('preview').hidden) formatting.preview(false);
      const scroller = active.rich?.root || active.editor;
      const { scrollLeft, scrollTop } = scroller;
      focusEditor();
      scroller.scrollTo(scrollLeft, scrollTop);
    }
  } else if (active && content.create) create();
});
