const { prompt } = require('../prompts/registry.cjs');
const { queryTerms } = require('./library.cjs');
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

async function retrieveKnowledge(library, semantic, query, complete, profileId) {
  if (!query?.trim() || !library.documents.size || !queryTerms(query).length) return [];
  const documentIds = library.searchableIds(profileId);
  if (!documentIds.size) return [];
  const keywords = library.rank(query, documentIds);
  const vector = semantic ? await semantic.search(query, documentIds) : [];
  const rankings = [[keywords, 1], [vector, 1]];
  if (complete && keywords.length < MIN_LOCAL_MATCHES && vector.length < MIN_LOCAL_MATCHES && query.trim().length >= 12) {
    const variants = await refineQuery(query, complete);
    // A provider's suggested search terms alone must not disclose a personal note.
    for (const variant of variants) {
      const documents = library.rank(variant, documentIds).filter(chunk => !library.documents.get(chunk.documentId)?.memory);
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
  const results = [], seen = new Set();
  for (const chunk of Array.from(scores.keys()).sort((a, b) => scores.get(b) - scores.get(a))) {
    const document = library.documents.get(chunk.documentId);
    if (!document || document.enabled === false || document.chunks[chunk.number - 1] !== chunk || !documentIds.has(document.id)) continue;
    const { name, number, text } = chunk;
    const key = text.toLowerCase().replace(/\s+/gu, ' ').trim();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ name, number, text, ...(document.memory && { memory: true }) });
    if (results.length === RESULT_LIMIT) break;
  }
  return results;
}

module.exports = { retrieveKnowledge };
