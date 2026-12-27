// Transcript entries have scalar fields. Keep an independent copy because
// corrections and speaker refinements can update them in place.
function sameEntry(row, before) {
  const keys = Object.keys(row);
  if (keys.length !== Object.keys(before).length) return false;
  for (const key of keys) {
    if (row[key] !== null && typeof row[key] === 'object') return false;
    if (!Object.hasOwn(before, key) || !Object.is(row[key], before[key])) return false;
  }
  return true;
}

// Only the main panel receives deltas. Snapshots, detached views, history
// and persisted records continue to carry complete, independent arrays.
function createPanelTranscript() {
  let previous, sequence = 0;
  function reset() { previous = undefined; }
  function encode(state, target) {
    const { session } = state;
    if (!session || session.transcript.length < 64) {
      reset();
      return state;
    }
    const { transcript, transcriptGroups, ...rest } = session;
    const locale = state.preferences.uiLocale;
    const same = previous && previous.id === session.id && previous.target === target && previous.locale === locale;
    const next = { id: session.id, target, locale, version: ++sequence };
    const payload = { ...state, panelVersion: next.version };
    if (!same) {
      next.rows = transcript.map(row => ({ ...row }));
      next.groups = transcriptGroups.map(row => JSON.stringify(row));
    } else {
      const patch = payload.transcriptPatch = { from: previous.version };
      payload.session = rest;
      const rows = next.rows = previous.rows;
      next.groups = previous.groups;
      let start = 0;
      while (start < transcript.length && start < rows.length && sameEntry(transcript[start], rows[start])) start++;
      if (start !== rows.length || start !== transcript.length) {
        patch.transcript = [start, transcript.slice(start)];
        rows.length = start;
        for (const row of patch.transcript[1]) rows.push({ ...row });
        // Groups are derived exclusively from the transcript. A new entry
        // can extend the last group, or change earlier groups after sorting.
        const keys = next.groups = transcriptGroups.map(row => JSON.stringify(row));
        let group = 0;
        while (group < keys.length && keys[group] === previous.groups[group]) group++;
        if (group !== previous.groups.length || group !== keys.length) {
          patch.transcriptGroups = [group, transcriptGroups.slice(group)];
        }
      }
    }
    previous = next;
    return payload;
  }
  return { encode, reset };
}

module.exports = { createPanelTranscript };
