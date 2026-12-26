// Take only typographic properties from clipboard HTML. Reconstruct the
// visible text from text/plain, never from untrusted HTML or remote images.
window.ArtemioPrompterPaste = (() => {
  const properties = ['fontWeight', 'fontStyle', 'fontFamily', 'color', 'backgroundColor',
    'textDecorationLine', 'verticalAlign', 'fontSize'];
  const bold = { fontWeight: 'bold' };
  const mono = { fontFamily: 'monospace' };
  const tags = {
    b: bold, strong: bold, i: { fontStyle: 'italic' }, em: { fontStyle: 'italic' },
    u: { textDecorationLine: 'underline' }, s: { textDecorationLine: 'line-through' },
    code: mono, pre: mono, kbd: mono, samp: mono, mark: { backgroundColor: '#ffeb68', color: '#202020' },
    sup: { verticalAlign: 'super', fontSize: '.8em' }, sub: { verticalAlign: 'sub', fontSize: '.8em' },
    h1: { ...bold, fontSize: '1.6em' }, h2: { ...bold, fontSize: '1.4em' }, h3: { ...bold, fontSize: '1.2em' },
  };

  function apply(element, style) {
    for (const key of properties) {
      const value = style[key];
      if (typeof value === 'string' && value.length < 150 && !/url\s*\(|var\s*\(/i.test(value)) element.style[key] = value;
    }
  }

  function read(html, text, offset) {
    if (!html || !text || html.length > 2000000 || !window.DOMPurify) return [];
    const tree = window.DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true, ALLOWED_ATTR: ['style', 'color', 'face'],
      ALLOWED_TAGS: [...Object.keys(tags), 'div', 'p', 'span', 'font', 'br', 'li', 'ul', 'ol', 'table', 'tr', 'th', 'td', 'tbody'],
    });
    let cursor = 0;
    const runs = [];
    function visit(node, inherited) {
      if (runs.length >= 1000) return;
      if (node.nodeType === 3) {
        for (const token of node.data.matchAll(/\S+/gu)) {
          const start = text.indexOf(token[0], cursor);
          if (start < 0) continue;
          cursor = start + token[0].length;
          if (!Object.keys(inherited).length) continue;
          const previous = runs.at(-1);
          if (previous?.style === inherited) previous.end = offset + cursor;
          else runs.push({ start: offset + start, end: offset + cursor, style: inherited });
        }
        return;
      }
      const style = { ...inherited, ...tags[node.localName] };
      if (node.localName === 'font') {
        if (node.getAttribute('color')) style.color = node.getAttribute('color');
        if (node.getAttribute('face')) style.fontFamily = node.getAttribute('face');
      }
      if (node.hasAttribute?.('style')) {
        const css = document.createElement('span').style;
        css.cssText = node.getAttribute('style');
        for (const key of properties) {
          if (!css[key] || css[key].length > 120 || css[key] === 'transparent' || css[key] === 'rgba(0, 0, 0, 0)') continue;
          if (key === 'fontSize') {
            const size = parseFloat(css[key]);
            if (css[key].endsWith('pt') || css[key].endsWith('px')) {
              style.fontSize = Math.min(3, Math.max(.75, size / (css[key].endsWith('pt') ? 12 : 16))) + 'em';
            }
          } else style[key] = css[key];
        }
      }
      for (const child of node.childNodes) visit(child, style);
    }
    visit(tree, {});
    return runs;
  }

  function move(runs, before, after) {
    if (!runs.length) return [];
    let left = 0, right = 0;
    const length = Math.min(before.length, after.length);
    while (left < length && before[left] === after[left]) left++;
    while (right < length - left && before.at(-1 - right) === after.at(-1 - right)) right++;
    const delta = after.length - before.length;
    return runs.flatMap(run => {
      if (run.end <= left) return [run];
      if (run.start >= before.length - right) return [{ ...run, start: run.start + delta, end: run.end + delta }];
      const pieces = [];
      if (run.start < left) pieces.push({ ...run, end: left });
      if (run.end > before.length - right) pieces.push({ ...run, start: after.length - right, end: run.end + delta });
      return pieces;
    });
  }
  return { read, move, apply };
})();
