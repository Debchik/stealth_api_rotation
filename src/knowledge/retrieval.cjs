const { prompt } = require('../prompts/registry.cjs');
const { queryTerms } = require('./library.cjs');
const { rerank } = require('./rerank.cjs');
const { supportsFact, needsConfirmation } = require('./evidence.cjs');
const { referencedNotes } = require('./obsidian.cjs');
const RESULT_LIMIT = 5;
const RANK_OFFSET = 20;
const MIN_LOCAL_MATCHES = 2;
const REFINEMENT_INSTRUCTIONS = prompt('system/refine-search');

async function refineQuery(query, complete) {
  try {
    const text = JSON.stringify({ question: query.slice(0, 2400) });
    const output = await complete(text, REFINEMENT_INSTRUCTIONS, AbortSignal.timeout(8000));
    if (typeof output !== 'string' || output.length > 2000) return [];
    const variants = JSON.parse(output.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''));
    if (!Array.isArray(variants)) return [];
    const original = query.trim().toLowerCase();
    return Array.from(new Set(variants.filter(variant => typeof variant === 'string').map(variant => variant.trim())
      .filter(variant => variant && variant.length <= 180 && variant.toLowerCase() !== original))).slice(0, 3);
  } catch {
    return [];
  }
}

async function retrieveKnowledge(library, semantic, question, complete, profileId, guard) {
  const authorized = () => guard?.authorized?.() !== false;
  if (!authorized() || !question?.trim() || !library.documents.size) return [];
  const searchPlan = () => library.searchPlan(profileId, question, guard);
  const { documentIds, query, strict } = searchPlan();
  if (!documentIds.size) return [];
  // A background sync can move a file without replacing its chunks. Reapply
  // the original scope on changes, including while a request awaits review.
  const revision = library.revision;
  const currentIds = () => {
    if (library.revision === revision) return documentIds;
    const plan = searchPlan();
    // A vanished folder name must not turn a restricted search into an unrestricted one.
    return strict && !plan.strict ? new Set() : plan.documentIds;
  };
  if (guard?.noteLinks !== false && question.includes('[[')) {
    const resolve = () => referencedNotes(library, profileId, currentIds(), question, RESULT_LIMIT);
    const notes = resolve();
    if (notes) {
      const results = notes.map(({ name, number, text }) => ({ name, number, text }));
      if (guard && results.length) guard.current = () => {
        if (!authorized()) return false;
        const current = resolve();
        return current?.length === notes.length && current.every((chunk, i) => chunk === notes[i] && chunk.name === results[i].name);
      };
      return results;
    }
  }
  if (!queryTerms(question).length) return [];
  const listing = library.folderListing(question, documentIds, RESULT_LIMIT);
  if (listing.length) {
    if (guard) guard.current = () => {
      if (!authorized()) return false;
      const current = library.folderListing(question, currentIds(), RESULT_LIMIT);
      return current.length === listing.length && current.every((row, i) => row.text === listing[i].text && row.name === listing[i].name);
    };
    return listing;
  }
  const alternatives = [];
  const keywords = library.rank(query, documentIds, semantic && alternatives);
  const shortlist = { direct: [], centered: [] };
  const vector = semantic ? await semantic.search(query, documentIds, !keywords.length, shortlist) : [];
  if (!authorized()) return [];
  const rankings = [[keywords, 1], [vector, 1]];
  const supportingFiles = new Map();
  if (complete && !vector[0]?.sourceChunk && keywords.length < MIN_LOCAL_MATCHES && vector.length < MIN_LOCAL_MATCHES && query.trim().length >= 12) {
    const variants = await refineQuery(query, complete);
    if (!authorized()) return [];
    // A generated query alone must not disclose personal memories. A
    // manually saved note may join a matching file on a multi-term search.
    // Automatically collected memories always require the original query.
    for (const variant of variants) {
      const hits = library.rank(variant, documentIds);
      const files = hits.filter(chunk => !library.documents.get(chunk.documentId)?.memory);
      const corroborated = files.length && queryTerms(variant).length > 1;
      const documents = hits.filter(chunk => {
        const doc = library.documents.get(chunk.documentId);
        if (!doc?.memory) return !!doc;
        if (!corroborated || doc.automatic) return false;
        if (!keywords.includes(chunk) && !vector.includes(chunk)) {
          supportingFiles.set(chunk, [...(supportingFiles.get(chunk) || []), ...files]);
        }
        return true;
      });
      rankings.push([documents, 0.8 / variants.length]);
    }
  }
  // Reciprocal rank fusion combines two rankings without comparing BM25 scores to cosine similarity.
  const scores = new Map();
  for (const [ranking, weight] of rankings) {
    for (const [index, chunk] of ranking.entries()) {
      scores.set(chunk, (scores.get(chunk) || 0) + weight / (RANK_OFFSET + index + 1));
    }
  }
  const results = [], seen = new Set(), sources = [];
  const ranked = Array.from(scores.keys()).sort((a, b) => scores.get(b) - scores.get(a));
  const hits = await rerank(query, ranked, shortlist, library, semantic, alternatives);
  if (!authorized()) return [];
  const selected = currentIds();
  const currentDocument = (chunk, ids) => {
    const doc = library.documents.get(chunk.documentId);
    if (doc && doc.enabled !== false && (profileId === undefined || doc.profileId === profileId) &&
      doc.chunks[chunk.number - 1] === chunk && documentIds.has(doc.id) && ids.has(doc.id)) return doc;
  };
  const allowedDocument = (chunk, ids) => {
    // Supporting files can disappear while reranking or reviewing a request.
    const files = supportingFiles.get(chunk);
    if (!files || files.some(file => currentDocument(file, ids))) return currentDocument(chunk, ids);
  };
  for (const hit of hits) {
    const chunk = hit.sourceChunk || hit;
    const document = allowedDocument(chunk, selected);
    if (!document) continue;
    const { name, number } = chunk;
    const { text } = hit;
    // A standalone prompt in an interview guide may repeat the query verbatim.
    // Keep FAQ entries with an answer and users' explicitly saved memories.
    if (!document.memory && text.trimEnd().endsWith('?') && !/[.!。！]\s+\p{L}/u.test(text)) continue;
    if (!document.memory && !supportsFact(query, text)) continue;
    if (!document.memory && shortlist.confirmed !== chunk && needsConfirmation(query, text)) continue;
    const key = text.toLowerCase().replace(/\s+/gu, ' ').trim();
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push(chunk);
    results.push({ name, number, text, ...(document.memory && { memory: true }) });
    if (results.length === RESULT_LIMIT) break;
  }
  if (guard && results.length) guard.current = () => {
    if (!authorized()) return false;
    const ids = currentIds();
    return sources.every((chunk, i) => chunk.name === results[i].name && allowedDocument(chunk, ids));
  };
  return results;
}

module.exports = { retrieveKnowledge };
