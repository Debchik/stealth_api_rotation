const { queryTerms } = require('../knowledge/library.cjs');

// Short questions about a failure rarely name the exception. Give the
// multilingual model the actual diagnostic before the surrounding UI text.
const diagnostic = /error\b|exception\b|traceback|failed\b|failure\b|fatal\b|panic:|access denied|refused\b|ошибк|исключени|сбой|не удалось/iu;
const failureQuestion = /ошибк|исключени|упал|пада[ею]|сломал|сбой|не работа|не запуска|error\b|exception\b|\b(?:bug|crash|fail|broken|doesn't work)/iu;

function documentFor(text) {
  const lines = text.slice(0,6000).split(/\n+/).map(line => line.trim()).filter(Boolean);
  const alerts = lines.filter(line => diagnostic.test(line));
  const ordered = [...alerts, ...lines.filter(line => !diagnostic.test(line))].join('\n');
  // Include the bottom of long terminals and editors, where new output appears.
  const summary = ordered.length <= 900 ? ordered : ordered.slice(0,530) + '\n' + ordered.slice(-369);
  const terms = queryTerms(ordered);
  if (!terms.length) return;
  return { summary, terms:' ' + terms.join(' ') + ' ', diagnostic:alerts.length > 0 };
}

function dot(a,b) {
  if (!a || !b || a.length !== b.length) return 0;
  let similarity = 0;
  for (let i=0; i<a.length; i++) similarity += a[i]*b[i];
  return similarity;
}

// Score each distinct text only once per monitor, using its latest occurrence
// at or before the question. A repeated desktop must not crowd out a brief error.
function bestFrame(buffers, at, query, vector) {
  const terms = queryTerms(query);
  if (!terms.length) return;
  const wantsError = failureQuestion.test(query);
  const rows = [];
  for (const buffer of buffers.values()) {
    const seen = new Set();
    for (let i = buffer.frames.length - 1; i >= 0; i--) {
      const frame = buffer.frames[i];
      if (frame.at > at) continue;
      const doc = frame.search.doc;
      if (!doc || seen.has(doc.terms)) continue;
      seen.add(doc.terms);
      const similarity = dot(vector, doc.vector);
      const hits = terms.filter(word => doc.terms.includes(' ' + word + ' '));
      const lexical = hits.length / terms.length;
      const error = wantsError && doc.diagnostic;
      const strong = error || hits.length >= 2 || (lexical >= 0.5 && hits.some(w => w.length >= 3 || /\d/u.test(w)));
      const score = (error ? 0.16 : 0) + lexical * 0.15 + Math.max(0, similarity - 0.76);
      rows.push({buffer,frame,score,similarity,strong});
    }
  }
  rows.sort((a,b) => b.score - a.score || b.frame.at - a.frame.at);
  const [best] = rows;
  if (!best) return;
  // E5 gives even unrelated passages a high baseline. With no corroborating
  // words, require a clear lead over other texts or a high absolute score.
  const runner = rows.find(row => row.frame.search.doc.terms !== best.frame.search.doc.terms);
  if (best.strong || best.similarity >= 0.87 ||
      (best.similarity >= 0.82 && runner && best.score - runner.score >= 0.025)) return best;
}

// No separate frame queue or persistent vector store. Unprocessed work lives
// in the ring itself and disappears on eviction. Work across displays in
// rotation, preferring recent scenes and both sides of a window switch.
function createScreenSearch(buffers, reader, index, changed) {
  let timer, closed, reading, embedding, lastDisplay, unavailable;
  let retryAt = 0;
  function next() {
    const screens = [...buffers.values()];
    const start = screens.indexOf(lastDisplay) + 1;
    for (let i=0; i<screens.length; i++) {
      const screen = screens[(start+i) % screens.length];
      let candidate, priority = -1;
      for (let j=screen.frames.length-1; j>=0; j--) {
        const f = screen.frames[j];
        if (f.search.read) continue;
        const rank = f.scene || screen.frames[j+1]?.scene ? 3 : f.content || f.change ? 2 : 1;
        if (rank > priority) { candidate = f; priority = rank; }
        if (priority === 3) break;
      }
      if (candidate) {
        lastDisplay = screen;
        return candidate;
      }
    }
  }

  function embedNext() {
    if (closed || !index || embedding || Date.now() < retryAt) return;
    let doc;
    for (const buffer of buffers.values()) {
      doc = buffer.frames.findLast(f => f.search.doc && !f.search.doc.vector)?.search.doc;
      if (doc) break;
    }
    if (!doc) return;
    embedding = true;
    index.embed([doc.summary]).then(vector => {
      if (!closed) doc.vector = vector;
    }).catch(() => {
      if (closed) return;
      retryAt = Date.now()+60000;
      changed();
    }).finally(() => {
      embedding = false;
      embedNext();
    });
  }

  async function readNext() {
    timer = undefined;
    if (closed) return;
    const frame = next();
    if (!frame) return;
    const buffer = lastDisplay;
    const slot = frame.search;
    slot.read = reading = true;
    let text;
    try { text = await reader.read(frame.jpeg); } catch { /* retain time-based selection */ }
    reading = false;
    if (closed) return;
    if (typeof text !== 'string') {
      slot.read = false;
      unavailable = reader.unavailable;
      changed();
      timer = setTimeout(readNext, 30000).unref();
      return;
    }
    if (unavailable) { unavailable = undefined; changed(); }
    if (buffer.frames.some(f => f.search === slot)) {
      const doc = documentFor(text);
      if (doc) {
        const duplicate = buffer.frames.findLast(f => f.search.doc?.terms === doc.terms);
        slot.doc = duplicate?.search.doc || doc;
        embedNext();
      }
    }
    timer = setTimeout(readNext, 200).unref();
  }

  function schedule() {
    if (!closed && !reading && !timer) void readNext();
    if (retryAt && Date.now() >= retryAt) {
      retryAt = 0;
      changed();
      embedNext();
    }
  }

  async function find(query, at) {
    if (closed || !query || !queryTerms(query).length) return;
    let vector, deadline;
    if (index && !retryAt && [...buffers.values()].some(b => b.frames.some(f => f.search.doc?.vector))) {
      try {
        vector = await Promise.race([
          index.embed([query.slice(-900)], true),
          new Promise(resolve => { deadline = setTimeout(resolve, 300); }),
        ]);
      } catch { /* offline keyword search */ }
      finally { clearTimeout(deadline); }
    }
    if (!closed) return bestFrame(buffers, at, query, vector);
  }

  function close() {
    closed = true;
    lastDisplay = undefined;
    clearTimeout(timer);
    reader.close();
  }

  return { schedule, find, close, status:() => unavailable || (retryAt || !index ? 'keywords' :
    index.status === 'downloading' ? 'downloading' : undefined) };
}

module.exports = { createScreenSearch, bestFrame, documentFor };
