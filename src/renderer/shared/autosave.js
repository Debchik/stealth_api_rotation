// One trailing write per editor. Edits made during a write replace the queued
// value, never the active request (which may be assigning a new record ID).
window.createArtemioAutosave = ({ status, paused, delay = 350, savedDuration = 0 } = {}) => {
  const editors = new Map();
  const commit = window.artemio.commitEdits;
  let label = '', savedTimer;
  function report(idle = '') {
    clearTimeout(savedTimer);
    label = [...editors.values()].some(entry => entry.failed) ? 'Changes not saved'
      : [...editors.keys()].some(key => paused?.(key)) ? 'Waiting to save…'
      : editors.size ? 'Saving…' : idle;
    if (label === 'Saved' && savedDuration > 0) savedTimer = setTimeout(report, savedDuration);
    status?.(label);
  }

  function schedule(key, save) {
    const entry = editors.get(key) || {};
    editors.set(key, entry);
    clearTimeout(entry.timer);
    entry.failed = false;
    entry.save = save;
    // Long stretches of typing also get a checkpoint, even without a pause.
    const now = Date.now();
    entry.deadline ??= now + 2000;
    entry.timer = setTimeout(() => void flush(key), Math.min(delay, entry.deadline - now));
    report();
  }

  function cancel(key) {
    const entry = editors.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.save = undefined;
    entry.cancelled = true;
    entry.deadline = undefined;
    entry.failed = false;
    if (!entry.running) editors.delete(key);
    report();
  }

  async function drain(key, entry) {
    while (entry.save) {
      clearTimeout(entry.timer);
      entry.deadline = undefined;
      if (paused?.(key)) {
        entry.running = undefined;
        report();
        return false;
      }
      let save = entry.save;
      entry.save = undefined;
      entry.cancelled = false;
      let ok = false;
      try {
        ok = await save() !== false;
        if (ok && commit && save !== commit) {
          // A disk retry must not run a successful create action twice.
          save = commit;
          ok = await save();
        }
      } catch {
        ok = false;
      }
      if (!ok && !entry.save && !entry.cancelled) {
        entry.failed = true;
        entry.save = save;
        entry.running = undefined;
        report();
        return false;
      }
    }
    editors.delete(key);
    report(entry.cancelled ? '' : 'Saved');
    return true;
  }

  async function flush(key) {
    if (key === undefined) {
      let ok = true;
      for (const id of editors.keys()) if (!await flush(id)) ok = false;
      return ok;
    }
    const entry = editors.get(key);
    if (!entry) return true;
    clearTimeout(entry.timer);
    // Set running before the callback can trigger a synchronous re-render.
    entry.running ??= Promise.resolve().then(() => drain(key, entry));
    return entry.running;
  }

  window.addEventListener('blur', () => void flush());
  document.addEventListener('visibilitychange', () => { if (document.hidden) void flush(); });
  window.artemio.onFlushEdits?.(() => flush());
  return {
    schedule, flush, cancel, pending: key => key === undefined ? editors.size > 0 : editors.has(key),
    refresh: () => status?.(label),
  };
};
