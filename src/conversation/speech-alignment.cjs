// Fixed equivalents only. Never jump ahead to a word elsewhere in a sentence:
// a skipped word might be a negation, a quantity or a condition.
const groups = [
  ['в среднем', 'в типичном случае'],
  ['в худшем случае', 'в худшем варианте', 'при худшем раскладе'],
  ['в лучшем случае', 'в лучшем варианте', 'при лучшем раскладе'],
  ['другими словами', 'иными словами', 'иначе говоря'],
  ['проще говоря', 'говоря проще', 'если сказать проще'],
  ['например', 'к примеру'],
  ['это значит', 'это означает'],
  ['во первых', 'первым делом', 'в первую очередь'],
  ['потому что', 'так как', 'поскольку'],
  ['таким образом', 'следовательно', 'из этого следует'],
  ['on average', 'in the average case', 'in a typical case', 'in the typical case'],
  ['in other words', 'to put it another way'],
  ['for example', 'for instance'],
  ['put simply', 'to put it simply', 'in simple terms'],
  ['this means', 'that means'],
  ['as a result', 'consequently'],
].map(group => group.map(form => form.split(' ')));

const equivalents = new Map();
for (const group of groups) {
  for (const [first] of group) {
    if (!equivalents.has(first)) equivalents.set(first, new Set());
    equivalents.get(first).add(group);
  }
}

function matches(words, at, form) {
  return form.every((word, i) => words[at + i] === word);
}

// Match both sides from the current cursor. Do not advance it while the
// recognizer has only the start of an alternative ("в типич...").
function paraphrase(generated, at, added, from, partial) {
  const candidates = equivalents.get(generated[at]);
  if (!candidates) return;
  for (const group of candidates) {
    const expected = group.find(form => matches(generated, at, form));
    if (!expected || matches(added, from, expected)) continue;
    if (/^[+−-]?\d/u.test(generated[at + expected.length])) continue;
    let pending = false;
    for (const form of group) {
      if (form === expected) continue;
      if (matches(added, from, form)) return { skip: expected.length, heard: form.length };
      const last = added.length - from - 1;
      if (partial && last < form.length && form[last].startsWith(added.at(-1)) &&
          form.slice(0, last).every((word, i) => word === added[from + i])) pending = true;
    }
    if (pending) return { skip: 0, heard: 0 };
  }
}

// A number, its sign, fractional part and common unit occupy a single
// position in both the ASR and generated streams. Keep source offsets for
// rendering so that the reader always sees the model's original notation.
const SIGN = /(?:(?:минус|плюс|minus|plus)\s+|[+−-]\s*)?/u;
const UNIT = /°(?:\s*[CFС])?|[%‰]|(?:[кмс]?м|[kcm]?m)(?:\/[счsh][²³]?|[²³])?|[км]?г|[km]?g|мс|ms|с(?=$|[.,!])|s|ч|мин|м?л|m?l|[мкг]?гц|[kmg]?hz|к?вт|k?w/u;
const QUANTITY = String.raw`(?<![\p{L}\p{N}])${SIGN.source}\d+(?:[.,]\d+)?(?:\s*(?:${UNIT.source})(?![\p{L}\p{M}\p{N}]))?`;
const TOKEN = new RegExp(String.raw`${QUANTITY}|[\p{L}\p{M}\p{N}]+`, 'giu');

function tokens(text) {
  return [...text.matchAll(TOKEN)];
}

function words(text) {
  return tokens(text).map(([raw]) => {
    const word = raw.toLowerCase().replaceAll('ё', 'е');
    if (!/\d/u.test(word)) return word;
    return word.replace(/^(?:минус\s|minus\s|−)/u, '-').replace(/^(?:плюс\s|plus\s)/u, '+')
      .replace(/\s+/gu, '').replace(',', '.').replace('°с', '°c');
  });
}

function partialQuantity(expected, word, partial) {
  if (word === expected || !/^[+-]?\d/u.test(expected)) return false;
  const names = expected.startsWith('+') ? ['плюс', 'plus'] : expected.startsWith('-') ? ['минус', 'minus'] : [];
  if (names.some(name => name === word || (partial && name.startsWith(word)))) return true;
  return expected.startsWith(word) && (partial || !/^\d/u.test(expected.slice(word.length)));
}

module.exports = { tokens, words, paraphrase, partialQuantity };
