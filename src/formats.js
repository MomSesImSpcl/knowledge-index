// Splits documentation files into sections, one parser per file extension. Markdown is in markdown.js and PDF in
// pdf.js; reStructuredText, AsciiDoc, HTML and plain text are here.
// shortcut: links in reStructuredText and AsciiDoc are not followed for "See also"; add them if those doc sets link a lot.
const path = require('path');
const { parseSections, slug } = require('./markdown');
const { parsePdf } = require('./pdf');

/** @typedef {import('./markdown').Section} Section */

/** A reStructuredText adornment line: one punctuation character repeated, from the first column. */
const RST_ADORNMENT = /^([!-/:-@[-`{-~])\1*[ \t]*$/;

/** An AsciiDoc section title: `=` to `======` (or Markdown-style `#`), its text, optional closing marks. */
const ADOC_HEADING = /^(={1,6}|#{1,6})[ \t]+(\S.*?)(?:[ \t]+\1)?[ \t]*$/;

/** An AsciiDoc block delimiter line; titles inside a delimited block are text. */
const ADOC_DELIMITER = /^(?:-{4,}|\.{4,}|\+{4,}|\/{4,}|={4,}|\*{4,}|_{4,}|`{3,}|--|\|={3,})[ \t]*$/;

/** HTML that is not content: comments, scripts, styles, the head, navigation menus. */
const HTML_DROP = /<!--[\s\S]*?-->|<(script|style|noscript|template|svg|head|nav)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/** An HTML heading element. */
const HTML_HEADING = /<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1\s*>/gi;

/** HTML tags that end a line of text. */
const HTML_BLOCK = /<\/?(?:address|article|aside|blockquote|br|caption|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|ol|p|pre|section|table|td|th|tr|ul)\b[^>]*>/gi;

/** Preformatted HTML text, mostly code. */
const HTML_PRE = /<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/i;

/** An HTML table row without a table inside a cell. */
const HTML_ROW = /<tr\b[^>]*>((?:(?!<\/?(?:tr|table)\b)[\s\S])*)<\/tr\s*>/gi;

/** An HTML link target. */
const HTML_HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/** Named HTML entities decoded in text. shortcut: only common ones; add more if real docs show them raw. */
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·',
  bull: '•', times: '×', larr: '←', rarr: '→', deg: '°',
};

/**
 * Builds sections from a document's lines and the positions of its headings. A section with no body is left out,
 * because its child sections carry the content; its heading still appears in their trails.
 * @param {string[]} lines The document lines.
 * @param {Array<{index: number, size: number, level: number, title: string}>} heads The headings in order: first line
 * (0-based), number of lines the heading takes, level from 1, text.
 * @returns {Section[]} The sections in document order, with no links.
 */
function sectionsOf(lines, heads) {
  const sections = [];
  const stack = [];
  const seen = new Map();
  const add = (title, trail, s, line, from, to) => {
    let last = to;
    while (last > from && !lines[last - 1].trim()) last--;
    const text = lines.slice(from, last).join('\n').trim();
    if (text) sections.push({ title, trail, slug: s, line, endLine: last, text, links: [] });
  };
  add('', [], '', 1, 0, heads.length ? heads[0].index : lines.length);
  heads.forEach((h, i) => {
    stack.length = h.level;
    stack[h.level - 1] = h.title;
    let s = slug(h.title);
    const n = seen.get(s) ?? 0;
    seen.set(s, n + 1);
    if (n) s += `-${n}`;
    add(h.title, stack.filter(Boolean), s, h.index + 1, h.index + h.size, i + 1 < heads.length ? heads[i + 1].index : lines.length);
  });
  return sections;
}

/**
 * Splits reStructuredText on its section titles: a title line with an underline, or with an overline and underline,
 * of one punctuation character at least as long as the title. Levels follow the order in which adornment styles
 * first appear, as in docutils. A title needs a blank line, the document start or another title right before it.
 * @param {string} source The reStructuredText.
 * @returns {Section[]} The sections in document order.
 */
function parseRst(source) {
  const lines = String(source).split(/\r?\n/);
  const styles = [];
  const heads = [];
  const adornment = i => lines[i]?.match(RST_ADORNMENT);
  const fits = (a, title) => a[0].trimEnd().length >= title.length;
  let headEnd = -1;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && lines[i - 1].trim() && i - 1 !== headEnd) continue;
    const over = adornment(i);
    const title = (over ? lines[i + 1] : lines[i])?.trim();
    const under = adornment(over ? i + 2 : i + 1);
    if (!title || !under || adornment(over ? i + 1 : i) || (!over && /^\s/.test(lines[i]))) continue;
    if ((over && over[1] !== under[1]) || !fits(under, title) || (over && !fits(over, title))) continue;
    const style = (over ? 'over ' : '') + under[1];
    if (!styles.includes(style)) styles.push(style);
    heads.push({ index: i, size: over ? 3 : 2, level: styles.indexOf(style) + 1, title });
    i += over ? 2 : 1;
    headEnd = i;
  }
  return sectionsOf(lines, heads);
}

/**
 * Splits AsciiDoc on its section titles (`== Title`, or Markdown-style `## Title`); titles inside delimited blocks
 * (listings, literals, examples, comments, tables) are text. The document title `= Title` is level 1.
 * @param {string} source The AsciiDoc text.
 * @returns {Section[]} The sections in document order.
 */
function parseAsciidoc(source) {
  const lines = String(source).split(/\r?\n/);
  const heads = [];
  let block = null;
  lines.forEach((line, i) => {
    if (ADOC_DELIMITER.test(line)) { block = block === null ? line.trimEnd() : block === line.trimEnd() ? null : block; return; }
    const h = block === null && line.match(ADOC_HEADING);
    if (h) heads.push({ index: i, size: 1, level: h[1].length, title: h[2].trim() });
  });
  return sectionsOf(lines, heads);
}

/**
 * Keeps a plain text file whole: it has no headings to split on.
 * @param {string} source The text.
 * @returns {Section[]} One section, or none for an empty file.
 */
function parseText(source) {
  return sectionsOf(String(source).split(/\r?\n/), []);
}

/**
 * Decodes HTML character references: numeric ones and {@link ENTITIES}.
 * @param {string} text The text with references.
 * @returns {string} The decoded text; unknown references stay as written.
 */
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (ref, name) => {
    if (name[0] !== '#') return ENTITIES[name] ?? ref;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ref;
  });
}

/**
 * Turns HTML into readable text: `pre` text keeps its spaces and lines, a table row becomes one line with ` | `
 * between the cells, block tags end lines, other tags go, references are decoded, other spaces collapse and blank
 * lines go.
 * @param {string} html The HTML.
 * @returns {string} The text, without blank lines around it.
 */
function htmlText(html) {
  // The capture group puts the text of each `pre` at the odd places.
  return html.split(HTML_PRE).map((part, i) => {
    if (i % 2) {
      return decodeEntities(part.replace(/<br\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ''))
        .replace(/\u00a0/g, ' ').replace(/[ \t\r]+$/gm, '').replace(/^\n+|\n+$/g, '');
    }
    const rows = part.replace(HTML_ROW, (_, cells) => `\n${cells.split(/<t[dh]\b[^>]*>/i).slice(1)
      .map(cell => cell.replace(HTML_BLOCK, ' ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()).join(' | ')}\n`);
    return decodeEntities(rows.replace(HTML_BLOCK, '\n').replace(/<[^>]*>/g, ''))
      .split('\n').map(l => l.replace(/[ \t\r\f\v\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
  }).filter(Boolean).join('\n');
}

/**
 * Splits HTML on its `h1` to `h6` headings into readable text. Comments, scripts, styles, the head and `nav` menus
 * are dropped. Line numbers point into the HTML source. A heading's anchor is its `id` (or that of an anchor inside
 * it), else a slug of its text.
 * @param {string} source The HTML.
 * @returns {Section[]} The sections in document order.
 */
function parseHtml(source) {
  // Dropped parts become spaces, so offsets and line numbers still match the file.
  const html = String(source).replace(HTML_DROP, m => m.replace(/[^\n]/g, ' '));
  const starts = [0];
  for (let i = html.indexOf('\n'); i >= 0; i = html.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
  const sections = [];
  const stack = [];
  const seen = new Map();
  let open = { title: '', trail: [], slug: '', line: 1, from: 0 };
  const close = (to) => {
    const raw = html.slice(open.from, to);
    const text = htmlText(raw);
    if (!text) return;
    const endLine = lineOf(open.from + raw.trimEnd().length - 1);
    sections.push({ title: open.title, trail: open.trail, slug: open.slug, line: open.line, endLine, text, links: hrefs(raw) });
  };
  for (const h of html.matchAll(HTML_HEADING)) {
    close(h.index);
    const level = Number(h[1]);
    const title = htmlText(h[3]).replace(/\s+/g, ' ');
    stack.length = level;
    stack[level - 1] = title;
    const id = h[2].match(/(?:^|\s)id\s*=\s*["']([^"']+)/i)?.[1] ?? h[3].match(/<a\s(?:[^>]*\s)?(?:id|name)\s*=\s*["']([^"']+)/i)?.[1];
    let s = id ? id.toLowerCase() : slug(title);
    const n = seen.get(s) ?? 0;
    seen.set(s, n + 1);
    if (n) s += `-${n}`;
    open = { title, trail: stack.filter(Boolean), slug: s, line: lineOf(h.index), from: h.index + h[0].length };
  }
  close(html.length);
  return sections;
}

/**
 * Collects the relative link targets of some HTML; web, mail and same-page links are skipped.
 * @param {string} html The HTML.
 * @returns {string[]} The targets, such as `pooling.html#reuse`.
 */
function hrefs(html) {
  const out = [];
  for (const m of html.matchAll(HTML_HREF)) {
    const target = decodeEntities(m[1] ?? m[2]).trim();
    if (target && !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('#') && !target.startsWith('//')) out.push(target);
  }
  return out;
}

/** The parser of each indexed file extension, lower case. Each takes the file's bytes. */
const PARSERS = {
  '.md': parseSections,
  '.mdx': parseSections,
  '.markdown': parseSections,
  '.rst': parseRst,
  '.adoc': parseAsciidoc,
  '.html': parseHtml,
  '.htm': parseHtml,
  '.txt': parseText,
  '.pdf': parsePdf,
};

/** The indexed file extensions. */
const EXTENSIONS = Object.keys(PARSERS);

/**
 * Splits a file into sections with the parser for its extension.
 * @param {string} file The file path; its extension must be one of {@link EXTENSIONS}.
 * @param {Buffer} data The file's bytes; text formats are read as UTF-8.
 * @returns {Promise<Section[]>} The sections in document order.
 */
async function parseFile(file, data) {
  return PARSERS[path.extname(file).toLowerCase()](data);
}

module.exports = { EXTENSIONS, parseFile, parseRst, parseAsciidoc, parseHtml, parseText };
