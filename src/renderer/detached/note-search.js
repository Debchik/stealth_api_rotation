window.createNoteSearch = ({ $, current, focusEditor, translate, preview }) => {
  const box = $('search');
  const query = $('query');
  let matches = [], position = 0, selected = false;

  function report() {
    $('matches').textContent = !query.value ? '' : matches.length ? (position + 1) + ' / ' + matches.length : translate('No matches');
    for (const id of ['previous', 'next', 'replace', 'replace-all']) $(id).disabled = !matches.length;
  }

  function refresh(start = 0) {
    if (box.hidden) return;
    matches = [];
    if (query.value) {
      const escaped = query.value.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
      for (const match of current().text.matchAll(new RegExp(escaped, 'giu'))) matches.push(match.index);
    }
    position = Math.max(0, matches.findIndex(index => index >= start));
    selected = false;
    report();
  }

  function move(step = 0) {
    if (!matches.length) return;
    // The first forward action selects the result counted in the search bar.
    if (selected || step < 0) position = (position + step + matches.length) % matches.length;
    selected = true;
    const { editor, rich } = current();
    const start = matches[position];
    const length = query.value.length;
    if (rich) {
      rich.setSelection(start, length);
      rich.scrollSelectionIntoView();
    } else {
      editor.focus();
      editor.setSelectionRange(start, start + length);
      // A focused textarea scrolls to the caret on keyboard input, but not
      // when setSelectionRange is called by the search buttons.
      const copy = editor.cloneNode();
      copy.style.position = 'absolute';
      copy.style.visibility = 'hidden';
      copy.style.height = '0';
      copy.style.width = editor.offsetWidth + 'px';
      copy.value = editor.value.slice(0, start);
      editor.after(copy);
      editor.scrollTop = copy.scrollHeight - editor.clientHeight / 2;
      copy.remove();
    }
    report();
  }

  function expand(show) {
    $('replace-row').hidden = !show;
    $('expand-replace').setAttribute('aria-expanded', String(show));
  }

  function open(replace = false) {
    if (!$('preview').hidden) preview(false);
    const { rich, editor, text } = current();
    const range = rich ? rich.getSelection() || current().range :
      { index: editor.selectionStart, length: editor.selectionEnd - editor.selectionStart };
    if (range?.length && range.length < 512) {
      const selection = text.slice(range.index, range.index + range.length);
      if (!selection.includes('\n')) query.value = selection;
    }
    box.hidden = false;
    $('find').setAttribute('aria-expanded', 'true');
    expand(replace);
    refresh(range?.index);
    query.focus();
    query.select();
  }

  function close() {
    box.hidden = true;
    $('find').setAttribute('aria-expanded', 'false');
    focusEditor();
  }

  function replace(all) {
    if (!matches.length) return;
    const { rich, editor, text } = current();
    const value = $('replacement').value;
    const length = query.value.length;
    const offsets = all ? matches : [matches[position]];
    if (text.length + (value.length - length) * offsets.length > 20_000_000) {
      $('matches').textContent = translate('Text too long');
      return;
    }
    if (rich) {
      const Delta = window.Quill.import('delta');
      const delta = new Delta();
      let previous = 0;
      for (const offset of offsets) {
        const marks = rich.getFormat(offset, 1);
        delete marks.list;
        delete marks.align;
        delta.retain(offset - previous).delete(length).insert(value, marks);
        previous = offset + length;
      }
      rich.history.cutoff();
      rich.updateContents(delta, 'user');
      rich.history.cutoff();
      rich.setSelection(offsets[0] + value.length, 0);
    } else {
      editor.focus();
      editor.setSelectionRange(offsets[0], offsets.at(-1) + length);
      const pieces = [];
      for (const [i, offset] of offsets.entries()) {
        if (i) pieces.push(text.slice(offsets[i - 1] + length, offset));
        pieces.push(value);
      }
      const replacement = pieces.join('');
      document.execCommand(replacement ? 'insertText' : 'delete', false, replacement);
    }
    refresh(all ? 0 : offsets[0] + value.length);
    if (!all) move();
  }

  $('find').onclick = () => box.hidden ? open() : close();
  $('close-search').onclick = close;
  $('expand-replace').onclick = () => expand($('replace-row').hidden);
  $('previous').onclick = () => move(-1);
  $('next').onclick = () => move(1);
  $('replace').onclick = () => replace(false);
  $('replace-all').onclick = () => replace(true);
  query.oninput = () => refresh();
  box.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || event.target.tagName !== 'INPUT') return;
    event.preventDefault();
    if (event.target === query) move(event.shiftKey ? -1 : 1);
    else if (event.target === $('replacement')) replace(false);
  };
  return { refresh, open, close, move };
};
