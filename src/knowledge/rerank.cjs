const { queryTerms, overlap } = require('./library.cjs');
const { supportsFact, requestedQuantity } = require('./evidence.cjs');

// Bound CPU work per turn. Allow a few keyword proposals alongside the
// nearest embedding matches and verify only three passages at finer scale.
const LIMIT = 22;
const COMPARISON = /отлич|разниц|сравни|compar|differ/iu;
const EXCEPTION = /(?:помимо|кроме|besides|apart from)\s+\S+/iu;
const FILLERS = new Set(['перед', 'посл', 'нужн', 'тогд', 'стоит', 'узнат', 'перв', 'втор', 'трет', 'известн']);

// A common prefix can corroborate an inflection or a related word in a
// passage already selected by the language model. Never search by prefix alone.
function related(chunk, words) {
  const stems = [...chunk.frequencies.keys()];
  return words.filter(word => word.length >= 7 && !chunk.frequencies.has(word) &&
    stems.some(stem => stem.startsWith(word.slice(0, 7)))).length;
}

// Do not let questions in a worksheet rank as answers. Keep surrounding
// statements, including answers that follow an FAQ heading.
function statements(text) {
  return text.replace(/\s+/gu, ' ').split(/(?<=[.!?])\s+/u)
    .filter(sentence => !sentence.endsWith('?')).join(' ');
}

function identifiers(query) {
  const names = /[а-яё]/iu.test(query) ? query.match(/\b[A-Z][a-z]{3,}\b/gu) || [] : [];
  return [...new Set([...names, ...query.match(/\b(?:[A-Z]{2,}[A-Z0-9]*|[A-Za-z]+\d+[A-Za-z]*|[A-Z][a-z]+[A-Z][a-z]*|[a-zA-Z]+-[a-zA-Z]+)\b/gu) || []])];
}

function excerpts(text) {
  const parts = [];
  let current = '', last = '';
  for (const sentence of text.replace(/\s+/gu, ' ').split(/(?<=[.!?]) (?=\p{Lu}|\d)/u)) {
    if (current.length > 170 && current.length + sentence.length > 525) {
      parts.push(current);
      current = last.length <= 165 ? last : '';
    }
    current = (current + ' ' + sentence).trim();
    last = sentence;
  }
  if (current) parts.push(current);
  return parts;
}

// Verify the strongest candidates again on local passages. In long chunks
// the subject and a requested number can belong to unrelated examples.
async function focus(query, rows, semantic, deadline) {
  const parts = rows.flatMap(row => excerpts(row.chunk.text).map(text => ({ row, text })));
  const until = Math.min(deadline, Date.now() + 2000);
  const scores = await semantic.scorePairs(query, parts.map(p => statements(p.text)), until);
  if (!scores || scores.length !== parts.length || !scores.every(Number.isFinite)) return;
  for (const [i, { row, text }] of parts.entries()) {
    if (scores[i] <= (row.local ?? -Infinity) || !supportsFact(query, text)) continue;
    row.local = scores[i];
    row.excerpt = text;
  }
}

function candidatesFor(ranked, shortlist, documents, alternatives) {
  const sources = [...new Set([...ranked.slice(0, 6).map(hit => hit.sourceChunk || hit), ...alternatives, ...shortlist])];
  return sources.filter(chunk => {
    const doc = documents.get(chunk.documentId);
    return doc && !doc.memory && doc.enabled !== false && doc.chunks[chunk.number - 1] === chunk;
  }).slice(0, LIMIT);
}

function assess(query, words, markers, chunk, text, raw) {
  const lower = text.toLowerCase();
  const matches = overlap(chunk, words);
  const similar = related(chunk, words);
  const named = markers.filter(word => lower.includes(word)).length;
  let bonus = named + Math.min(matches + similar, 5) * 0.3;
  // A version or model identifier distinguishes the value from a reference
  // to the field. In comparisons prefer an explanation of each term to a list.
  if (/какая модель|какую модель|какой версии|which (?:model|version)/iu.test(query) && /[A-Za-z]{2,}[- ]?\d/u.test(text)) bonus += 2;
  if (markers.length === 2 && named === 2 && COMPARISON.test(query)) {
    const distance = Math.abs(lower.indexOf(markers[0]) - lower.indexOf(markers[1]));
    if (distance > 25 && distance < 450) bonus += 3;
  }
  return { chunk, matches, similar, named, raw, score: raw + bonus };
}

