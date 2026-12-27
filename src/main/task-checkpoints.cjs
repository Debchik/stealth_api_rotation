const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { UiError } = require('../shared/errors.cjs');

const invalid = () => new UiError('Could not restore saved tasks.');
function checkpoints(directory) {
  const file = path.join(directory, 'tasks.json');
  let writing = Promise.resolve(), blocked = false;
  const maxBytes = 32000000;
  async function load() {
    try {
      if ((await fs.stat(file)).size > maxBytes) throw invalid();
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.tasks) || saved.tasks.length > 12) throw invalid();
      const ids = new Set();
      return saved.tasks.map(row => {
        const { id, sessionId, provider, model, text, files, keys, parallel, calls, work, next, result, uncertain } = row;
        if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) || ids.has(id) ||
          ![id, sessionId, provider, model, text].every(v => typeof v === 'string' && v) ||
          text.length > 16000 || !Array.isArray(work) || work.length >= 24 || !Array.isArray(calls) ||
          !work.every(v => v && typeof v === 'object' && !Array.isArray(v)) ||
          (row.finishedCalls && (!Array.isArray(row.finishedCalls) || !row.finishedCalls.every(v => typeof v === 'string'))) ||
          !calls.every(v => typeof v === 'string') || (keys && (!Array.isArray(keys) || !keys.every(v => typeof v === 'string'))) ||
          (files && (!Array.isArray(files) || files.length > 6 || !files.every(f => typeof f?.text === 'string' && typeof f.name === 'string'))) ||
          [result, next, uncertain].some(v => v != null && typeof v !== 'string')) throw invalid();
        ids.add(id);
        return { finishedCalls: row.finishedCalls || [], id, sessionId, provider, model, text, files, keys, parallel, calls, work, next, result, uncertain,
          saved: true, step: result && Number.isInteger(row.step) ? row.step : work.length + Number(!!result), status: result ? 'done' : 'paused' };
      });
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      blocked = true;
      throw invalid();
    }
  }
  function save(tasks) {
    // Snapshot synchronously. An older asynchronous write must never resurrect
    // a task removed or cancelled while another agent is running.
    const rows = Array.from(tasks.values()).filter(t => t.saved && t.status !== 'cancelled')
      .map(({ step, finishedCalls, id, sessionId, provider, model, text, files, keys, parallel, calls, work, next, result, uncertain }) =>
        ({ step, finishedCalls, id, sessionId, provider, model, text, files, keys, parallel, calls, work, next, result, uncertain }));
    const data = JSON.stringify({ version: 1, tasks: rows });
    writing = writing.catch(() => {}).then(async () => {
      if (blocked || Buffer.byteLength(data) > maxBytes) throw invalid();
      if (!rows.length) return fs.rm(file, { force: true });
      const tmp = file + '.' + randomUUID();
      try {
        await fs.writeFile(tmp, data, { mode: 0o600, flag: 'wx' });
        await fs.rename(tmp, file);
      } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
    }).catch(() => { throw new UiError('Could not save task progress.'); });
    return writing;
  }
  return { load, save, flush: () => writing };
}

module.exports = { checkpoints };
