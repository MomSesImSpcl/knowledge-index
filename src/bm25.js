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

/** In-memory BM25 index over a fixed list of documents, each given as its token list. */
class Bm25 {
  /**
   * Builds the posting lists.
   * @param {string[][]} docs One token list per document, as {@link tokenize} returns them.
   */
  constructor(docs) {
    /** @type {number} The number of documents. */
    this.size = docs.length;
    /** @type {Float64Array} The token count of each document. */
    this.lengths = new Float64Array(docs.length);
    /** @type {Map<string, number[]>} Token to a flat list of document index and term frequency pairs. */
    this.postings = new Map();
    const counts = new Map();
    let total = 0;
    docs.forEach((tokens, i) => {
      counts.clear();
      for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
      for (const [t, tf] of counts) {
        let list = this.postings.get(t);
        if (!list) this.postings.set(t, (list = []));
        list.push(i, tf);
      }
      this.lengths[i] = tokens.length;
      total += tokens.length;
    });
    /** @type {number} The average document length in tokens. */
    this.avgLength = total / Math.max(1, docs.length) || 1;
  }

  /**
   * Scores every document that shares at least one token with the query.
   * @param {string[]} queryTokens The query, as {@link tokenize} returns it; duplicates count once.
   * @returns {Map<number, number>} Document index to score; documents without a shared token are absent.
   */
  scores(queryTokens) {
    const result = new Map();
    for (const t of new Set(queryTokens)) {
      const list = this.postings.get(t);
      if (!list) continue;
      const df = list.length / 2;
      const idf = Math.log(1 + (this.size - df + 0.5) / (df + 0.5));
      for (let j = 0; j < list.length; j += 2) {
        const doc = list[j];
        const tf = list[j + 1];
        const s = idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * this.lengths[doc] / this.avgLength));
        result.set(doc, (result.get(doc) ?? 0) + s);
      }
    }
    return result;
  }
}

module.exports = { Bm25, tokenize };
