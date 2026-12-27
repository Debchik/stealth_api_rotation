(function () {
  const fonts = ['Helvetica', 'Georgia', 'Times New Roman', 'Verdana', 'Courier New', 'Menlo'];
  const sizes = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36, 48, 64, 72].map(size => size + 'pt');

  // Never persist HTML, embeds, links or arbitrary CSS from pasted/imported text.
  function attributes(value) {
    const clean = {};
    for (const key of ['bold', 'italic', 'underline', 'strike']) if (value[key] === true) clean[key] = true;
    if (fonts.includes(value.font)) clean.font = value.font;
    if (sizes.includes(value.size)) clean.size = value.size;
    if (typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color)) clean.color = value.color.toLowerCase();
    if (['right', 'center', 'justify'].includes(value.align)) clean.align = value.align;
    if (['ordered', 'bullet', 'checked', 'unchecked'].includes(value.list)) clean.list = value.list;
    return clean;
  }

  // Quill attaches paragraph styles to the terminating newline. Keep that
  // extra character out of search, chat exports and the visible character count.
  function fromDelta(ops) {
    let text = '';
    const styles = [];
    for (const { insert, attributes: attrs } of ops) {
      if (typeof insert !== 'string' || !insert) continue;
      const start = text.length;
      text += insert;
      if (attrs) {
        const style = attributes(attrs);
        if (Object.keys(style).length) styles.push({ start, end: text.length, ...style });
      }
    }
    return { text: text.replace(/\n$/, ''), styles };
  }

  function* runs({ text, styles = [] }) {
    const body = text + '\n';
    let cursor = 0;
    for (const { start, end, ...style } of styles) {
      if (cursor < start) yield { insert: body.slice(cursor, start) };
      yield { insert: body.slice(start, end), attributes: style };
      cursor = end;
    }
    if (cursor < body.length) yield { insert: body.slice(cursor) };
  }

  const api = { fonts, sizes, attributes, fromDelta, runs };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ArtemioNoteText = api;
})();
