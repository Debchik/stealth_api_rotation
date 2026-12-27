const { fonts, attributes, runs } = require('../shared/note-text.js');
const canvas = require('../shared/note-canvas.js');

// These are local documents, separate from the model-generated session summary.
function noteFile(value, { mapImage } = {}) {
  if (!value || typeof value.name !== 'string' || value.name.length > 100) return;
  if (value.format === 'canvas') {
    const data = canvas.drawing(value.shapes, mapImage);
    if (!data) return;
    const file = { name: value.name, format: 'canvas', ...data };
    if (canvas.imageKey(value.canvasId) || (typeof value.canvasId === 'string' && /^legacy-\d{1,6}$/.test(value.canvasId))) {
      file.canvasId = value.canvasId;
    }
    return file;
  }
  if (!['txt', 'md', 'rtf'].includes(value.format) || typeof value.text !== 'string' || value.text.length > 20_000_000) return;
  const file = { name: value.name, format: value.format, text: value.text };
  if (file.format === 'rtf') {
    if (!Array.isArray(value.styles)) return;
    let cursor = 0;
    file.styles = [];
    for (const span of value.styles) {
      if (!Number.isInteger(span?.start) || !Number.isInteger(span.end) || span.start < cursor ||
          span.end <= span.start || span.end > file.text.length + 1) return;
      const style = attributes(span);
      if (Object.keys(style).length) file.styles.push({ start: span.start, end: span.end, ...style });
      cursor = span.end;
    }
  }
  return file;
}

// Older snapshots have no canvas IDs. Give both readers the same chat-local
// keys before any files can move. New canvases always use fresh UUIDs.
function identifyCanvases(files) {
  for (const [index, file] of files.entries()) {
    if (file.format === 'canvas') file.canvasId ??= 'legacy-' + index;
  }
}

function exportName({ name, format }) {
  // Names can also come from imported chats. Never use a document title as a path.
  const stem = name.replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/gu, '-')
    .trim().replace(/\.(txt|md|rtf|canvas|svg|png)$/i, '').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80).toWellFormed();
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem);
  return (reserved ? '_' : '') + (stem || 'Note') + '.' + (format === 'canvas' ? 'svg' : format);
}

function canvasImageIds(files = []) {
  return files.flatMap(file => file.format === 'canvas'
    ? file.shapes.filter(shape => shape.tool === 'image').map(shape => shape.image) : []);
}

function exportSvg(shapes, images) {
  const { x, y, w, h } = canvas.bounds(shapes, 24);
  const body = shapes.map(shape => {
    const { tool, points, color } = shape;
    if (tool === 'image') {
      const [left, top, right, bottom] = points;
      const data = images.get(shape.image).toString('base64');
      return `<image x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" href="data:image/png;base64,${data}"/>`;
    }
    if (tool === 'text') {
      const label = shape.label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      const size = canvas.fontSize(shape);
      return `<text x="${points[0]}" y="${points[1] + size}" fill="${color}" font-family="Helvetica,Arial,sans-serif" font-size="${size}" xml:space="preserve">${label}</text>`;
    }
    return `<path d="${canvas.path(shape)}" fill="${shape.fill ? color : 'none'}" fill-opacity="0.18" stroke="${color}" stroke-width="${canvas.strokeWidth(shape)}" opacity="${tool === 'marker' ? .35 : 1}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}" stroke-linecap="round" stroke-linejoin="round"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="white"/>${body.join('')}</svg>`;
}

function escapeRtf(text) {
  // RTF encodes a supplementary code point as two signed UTF-16 values.
  return text.replace(/[\\{}]|[^\x20-\x7e]/g, char => {
    if (char === '\t') return '\\tab ';
    if ('\\{}'.includes(char)) return '\\' + char;
    const code = char.charCodeAt(0);
    return '\\u' + (code > 32767 ? code - 65536 : code) + '?';
  });
}

function exportNote(file, images) {
  if (file.format === 'canvas') return exportSvg(file.shapes, images);
  if (file.format !== 'rtf') return file.text;
  const colors = new Map();
  const align = { center: 'c', right: 'r', justify: 'j' };
  const markers = { bullet: '•', unchecked: '☐', checked: '☑' };
  const paragraphs = [];
  let line = '', number = 0;
  for (const { insert, attributes: a = {} } of runs(file)) {
    if (a.color && !colors.has(a.color)) colors.set(a.color, colors.size + 1);
    const style = '\\f' + Math.max(0, fonts.indexOf(a.font)) + '\\fs' + (parseInt(a.size, 10) * 2 || 24) +
      (a.bold ? '\\b' : '') + (a.italic ? '\\i' : '') + (a.underline ? '\\ul' : '') +
      (a.strike ? '\\strike' : '') + (a.color ? '\\cf' + colors.get(a.color) : '');
    const pieces = insert.split('\n');
    for (const [index, piece] of pieces.entries()) {
      if (piece) line += '{' + style + ' ' + escapeRtf(piece) + '}';
      if (index === pieces.length - 1) break;
      number = a.list === 'ordered' ? number + 1 : 0;
      const marker = number ? number + '.' : markers[a.list];
      const prefix = marker ? '\\li360\\fi-360\\tx360 ' + escapeRtf(marker) + '\\tab ' : ' ';
      paragraphs.push('\\pard\\q' + (align[a.align] || 'l') + prefix + line);
      line = '';
    }
  }
  const fontTable = fonts.map((font, i) => '{\\f' + i + ' ' + font + ';}').join('');
  const colorTable = Array.from(colors.keys(), color => {
    const [r, g, b] = color.slice(1).match(/../g).map(hex => parseInt(hex, 16));
    return '\\red' + r + '\\green' + g + '\\blue' + b + ';';
  }).join('');
  return '{\\rtf1\\ansi\\uc1\\deff0{\\fonttbl' + fontTable + '}{\\colortbl;' + colorTable +
    '}\\f0\\fs24\n' + paragraphs.join('\\par\n') + '}';
}

module.exports = { noteFile, identifyCanvases, canvasImageIds, exportName, exportNote };
