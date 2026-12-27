window.readArtemioNote = async function readNote(file, mac) {
  const match = /\.(txt|md|markdown|rtf)$/i.exec(file.name);
  if (!match || file.size > 20_000_000) throw new Error('Unsupported file');
  const name = file.name.slice(0, match.index).slice(0, 100).toWellFormed();
  const format = match[1].toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (format !== 'rtf') {
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
    return { name, format: format === 'markdown' ? 'md' : format, text };
  }
  if (!mac) throw new Error('RTF import unavailable');
  const xml = await window.tab.readNoteRtf(bytes);
  if (!xml) throw new Error('Unreadable document');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const paragraphs = doc.getElementsByTagName('w:p');
  if (!paragraphs.length) throw new Error('No paragraphs');
  const ops = [];
  const first = (node, key) => node.getElementsByTagName('w:' + key)[0];
  const value = (node, key) => first(node, key)?.getAttribute('w:val');
  for (const paragraph of paragraphs) {
    const lineStart = ops.length;
    for (const run of paragraph.getElementsByTagName('w:r')) {
      const color = value(run, 'color');
      const attributes = {
        font: first(run, 'rFonts')?.getAttribute('w:ascii'), size: Number(value(run, 'sz')) / 2 + 'pt',
        bold: !!first(run, 'b'), italic: !!first(run, 'i'), underline: !!first(run, 'u'), strike: !!first(run, 'strike'),
        color: color && '#' + color,
      };
      for (const word of run.children) {
        if (word.tagName === 'w:t') ops.push({ insert: word.textContent, attributes });
        if (word.tagName === 'w:tab') ops.push({ insert: '\t' });
        if (word.tagName === 'w:br') ops.push({ insert: '\n' });
      }
    }
    const align = value(paragraph, 'jc');
    const attributes = { align: align === 'both' ? 'justify' : align };
    // TextEdit represents hanging list markers and tabs as separate runs.
    // Keep an ordinary leading number or bullet in the user's text intact.
    if (first(paragraph, 'ind') && ops[lineStart + 1]?.insert === '\t') {
      const marker = ops[lineStart].insert;
      const list = /^\d+\.$/.test(marker) ? 'ordered' : new Map([['•', 'bullet'], ['☐', 'unchecked'], ['☑', 'checked']]).get(marker);
      if (list) {
        attributes.list = list;
        ops.splice(lineStart, 2);
      }
    }
    ops.push({ insert: '\n', attributes });
  }
  const content = window.ArtemioNoteText.fromDelta(ops);
  if (content.text.length > 20_000_000) throw new Error('Document too long');
  return { name, format, ...content };
};
