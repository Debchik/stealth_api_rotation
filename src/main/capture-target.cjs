const { UiError } = require('../shared/errors.cjs');

function validRegion(target) {
  if (target?.kind !== 'region') return false;
  const { displayId, rect, size, rotation } = target;
  return typeof displayId === 'string' && !!displayId &&
    [0, 90, 180, 270].includes(rotation) && !!size && !!rect &&
    [size.width, size.height, rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
    rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 &&
    rect.x + rect.width <= size.width && rect.y + rect.height <= size.height;
}

function regionBounds({ displayId, size, rotation, rect }) {
  const { x, y, width, height } = rect;
  return { kind: 'region', displayId, rotation, size: { width: size.width, height: size.height }, rect: { x, y, width, height } };
}

function sameRegion(a, b) {
  return validRegion(a) && validRegion(b) && a.displayId === b.displayId && a.rotation === b.rotation &&
    a.size.width === b.size.width && a.size.height === b.size.height &&
    a.rect.x === b.rect.x && a.rect.y === b.rect.y && a.rect.width === b.rect.width && a.rect.height === b.rect.height;
}

function regionName(value) {
  if (typeof value !== 'string' || value.length > 64) return '';
  return value.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, '').trim().normalize();
}

function uniqueRegionName(value, regions, except) {
  const name = regionName(value);
  if (!name || regions.some(item => item !== except && item.name.toLowerCase() === name.toLowerCase())) {
    throw new UiError('Choose another name.');
  }
  return name;
}

function savedRegions(entries) {
  const regions = [];
  const ids = new Set(), names = new Set();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!validRegion(entry) || typeof entry.id !== 'string' || !entry.id || ids.has(entry.id)) continue;
    const name = regionName(entry.name);
    if (!name || names.has(name.toLowerCase())) continue;
    ids.add(entry.id);
    names.add(name.toLowerCase());
    regions.push({ ...regionBounds(entry), id: entry.id, name });
  }
  return regions;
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
function savedTarget(target, regions) {
  if (!target) return null;
  if (validRegion(target)) {
    // Both selectors reference the same named entry. Never change the crop to repair a stale link.
    return regions.find(item => item.id === target.id && sameRegion(item, target)) || regionBounds(target);
  }
  return { kind: target.kind === 'window' ? 'window' : 'region' };
}

function savedCaptureSources(prefs) {
  const regions = savedRegions(prefs.savedRegions);
  return {
    savedRegions: regions,
    screenshotTarget: savedTarget(prefs.screenshotTarget, regions),
    contextTarget: savedTarget(prefs.contextTarget, regions),
  };
}

module.exports = { regionDisplay, cropRegion, externalWindow, findWindow, savedCaptureSources, uniqueRegionName, regionBounds, sameRegion };
