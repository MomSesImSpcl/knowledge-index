// BM25 ranking over token lists. Deterministic, no model download. Adapted from Unity-Performance's
// tools/helper-index/src/bm25.js (same tokenizer, so identifiers split the same way in both tools).
// shortcut: lexical only, so synonyms ("clamp" vs "limit") miss; add embeddings only if measured recall is poor.

/** Words too common to rank on. */
const STOP = new Set(['the', 'an', 'of', 'and', 'or', 'is', 'are', 'be', 'this', 'that', 'for', 'in', 'on', 'with', 'by', 'it', 'as', 'at', 'to', 'do', 'how']);

/** One pass: acronyms (`HTTP` in `HTTPClient`), capitalized or lower-case words, digit runs. */
const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g;

/** BM25 term-frequency saturation. */
const K1 = 1.2;

/** BM25 length normalization. */
const B = 0.75;

/**
 * Splits a text into lower-case word tokens: identifiers are split on camelCase, digits and punctuation, stop words
 * and single letters are dropped, plurals are lightly stemmed.
 * @param {string} text The text to split.
 * @returns {string[]} The tokens in text order.
 */
function tokenize(text) {
  const out = [];
  for (const part of String(text).match(WORD) ?? []) {
    let t = part.toLowerCase();
    if (STOP.has(t) || (t.length === 1 && !(t >= '0' && t <= '9'))) continue;
    if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
    out.push(t);
  }
  return out;
}

/** BM25 ranking over packed parts, as if their records were one list. */
class Bm25 {
  /**
   * Takes over the parts; reads nothing yet.
   * @param {import('./store').Part[]} parts The parts.
   */
  constructor(parts) {
    /** @type {import('./store').Part[]} The parts. */
    this.parts = parts;
    /** @type {number} The number of records. */
    this.size = parts.reduce((n, p) => n + p.size, 0);
    /** @type {number} The average record length in tokens. */
    this.avgLength = parts.reduce((n, p) => n + p.total, 0) / Math.max(1, this.size) || 1;
  }

  /**
   * Scores every record that shares at least one token with the query.
   * @param {string[]} queryTokens The query, as {@link tokenize} returns it; duplicates count once.
   * @returns {Array<{part: number, i: number, score: number}>} The records by part and index, in that order.
   */
  scores(queryTokens) {
    const tokens = [...new Set(queryTokens)];
    const idfs = tokens.map(t => this.idf(t));
    return this.parts.flatMap((p, part) => {
      const sums = new Map();
      tokens.forEach((t, n) => {
        const list = p.postings(t);
        for (let j = 0; j < list.length; j += 2) {
          sums.set(list[j], (sums.get(list[j]) ?? 0) + idfs[n] * this.saturation(list[j + 1], p.lengths[list[j]]));
        }
      });
      return [...sums].sort((a, b) => a[0] - b[0]).map(([i, score]) => ({ part, i, score }));
    });
  }

  /**
   * Scores a text that is not in the index as if it were, so it can be ranked among the indexed records.
   * @param {string[]} queryTokens The query, as {@link tokenize} returns it; duplicates count once.
   * @param {string} text The text.
   * @returns {number} The score; 0 without a shared token.
   */
  scoreText(queryTokens, text) {
    const tokens = tokenize(text);
    let score = 0;
    for (const t of new Set(queryTokens)) score += this.idf(t) * this.saturation(tokens.filter(x => x === t).length, tokens.length);
    return score;
  }

  /**
   * How much a token tells: rare tokens weigh more.
   * @param {string} token The token.
   * @returns {number} The inverse document frequency.
   */
  idf(token) {
    const df = this.parts.reduce((n, p) => n + (p.words.get(token)?.[1] ?? 0), 0) / 2;
    return Math.log(1 + (this.size - df + 0.5) / (df + 0.5));
  }

  /**
   * How much a token's repeats in one record count, normalized by the record's length.
   * @param {number} tf The number of times the token occurs.
   * @param {number} length The record's token count.
   * @returns {number} The factor for the token's {@link Bm25#idf}; 0 when it does not occur.
   */
  saturation(tf, length) {
    return (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * length / this.avgLength));
  }
}

module.exports = { Bm25, tokenize };
