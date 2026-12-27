(function () {
  const palette = ['#252a36', '#3869d4', '#8752cd', '#d03e56', '#e07615', '#158567', '#1495aa'];
  const tools = ['pen', 'marker', 'line', 'arrow', 'rect', 'ellipse', 'text'];
  const weights = [2, 4, 8];
  const fontSize = shape => 12 + shape.weight * 3;
  const strokeWidth = shape => shape.weight * (shape.tool === 'marker' ? 5 : 1);

  const imageKey = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ? id : undefined;

  // Images are a background layer. Only opaque IDs (or indices inside a
  // transfer) belong here, never markup, local paths or external URLs.
  function drawing(shapes, mapImage = imageKey) {
    if (!Array.isArray(shapes) || shapes.length > 10000) return;
    let remaining = 500000;
    const items = [], labels = [];
    for (const shape of shapes) {
      if (!shape) return;
      const { tool, color, weight, points } = shape;
      if (!Array.isArray(points) || points.length < 2 || points.length % 2 || (remaining -= points.length) < 0 ||
          !points.every(n => Number.isFinite(n) && Math.abs(n) <= 1000000)) return;
      if (tool === 'image') {
        if (points.length !== 4 || !(points[2] > points[0] && points[3] > points[1]) ||
            (items.length && items.at(-1).tool !== 'image')) return;
        const image = mapImage(shape.image);
        if (image === undefined) return;
        items.push({ tool, points, image });
        continue;
      }
      if (!tools.includes(tool) || !palette.includes(color) || !weights.includes(weight)) return;
      const item = { tool, color, weight, points };
      if (tool === 'text') {
        if (points.length !== 2 || typeof shape.label !== 'string' || !shape.label.trim() ||
            shape.label.length > 500 || /\p{Cc}/u.test(shape.label) ||
            !Number.isFinite(shape.width) || shape.width < 1 || shape.width > 50000) return;
        item.label = shape.label.toWellFormed();
        item.width = shape.width;
        labels.push(item.label);
      } else if (tool !== 'pen' && tool !== 'marker' && points.length !== 4) return;
      if (shape.fill === true && (tool === 'rect' || tool === 'ellipse')) item.fill = true;
      items.push(item);
    }
    return { shapes: items, text: labels.join('\n') };
  }

  // Both Canvas2D's Path2D and the SVG exporter consume the same geometry.
  function path(shape) {
    const { tool, points, weight } = shape;
    const [x, y, x2, y2] = points;
    let d = 'M' + x + ' ' + y;
    if (tool === 'rect') return d + 'H' + x2 + 'V' + y2 + 'H' + x + 'Z';
    if (tool === 'ellipse') {
      const cy = (y + y2) / 2;
      const arc = 'A' + Math.abs(x2 - x) / 2 + ' ' + Math.abs(y2 - y) / 2 + ' 0 1 0 ';
      return 'M' + x + ' ' + cy + arc + x2 + ' ' + cy + arc + x + ' ' + cy + 'Z';
    }
    if (tool === 'line' || tool === 'arrow') {
      d += 'L' + x2 + ' ' + y2;
      if (tool === 'arrow') {
        const angle = Math.atan2(y2 - y, x2 - x);
        const length = Math.min(9 + weight * 2, Math.hypot(x2 - x, y2 - y) * .55);
        for (const a of [angle - .48, angle + .48]) {
          d += 'M' + x2 + ' ' + y2 + 'L' + (x2 - length * Math.cos(a)) + ' ' + (y2 - length * Math.sin(a));
        }
      }
      return d;
    }
    if (points.length === 2) return d + 'l0.01 0';
    for (let i = 2; i < points.length - 2; i += 2) {
      d += 'Q' + points[i] + ' ' + points[i + 1] + ' ' +
        (points[i] + points[i + 2]) / 2 + ' ' + (points[i + 1] + points[i + 3]) / 2;
    }
    return d + 'L' + points.at(-2) + ' ' + points.at(-1);
  }

  function bounds(shapes, padding = 0) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const shape of shapes) {
      const { points, tool } = shape;
      const margin = tool === 'image' ? 0 : tool === 'arrow' ? 10 + shape.weight * 2 : strokeWidth(shape) / 2;
      for (let i = 0; i < points.length; i += 2) {
        const x = points[i], y = points[i + 1];
        left = Math.min(left, x - margin);
        top = Math.min(top, y - margin);
        right = Math.max(right, x + margin + (shape.width || 0));
        bottom = Math.max(bottom, y + margin + (tool === 'text' ? fontSize(shape) * 1.3 : 0));
      }
    }
    if (!shapes.length) return { x: 0, y: 0, w: 640, h: 400 };
    return { x: left - padding, y: top - padding, w: right - left + padding * 2, h: bottom - top + padding * 2 };
  }

  const api = { drawing, imageKey, bounds, path, palette, weights, fontSize, strokeWidth };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ArtemioCanvas = api;
})();
