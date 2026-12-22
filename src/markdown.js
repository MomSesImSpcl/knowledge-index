// Splits a Markdown document into sections, one per heading, for section-level search results.
// shortcut: setext headings (=== / --- underlines) are not split on; add them if real docs use them.

/** An ATX heading line: `#` to `######`, its text, optional closing hashes. */
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

/** A code fence line: three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** An inline link target: `](target)` or `](<target> "title")`. */
const LINK = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/**
 * @typedef {object} Section
 * @property {string} title The heading text; empty for text before the first heading.
 * @property {string[]} trail The headings from the top level down to this one.
 * @property {string} slug The heading's anchor, unique within the document.
 * @property {number} line The 1-based line of the heading (or 1 for leading text).
 * @property {number} endLine The 1-based last non-blank line of the section, inclusive.
 * @property {string} text The section body without its heading line, trimmed.
 * @property {string[]} links The relative link targets in the body, anchors included.
 * @property {'page'} [unit] Set on PDF pages: `line` and `endLine` are then page numbers.
 */

/**
 * Builds a GitHub-style anchor: lower case, markup and punctuation dropped, spaces to hyphens.
 * @param {string} text The heading text.
 * @returns {string} The anchor, without the leading `#`.
 */
function slug(text) {
  return text.toLowerCase().replace(/<[^>]+>|[`*_~]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
}

/**
 * Splits a document into its sections. Headings inside code fences are text. A section with no body is left out,
 * because its child sections carry the content; its heading still appears in their trails.
 * @param {string} source The Markdown text.
 * @returns {Section[]} The sections in document order.
 */
function parseSections(source) {
  const lines = String(source).split(/\r?\n/);
  const sections = [];
  const stack = [];
  const seen = new Map();
  let fence = null;
  let current = { title: '', trail: [], slug: '', line: 1, first: 1, body: [] };
  const close = () => {
    const text = current.body.join('\n').trim();
    if (!text) return;
    let last = current.body.length;
    while (!current.body[last - 1].trim()) last--;
    const endLine = current.first + last - 1;
    sections.push({ title: current.title, trail: current.trail, slug: current.slug, line: current.line, endLine, text, links: links(text) });
  };
  lines.forEach((line, i) => {
    const f = line.match(FENCE);
    // A fence closes only with the same character and at least the same length.
    if (f && (!fence || (f[1][0] === fence[0] && f[1].length >= fence.length))) fence = fence ? null : f[1];
    const h = !fence && !f && line.match(HEADING);
    if (!h) { current.body.push(line); return; }
    close();
    const level = h[1].length;
    const title = h[2].trim();
    stack.length = level;
    stack[level - 1] = title;
    let s = slug(title);
    const n = seen.get(s) ?? 0;
    seen.set(s, n + 1);
    if (n) s += `-${n}`;
    current = { title, trail: stack.filter(Boolean), slug: s, line: i + 1, first: i + 2, body: [] };
  });
  close();
  return sections;
}

/**
 * Collects the relative link targets of a text; web, mail and same-page links are skipped.
 * @param {string} text The Markdown text.
 * @returns {string[]} The targets, such as `../memory/false-sharing.md#cache-lines`.
 */
function links(text) {
  const out = [];
  for (const m of text.matchAll(LINK)) {
    const target = m[1];
    if (!/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('#')) out.push(target);
  }
  return out;
}

module.exports = { parseSections, slug };
