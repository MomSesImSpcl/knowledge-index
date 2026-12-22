// Reads a PDF's text layer into sections, one per page, titled by the outline (bookmark) entry the page falls under.
// Uses the PDF.js build vendored from unpdf (vendor/unpdf/README.md).
const path = require('path');
const { pathToFileURL } = require('url');

/** @type {Promise<any>|undefined} PDF.js, imported on the first PDF so projects without PDFs never load it. */
let pdfjs;

/**
 * Splits a PDF into one section per page with text. A page's trail is the outline entry it falls under (the last
 * bookmark that points at or before it), else empty. Pages without a text layer, such as scans, are left out.
 * The first call loads PDF.js and, on Node versions without one, defines a global `Iterator`.
 * @param {Uint8Array} data The PDF file's bytes; copied, so the caller's buffer stays usable.
 * @returns {Promise<import('./markdown').Section[]>} The sections; `line` and `endLine` are the page number and `unit` is `page`.
 * Rejects when the file is not a readable PDF, for example damaged or encrypted.
 */
async function parsePdf(data) {
  if (!pdfjs) {
    // PDF.js 6 adds Iterator.prototype.join when it loads; Node < 22 has no Iterator global, so lend it the built-in prototype.
    globalThis.Iterator ??= { prototype: Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) };
    pdfjs = import(pathToFileURL(path.join(__dirname, '..', 'vendor', 'unpdf', 'pdfjs.mjs')).href);
  }
  const { getDocument } = await pdfjs;
  // Verbosity 0 keeps PDF.js warnings off stdout, which carries the MCP protocol.
  const task = getDocument({ data: new Uint8Array(data), isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const marks = await outlinePages(doc);
    const sections = [];
    let m = -1;
    for (let p = 1; p <= doc.numPages; p++) {
      while (m + 1 < marks.length && marks[m + 1].page <= p) m++;
      const page = await doc.getPage(p);
      const { items } = await page.getTextContent();
      page.cleanup();
      const text = items.map(i => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join('')
        .replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
      if (!text) continue;
      const trail = m >= 0 ? marks[m].trail : [];
      sections.push({ title: trail.at(-1) ?? '', trail, slug: `page=${p}`, line: p, endLine: p, text, links: [], unit: 'page' });
    }
    return sections;
  } finally {
    await task.destroy();
  }
}

/**
 * Resolves a PDF's outline to the pages its entries point at.
 * @param {any} doc The PDF.js document.
 * @returns {Promise<Array<{page: number, trail: string[]}>>} The entries by page, document order kept within a page.
 */
async function outlinePages(doc) {
  const out = [];
  const visit = async (items, trail) => {
    for (const item of items ?? []) {
      const t = [...trail, String(item.title ?? '').replace(/\s+/g, ' ').trim()];
      try {
        const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
        const ref = dest?.[0];
        const index = ref && typeof ref === 'object' ? await doc.getPageIndex(ref) : Number.isInteger(ref) ? ref : -1;
        if (index >= 0) out.push({ page: index + 1, trail: t.filter(Boolean) });
      } catch {
        // A broken destination only loses this entry's title.
      }
      await visit(item.items, t);
    }
  };
  await visit(await doc.getOutline(), []);
  return out.sort((a, b) => a.page - b.page);
}

module.exports = { parsePdf };
