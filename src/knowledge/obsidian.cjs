const { relativeName } = require('./folders.cjs');
const { queryTerms, overlap } = require('./library.cjs');

const noteName = value => value.trim().normalize('NFC').toLowerCase().replace(/\.md$/u, '');

// Do not send meeting file identifiers and edit checksums to the model.
function noteText(text) {
  return text.replace(/^<!-- (?:artemio:[a-f0-9]{24}:[a-f0-9]{24}|\/artemio(?:-tasks)?) -->\r?\n?/gmu, '');
}

// Resolve typed wikilinks against the index only. Paths in the question and
// links inside notes must never become filesystem reads or recursive includes.
function referencedNotes(library, profileId, ids, question, limit) {
  const targets = new Map();
  const topic = question.replace(/\[\[([^[\]\n]+)\]\]/gu, (_, link) => {
    const [target, heading] = link.split('|', 1)[0].split('#', 2);
    const key = noteName(target);
    // Artёmio's own meeting notes use [[T1]] for transcript citations.
    if (key && !/^T\d+$/u.test(link) && targets.size < limit) targets.set(key, heading);
    return ' ';
  });
  if (!targets.size) return;

  const matches = new Map();
  let hasVault = false;
  for (const doc of library.documents.values()) {
    if (!doc.obsidian || (profileId !== undefined && doc.profileId !== profileId)) continue;
    hasVault = true;
    for (const key of new Set([doc.name, relativeName(doc), doc.folderPath + '/' + doc.name].map(noteName))) {
      if (!targets.has(key)) continue;
      // Do not guess which note was meant, even if one of the duplicates is unchecked.
      matches.set(key, matches.has(key) ? null : doc);
    }
  }
  if (!hasVault) return;

  const results = [];
  const seen = new Set();
  for (const [key, heading] of targets) {
    const doc = matches.get(key);
    if (!doc || !ids.has(doc.id) || seen.has(doc.id)) continue;
    seen.add(doc.id);
    const words = queryTerms(topic + ' ' + (heading || ''));
    let best, score = -1;
    for (const chunk of doc.chunks) {
      const value = overlap(chunk, words);
      if (value > score) {
        best = chunk;
        score = value;
      }
    }
    if (best) results.push(best);
  }
  return results;
}

module.exports = { referencedNotes, noteText };
