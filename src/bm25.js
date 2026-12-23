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

/** In-memory BM25 index over a fixed list of documents, each given as its text. */
class Bm25 {
  /**
   * Builds the posting lists.
   * @param {string[]} docs The document texts; they are not kept.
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
    docs.forEach((text, i) => {
      const tokens = tokenize(text);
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
      const idf = this.idf(t);
      for (let j = 0; j < list.length; j += 2) {
        const doc = list[j];
        result.set(doc, (result.get(doc) ?? 0) + idf * this.saturation(list[j + 1], this.lengths[doc]));
      }
    }
    return result;
  }

  /**
   * Scores a text that is not in the index as if it were, so it can be ranked among the indexed documents.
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
    const df = (this.postings.get(token)?.length ?? 0) / 2;
    return Math.log(1 + (this.size - df + 0.5) / (df + 0.5));
  }

  /**
   * How much a token's repeats in one document count, normalized by the document's length.
   * @param {number} tf The number of times the token occurs.
   * @param {number} length The document's token count.
   * @returns {number} The factor for the token's {@link Bm25#idf}; 0 when it does not occur.
   */
  saturation(tf, length) {
    return (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * length / this.avgLength));
  }
}

module.exports = { Bm25, tokenize };
