const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { UiError } = require('../shared/errors.cjs');
const { normalizeCustomThemes } = require('../shared/themes.js');
const { importCustomThemes } = require('./transfer-format.cjs');

const FORMAT = 'artemio-themes';
const VERSION = 1;
const LIMIT = 1024 * 1024;
const INVALID_FILE = 'Invalid Artёmio theme file. Choose a JSON file exported from Appearance.';
const FIELDS = ['name', 'base', 'bg', 'panel', 'ink', 'accent'];

function check(valid) {
  if (!valid) throw new UiError(INVALID_FILE);
}

function hasFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

function checkSize(bytes) {
  if (bytes > LIMIT) throw new UiError('This theme file is too large.');
}

function suggestedName(themes) {
  if (themes.length === 1) {
    const slug = themes[0].name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    if (slug) return 'artemio-' + slug + '.json';
  }
  return 'artemio-themes.json';
}

function select(themes, ids) {
  check(Array.isArray(ids) && ids.length > 0 && ids.length <= themes.length);
  const selected = new Set(ids);
  const result = themes.filter(item => selected.has(item.id));
  check(result.length === ids.length);
  return result;
}

async function readThemes(file) {
  const stat = await fs.lstat(file);
  check(stat.isFile());
  checkSize(stat.size);
  const bytes = await fs.readFile(file);
  checkSize(bytes.length);
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new UiError(INVALID_FILE); }
  check(hasFields(data, ['format', 'version', 'themes']) && data.format === FORMAT && data.version === VERSION);
  check(Array.isArray(data.themes) && data.themes.length && data.themes.every(row => hasFields(row, FIELDS)));
  const themes = normalizeCustomThemes(data.themes.map(row => ({ ...row, id: 'custom-' + randomUUID() })));
  // A malformed entry or duplicate name invalidates the entire file.
  check(themes.length === data.themes.length);
  return themes;
}

function createThemeTransfer(parts, { dialog, filters, writeExport }) {
  const settings = parts.settings.state;
  let pending;

  async function exportFile(payload) {
    check(hasFields(payload, ['ids']));
    const themes = select(settings.preferences.customThemes, payload.ids).map(item =>
      Object.fromEntries(FIELDS.map(key => [key, item[key]])));
    const text = JSON.stringify({ format: FORMAT, version: VERSION, themes }, null, 2);
    checkSize(Buffer.byteLength(text));
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(parts.windows.dialogParent(), {
        title: parts.presentation.ui('Export themes'), defaultPath: suggestedName(themes), filters,
      });
      if (canceled || !filePath) return false;
      await writeExport(filePath, text);
      return true;
    } catch (error) {
      if (error instanceof UiError) throw error;
      throw new UiError('Could not save themes.');
    }
  }

  async function preview() {
    pending = undefined;
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(parts.windows.dialogParent(), {
        title: parts.presentation.ui('Import themes'), properties: ['openFile'], filters,
      });
      if (canceled || !filePaths?.length) return null;
      const customThemes = await readThemes(filePaths[0]);
      const themes = [];
      importCustomThemes({ customThemes }, settings.preferences.customThemes, (item, target, existing) => {
        const row = { ...item };
        if (existing) row.existing = true;
        if (target.name !== item.name) row.targetName = target.name;
        themes.push(row);
      });
      pending = { token: randomUUID(), customThemes };
      return { token: pending.token, themes };
    } catch (error) {
      if (error instanceof UiError) throw error;
      throw new UiError('Could not open the theme file.');
    }
  }

  async function importFile(payload) {
    if (!pending || payload?.token !== pending.token) throw new UiError('Choose the JSON file again.');
    check(hasFields(payload, ['token', 'ids']));
    const selected = new Set(select(pending.customThemes, payload.ids));
    const previous = settings.preferences.customThemes;
    const next = [...previous];
    // Reserve all names from the preview before taking a subset. That keeps
    // conflict suffixes stable without trusting names supplied by the UI.
    importCustomThemes({ customThemes: pending.customThemes }, previous, (item, target, existing) => {
      if (!existing && selected.has(item)) next.push({ ...target, id: 'custom-' + randomUUID() });
    });
    const added = next.length - previous.length;
    if (added) {
      if (parts.persistence.state.readOnly) throw new UiError('Could not save themes.');
      settings.preferences.customThemes = next;
      try {
        if (!await parts.persistence.flush()) throw new UiError('Could not save themes.');
      } catch {
        if (settings.preferences.customThemes === next) settings.preferences.customThemes = previous;
        parts.presentation.update();
        throw new UiError('Could not save themes.');
      }
      parts.presentation.update();
    }
    pending = undefined;
    return { added, skipped: selected.size - added, snapshot: parts.presentation.snapshot() };
  }

  function cancel(token) {
    if (pending?.token === token) pending = undefined;
  }

  return { exportFile, preview, importFile, cancel };
}

module.exports = { createThemeTransfer };
