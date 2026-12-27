const { setImmediate: yieldToApp } = require('node:timers/promises');
const { DIMENSIONS, vectorKey } = require('../knowledge/vector-format.cjs');
const { fields, excerpt, searchMeetings } = require('../conversation/meeting-search.cjs');
const { transcriptKey } = require('../conversation/transcript-groups.cjs');

function* passages(chat, ui) {
  for (const [source, value, entry] of fields(chat, ui, true)) {
    if (!value?.trim() || (source === 'title' && chat.title === 'New conversation')) continue;
    for (let start = 0; start < value.length; start += 540) {
      const text = value.slice(start, start + 640).trim();
      if (text) yield { source, entry, text, digest: vectorKey([text]) };
      if (start + 640 >= value.length) break;
    }
  }
}

// The E5 worker is shared with Materials, but the queue and vectors belong
// exclusively to local history. A search never waits for the queue to drain.
function createHistoryMeaning(parts) {
  const { historyStore } = parts.persistence;
  const pending = new Set();
  let active, running, timer, locale, retryAt = 0;
  let generation = 0, lastQuery;
  const stopped = () => !active || parts.lifecycle.state.quitting;
  const model = () => parts.materials.state.semanticIndex;

  async function indexChat(chat) {
    const { id } = chat;
    const texts = new Map();
    let last = performance.now();
    for (const { digest, text } of passages(chat, parts.presentation.ui)) {
      texts.set(digest, text);
      if (performance.now() - last > 8) {
        await yieldToApp();
        if (stopped()) return;
        last = performance.now();
      }
    }
    const missing = await historyStore.prepareVectors(id, [...texts.keys()]);
    // E5 pads a batch to its longest input. Keep short utterances together.
    missing.sort((a, b) => texts.get(a).length - texts.get(b).length);
    for (let offset = 0; offset < missing.length; offset += 8) {
      if (stopped() || parts.sessions.sessionById(id) !== chat) return;
      const keys = missing.slice(offset, offset + 8);
      const values = await model().embed(keys.map(key => texts.get(key)));
      if (stopped()) return;
      await historyStore.saveVectors(id, keys, values);
    }
  }

  async function drain() {
    while (pending.size && !stopped()) {
      const id = pending.values().next().value;
      pending.delete(id);
      const chat = parts.sessions.sessionById(id);
      if (!chat || chat.incognito) continue;
      try {
        await indexChat(chat);
        retryAt = 0;
      } catch {
        if (stopped()) return;
        pending.add(id);
        retryAt = Date.now() + 30000;
        break;
      }
    }
  }

  function schedule(delay) {
    if (stopped() || running || timer || !pending.size) return;
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, Math.max(delay, retryAt - Date.now())).unref();
  }

  function run() {
    if (running) return running;
    clearTimeout(timer);
    timer = undefined;
    running = drain().finally(() => {
      running = undefined;
      lastQuery = undefined;
      schedule(0);
    });
    return running;
  }

  function refresh(ids) {
    if (stopped()) return;
    const nextLocale = parts.settings.state.preferences.uiLocale;
    if (!ids || locale !== nextLocale) {
      locale = nextLocale;
      for (const chat of parts.sessions.state.sessions) {
        if (!chat.incognito) pending.add(chat.id);
      }
    } else {
      for (const id of ids) pending.add(id);
    }
    // Coalesce autosaves while a message is streaming or a note is edited.
    schedule(750);
  }

  function start() {
    if (parts.persistence.state.readOnly || parts.lifecycle.state.quitting) return;
    active = true;
    refresh();
    return run();
  }

  function cancel() {
    generation++;
    lastQuery = undefined;
  }
  function stop() {
    active = false;
    cancel();
    clearTimeout(timer);
    timer = undefined;
    pending.clear();
  }

  async function search(chats, query, current) {
    const token = ++generation;
    const valid = () => generation === token && !parts.lifecycle.state.quitting;
    const { ui } = parts.presentation;
    const exact = searchMeetings(chats, query, ui, true);
    const found = new Set(exact.map(row => row.id));
    const remaining = chats.filter(chat => !found.has(chat.id));
    if (!remaining.length) return { hits: exact };
    let ranked = [], unavailable = false, indexing = false;
    try {
      if (retryAt > Date.now() || !model()) return { hits: exact, unavailable: true };
      if (model().status === 'downloading') return { hits: exact, indexing: true };
      const vector = lastQuery?.query === query ? lastQuery.vector : await model().embed([query.slice(0, 2048)], true);
      if (!valid()) return { hits: [] };
      if (vector.length !== DIMENSIONS || !vector.every(Number.isFinite)) throw new Error('Invalid embedding');
      // Sample before the read so a final concurrent commit still gets a refresh.
      indexing = !!(running || pending.size);
      lastQuery = indexing ? { query, vector } : undefined;
      ranked = await historyStore.nearestVectors(remaining.map(chat => chat.id), vector);
    } catch { unavailable = true; }
    if (!valid()) return { hits: [] };
    const present = current();
    const allowed = new Map(chats.filter(chat => present.has(chat)).map(chat => [chat.id, chat]));
    const hits = exact.filter(row => allowed.has(row.id));
    ranked.sort((a, b) => b.similarity - a.similarity);
    let threshold = 0.8;
    for (const { id, digest, similarity } of ranked) {
      if (similarity < threshold) break;
      const chat = allowed.get(id);
      if (!chat) continue;
      // Resolve against live content. A just-edited note or transcript must
      // never show an obsolete excerpt or jump to the wrong utterance.
      for (const row of passages(chat, ui)) {
        if (row.digest !== digest) continue;
        const { source, entry, text } = row;
        const hit = { id, source, snippet: excerpt(text, 0), similarity };
        if (source === 'speech') hit.transcriptEntry = transcriptKey(entry);
        if (source === 'noteFile') hit.noteIndex = entry;
        hits.push(hit);
        threshold = Math.max(threshold, similarity - 0.025);
        break;
      }
    }
    return { hits, unavailable, indexing: indexing && !unavailable };
  }

  return { start, refresh, stop, search, cancel };
}

module.exports = { createHistoryMeaning };
