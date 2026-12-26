const { UiError } = require('../shared/errors.cjs');

function validRegion(target) {
  const { displayId, rect, size, rotation } = target;
  return target.kind === 'region' && typeof displayId === 'string' && !!displayId &&
    [0, 90, 180, 270].includes(rotation) && !!size && !!rect &&
    [size.width, size.height, rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
    rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 &&
    rect.x + rect.width <= size.width && rect.y + rect.height <= size.height;
}

function regionDisplay(target, displays, displayKey) {
  if (!validRegion(target)) return;
  return displays.find(display => displayKey(display) === target.displayId &&
    display.size.width === target.size.width && display.size.height === target.size.height &&
    (display.rotation ?? 0) === target.rotation);
}

function cropRegion(image, target) {
  const { width, height } = image.getSize();
  const { rect, size } = target;
  // The actual thumbnail size can differ from both the request and the display's
  // physical resolution. Round inward so adjacent pixels stay out of the crop.
  const x = Math.ceil(rect.x * width / size.width);
  const y = Math.ceil(rect.y * height / size.height);
  const right = Math.floor((rect.x + rect.width) * width / size.width);
  const bottom = Math.floor((rect.y + rect.height) * height / size.height);
  if (right <= x || bottom <= y) throw new UiError('The selected region is unavailable. Select a region again.');
  return image.crop({ x, y, width: right - x, height: bottom - y });
}

// Electron marks windows of this process with a non-zero final component.
function externalWindow(source) {
  return /^window:[1-9]\d*:0$/.test(source.id);
}

function findWindow(sources, target) {
  return sources.find(source => externalWindow(source) && source.id === target.id);
}

// Window handles are temporary. Keep the mode selected so that an automatic
// screenshot cannot silently expand to the full display on restart.
function savedTarget(target) {
  if (!target) return null;
  if (validRegion(target)) return target;
  return { kind: target.kind === 'window' ? 'window' : 'region' };
}

module.exports = { regionDisplay, cropRegion, externalWindow, findWindow, savedTarget };