async function rerank(query, ranked, shortlist, library, semantic, alternatives = []) {
  const { direct, centered } = shortlist;
  if (!direct.length || !semantic?.scorePairs) return ranked;
  const memory = hit => library.documents.get(hit.documentId)?.memory;
  const memories = ranked.filter(memory);
  const documents = candidatesFor(ranked, [...direct, ...centered], library.documents, alternatives)
    .filter(chunk => supportsFact(query, chunk.text));
  if (!documents.length) return memories;
  const texts = documents.map(chunk => statements(chunk.text));
  // Share the original four seconds across both passes. Long candidate
  // lists can take more than half, but reserve a second for the excerpts.
  const deadline = Date.now() + 4000;
  const scores = await semantic.scorePairs(query, texts, deadline - 1000);
  if (!scores || scores.length !== documents.length || !scores.every(Number.isFinite)) return ranked;

  const words = queryTerms(query).filter(word => !FILLERS.has(word));
  const markers = identifiers(query).map(word => word.toLowerCase());
  const previous = new Map(ranked.map(hit => [hit.sourceChunk || hit, hit]));
  const rows = documents.map((chunk, i) => assess(query, words, markers, chunk, texts[i], scores[i]));
  const focused = !previous.size && words.length >= 5;
  for (const row of rows) {
    // When the question contains several concepts, avoid promoting a
    // document on one generic match alone, even with a high model score.
    if (focused && row.matches < 2 && !row.similar && !row.named && row.raw < 1) row.score -= 3;
  }
  rows.sort((a, b) => b.score - a.score);
  const verify = rows.slice(0, 3);
  await focus(query, verify, semantic, deadline);
  const nearest = centered.slice(0, 3);
  for (const row of verify) {
    if (row.local !== undefined) row.score += 0.5 * (row.local - row.raw);
    // With weak pair scores, agreement between the original ranking and
    // profile-adjusted neighbours can break a tie with an incidental mention.
    const corroborated = row.raw < 0 && row.local < 0 && ranked[0] === row.chunk && nearest.includes(row.chunk);
    if (direct[0] === row.chunk || corroborated) row.score += 0.5;
    if (ranked[0] === row.chunk) row.score += 0.5;
  }
  verify.sort((a, b) => b.score - a.score);
  const best = verify[0];
  const known = previous.get(best.chunk);
  const gap = best.score - (verify[1]?.score ?? best.score);
  const translated = /[a-z]/iu.test(query) && !/[а-яё]/iu.test(query) && /[а-яё]/iu.test(best.chunk.text);
  const evidence = best.matches + best.similar;
  const confidence = Math.max(best.raw, best.local ?? -Infinity);
  const strong = best.raw >= 2 || (best.local >= 1 && evidence >= 2) || (best.raw >= 0 && (evidence >= 2 || translated || best.named));
  const first = centered[0] === best.chunk;
  const nearby = nearest.includes(best.chunk);
  const quantity = requestedQuantity(query);
  // A unique matching quantity can sit just outside the nearest results.
  // Require a shared subject in the same sentence, beyond the value and unit.
  const onlyQuantity = rows.length === 1 && centered.includes(best.chunk);
  const explicit = quantity && (nearby || onlyQuantity) && best.excerpt?.split(/(?<=[.!?])\s+/u).some(sentence =>
    quantity.test(sentence) && queryTerms(sentence.replace(quantity, ' ')).some(term => words.includes(term)));
  // These are logits from the pinned cross-encoder, not probabilities.
  // Near misses need independent support from position among neighbours,
  // matching concepts, or a clear lead over competing passages.
  const supported = strong || explicit ||
    (best.raw >= -2.6 && evidence >= 2 && (first || best.named || best.similar)) ||
    (best.raw >= -3.5 && (best.similar || evidence >= 3) && gap >= 1.8) ||
    (nearby && best.similar && confidence >= -3 && best.raw >= -5) ||
    (focused && alternatives.includes(best.chunk) && evidence >= 2 && confidence >= -2.6 && (evidence >= 3 || rows.some(row => row.raw >= 0)));
  if (markers.length === 2 && COMPARISON.test(query) && best.named < 2) return memories;
  // A mention of the excluded example cannot answer a request for alternatives.
  if (EXCEPTION.test(query)) {
    const alternativesOnly = queryTerms(query.replace(EXCEPTION, '')).filter(word => !FILLERS.has(word));
    if (overlap(best.chunk, alternativesOnly) + related(best.chunk, alternativesOnly) <= best.named) return memories;
  }
  if (markers.length && words.length >= 3 && evidence <= best.named && confidence < 1) return memories;
  if (markers.length && !supported && !known && confidence < -1) return memories;
  const fallback = ranked.find(item => !memory(item));
  let result = known || (supported ? best.chunk : fallback);
  if (!result || (markers.length && !best.named && !known) || !supportsFact(query, result.text)) return memories;
  if (!supported && confidence < -3 && words.length >= 5 && !fallback?.sourceChunk && best.matches < words.length) return memories;
  // Only shorten a source if the excerpt scores as well as the entire
  // passage. Keep the original chunk identity for the final profile check.
  if (result === best.chunk && best.local >= 1 && best.local >= best.raw && best.excerpt.length < result.text.length &&
      (!COMPARISON.test(query) || markers.every(marker => best.excerpt.toLowerCase().includes(marker)))) {
    result = { sourceChunk: result, text: best.excerpt };
  }
  return ranked[0] && memory(ranked[0]) ? [...memories, result] : [result, ...memories];
}

module.exports = { rerank };
