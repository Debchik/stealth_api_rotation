window.createNoteFormat = ({ $, current, save, changeFormat, focusEditor, translate }) => {
  const { fonts, sizes, fromDelta, runs } = window.ArtemioNoteText;
  const { Quill } = window;
  const font = Quill.import('attributors/style/font');
  const size = Quill.import('attributors/style/size');
  font.whitelist = fonts;
  size.whitelist = sizes;
  Quill.register(font, true);
  Quill.register(size, true);
  const clipboardHTML = html => window.DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'span', 'div', 'p', 'br', 'ol', 'ul', 'li', 'pre', 'code', 'h1', 'h2', 'h3'],
    ALLOWED_ATTR: ['style'], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  });
  // Quill also exports HTML on copy and cut. Apply the same formatting
  // allowlist in both directions and leave the plain text untouched.
  class NoteClipboard extends Quill.import('modules/clipboard') {
    onCopy(range, isCut) {
      const { html, text } = super.onCopy(range, isCut);
      return { html: clipboardHTML(html), text };
    }
  }
  Quill.register('modules/clipboard', NoteClipboard, true);
  for (const name of fonts) $('font').add(new window.Option(name, name));
  for (const value of sizes) $('size').add(new window.Option(parseInt(value, 10), value));

  const lists = ['bullet', 'ordered', 'unchecked'];
  const styles = document.querySelectorAll('[data-style]');
  const alignments = document.querySelectorAll('[data-align]');
  const supported = ['font', 'size', 'color', 'bold', 'italic', 'underline', 'strike', 'align', 'list'];
  const inline = { bold: '**', italic: '*', underline: '<u>', strike: '~~', code: String.fromCharCode(96) };

  function update() {
    const file = current();
    if (!file) return;
    const marks = file.rich?.getFormat(file.range || { index: 0, length: 0 }) || {};
    $('font').value = marks.font || fonts[0];
    $('size').value = marks.size || '12pt';
    $('color').style.setProperty('--color', typeof marks.color === 'string' ? marks.color : 'currentColor');
    for (const button of styles) {
      const key = button.dataset.style;
      const on = marks[key] || marks.list === key || (key === 'unchecked' && marks.list === 'checked');
      button.setAttribute('aria-pressed', String(!!on));
    }
    for (const button of alignments) button.setAttribute('aria-pressed', String(button.dataset.align === (marks.align || 'left')));
  }

  function mount(file) {
    const rich = file.rich = new Quill(file.editor, {
      formats: supported,
      modules: { toolbar: false, history: { delay: 500 }, uploader: { handler() {} } },
    });
    rich.root.setAttribute('role', 'textbox');
    rich.root.setAttribute('aria-multiline', 'true');
    rich.root.spellcheck = false;
    rich.setContents([...runs(file)], 'silent');
    rich.history.clear();
    rich.on('text-change', () => {
      Object.assign(file, fromDelta(rich.getContents().ops));
      save(file);
    });
    rich.on('editor-change', (event, range) => {
      if (event !== 'selection-change') return;
      if (range) file.range = range;
      if (file === current()) update();
    });
    // The editor only accepts text and supported typography. Drop active
    // resources, links and arbitrary HTML before Quill reads the clipboard.
    rich.root.addEventListener('paste', event => {
      const html = event.clipboardData?.getData('text/html');
      if (!html) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const range = rich.getSelection(true);
      rich.clipboard.onPaste(range, { html: clipboardHTML(html), text: event.clipboardData.getData('text/plain') });
    }, true);
  }

  function markdown(key) {
    const { editor, text } = current();
    let start = editor.selectionStart, end = editor.selectionEnd;
    let value, inset = 0;
    if (inline[key]) {
      const left = inline[key], right = key === 'underline' ? '</u>' : left;
      const selection = text.slice(start, end);
      if (text.slice(0, start).endsWith(left) && text.startsWith(right, end)) {
        start -= left.length;
        end += right.length;
        value = selection;
      } else {
        value = left + selection + right;
        inset = left.length;
      }
    } else {
      start = text.slice(0, start).lastIndexOf('\n') + 1;
      if (end > start && text[end - 1] === '\n') end--;
      const next = text.indexOf('\n', end);
      end = next < 0 ? text.length : next;
      const lines = text.slice(start, end).split('\n');
      const prefix = i => ({ bullet: '- ', ordered: (i + 1) + '. ', unchecked: '- [ ] ', heading: '## ' })[key];
      const remove = lines.every((line, i) => line.startsWith(prefix(i)));
      value = lines.map((line, i) => remove ? line.slice(prefix(i).length) : prefix(i) + line).join('\n');
    }
    const length = editor.selectionEnd - editor.selectionStart;
    editor.focus();
    editor.setSelectionRange(start, end);
    document.execCommand('insertText', false, value);
    const from = start + inset;
    if (inline[key]) editor.setSelectionRange(from, from + length);
    else if (length) editor.setSelectionRange(start, start + value.length);
  }

  function apply(key, value) {
    const file = current();
    if (file.format === 'md') return markdown(key);
    if (!file.rich) changeFormat('rtf');
    const { rich, range } = file;
    focusEditor();
    const marks = rich.getFormat(range);
    if (lists.includes(key)) {
      value = marks.list === key || (key === 'unchecked' && marks.list === 'checked') ? false : key;
      key = 'list';
    }
    rich.history.cutoff();
    rich.format(key, value ?? !marks[key], 'user');
    rich.history.cutoff();
    update();
  }

  $('tools').onmousedown = event => {
    if (event.target.closest('button')) event.preventDefault();
  };
  for (const button of styles) button.onclick = () => apply(button.dataset.style);
  for (const button of alignments) button.onclick = () => {
    $('alignments').hidePopover();
    apply('align', button.dataset.align === 'left' ? false : button.dataset.align);
  };
  for (const key of ['font', 'size']) $(key).onchange = () => apply(key, $(key).value);
  for (const color of ['', '#d64045', '#df791a', '#b49013', '#28945d', '#168f98', '#3379df', '#8e59ce', '#d5528b', '#808080']) {
    const item = document.createElement('button');
    item.type = 'button';
    if (color) {
      item.style.backgroundColor = color;
      item.title = color;
      item.setAttribute('aria-label', color);
    } else {
      item.textContent = 'A';
      item.setAttribute('title', 'Default color');
      item.setAttribute('data-i18n-attrs', 'title');
    }
    item.onclick = () => {
      $('palette').hidePopover();
      apply('color', color || false);
    };
    $('palette').append(item);
  }

  function preview(show) {
    const file = current();
    if (!file || file.format !== 'md') return;
    $('preview-toggle').setAttribute('aria-pressed', String(show));
    for (const button of styles) button.disabled = show;
    file.editor.hidden = show;
    const page = $('preview');
    page.hidden = !show;
    page.replaceChildren();
    if (show) {
      page.replaceChildren(window.DOMPurify.sanitize(window.marked.parse(file.text), {
        RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: ['p', 'strong', 'em', 'del', 's', 'u', 'br', 'hr', 'ul', 'ol', 'li', 'blockquote',
          'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'input'],
        ALLOWED_ATTR: ['checked', 'disabled', 'type'], ALLOW_DATA_ATTR: false,
      }));
      for (const input of page.querySelectorAll('input')) input.replaceWith(input.checked ? '☑ ' : '☐ ');
      page.setAttribute('aria-label', translate('Preview'));
      page.focus();
    } else focusEditor();
  }
  $('preview-toggle').onclick = () => {
    if (!$('search').hidden) $('close-search').click();
    preview($('preview').hidden);
  };
  return { mount, update, apply, preview };
};
