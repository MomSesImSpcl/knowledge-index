// Tests for the section parsers, collection discovery, budgeted search and the MCP server. Run: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseSections } = require('../src/markdown');
const { parseRst, parseAsciidoc, parseHtml, parseText } = require('../src/formats');
const { parsePdf } = require('../src/pdf');
const { KnowledgeIndex, collections, listFiles } = require('../src/index');
const { cacheDir } = require('../src/store');
const { unityDocs } = require('../src/unity');

process.env.XDG_CACHE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ki-cache-'));

/**
 * Writes files under a new temporary folder.
 * @param {Record<string, string>} files Relative path to content.
 * @returns {string} The folder.
 */
function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ki-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

/**
 * Builds a small PDF: one page per text (one line of Helvetica) and flat outline entries.
 * @param {string[]} pages The text of each page; empty for a blank page.
 * @param {Array<{title: string, page: number, name?: string}>} marks Outline entries, at least one; pages count from 1.
 * An entry with a name points at its page through a named destination.
 * @returns {Buffer} The PDF bytes.
 */
function pdf(pages, marks) {
  const objs = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (const text of pages) {
    const content = text ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET` : '';
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objs.length + 2} 0 R >>`);
    kids.push(`${objs.length} 0 R`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  const root = objs.length + 1;
  objs.push(`<< /Type /Outlines /First ${root + 1} 0 R /Last ${root + marks.length} 0 R /Count ${marks.length} >>`);
  marks.forEach((m, i) => {
    const links = (i ? ` /Prev ${root + i} 0 R` : '') + (i + 1 < marks.length ? ` /Next ${root + i + 2} 0 R` : '');
    objs.push(`<< /Title (${m.title}) /Parent ${root} 0 R${links} /Dest ${m.name ? `/${m.name}` : `[${kids[m.page - 1]} /Fit]`} >>`);
  });
  const dests = marks.filter(m => m.name).map(m => `/${m.name} [${kids[m.page - 1]} /Fit]`).join(' ');
  objs[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${root} 0 R /Dests << ${dests} >> >>`;
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * A configuration folder with a user marker and three installed plugins: one with a marker, one disabled, one
 * installed for another project only.
 * @param {string} projectDir The project the per-project install belongs to.
 * @returns {string} The configuration folder.
 */
function config(projectDir) {
  const cfg = tree({
    'knowledge-index.json': '{"folders":["rules"]}',
    'rules/style.md': '# Style\nAlways write zebra tests.\n',
    'settings.json': '{"enabledPlugins":{"off@m":false}}',
    'p/good/knowledge-index.json': '{"folders":["knowledge","../../rules"]}',
    'p/good/knowledge/pool.md': '# Pooling\nReuse pooled zebra buffers.\n',
    'p/off/knowledge-index.json': '{"folders":["k"]}',
    'p/off/k/x.md': '# Off\nzebra\n',
    'p/other/knowledge-index.json': '{"folders":["k"]}',
    'p/other/k/x.md': '# Other\nzebra\n',
  });
  const installed = {
    version: 2,
    plugins: {
      'good@m': [{ scope: 'user', installPath: path.join(cfg, 'p/good') }],
      'off@m': [{ scope: 'user', installPath: path.join(cfg, 'p/off') }],
      'other@m': [{ scope: 'project', projectPath: path.join(projectDir, 'elsewhere'), installPath: path.join(cfg, 'p/other') }],
    },
  };
  fs.mkdirSync(path.join(cfg, 'plugins'));
  fs.writeFileSync(path.join(cfg, 'plugins/installed_plugins.json'), JSON.stringify(installed));
  return cfg;
}

/**
 * Files of an invented copy of Unity's docs: one Manual page and one Scripting Reference page, with the menus, feedback
 * form and footer real pages have, and the search index next to them.
 * @param {string} dir The docs folder to put them in.
 * @param {string} version What the pages state as their version.
 * @returns {Record<string, string>} Relative path to content.
 */
function unityDocFiles(dir, version) {
  const page = (title, form, body) => `<html><body><h2>Menu</h2>\nVersion: ${version}\n<h1>${title}</h1>\n${form}${body}\n` +
    '<div id="_content"></div><p>Footer stripe</p></body></html>';
  const form = '<div class="scrollToFeedback"><h2>Send stripe feedback</h2></div>\n';
  const index = (pages, info) => JSON.stringify({ pages, info, common: {}, searchIndex: {} });
  return {
    [`${dir}/Manual/index.html`]: page('Manual', '', ''),
    [`${dir}/Manual/stripes.html`]: page('Paint stripes', '', '<p>Stripes need paint.</p>\n<h2>Setup</h2>\n<p>Mix it.</p>'),
    [`${dir}/Manual/docdata/index.json`]: index([['stripes', 'Paint stripes']], [['Stripes need paint.', 0], ['Mix it.', 0], ['stray', 9]]),
    [`${dir}/ScriptReference/Zebra.Run.html`]: page('Zebra.Run', form,
      '<div class="subsection"><h2>Declaration</h2>public void Run(int speed);</div>\n<div class="subsection"><h3>Description</h3><p>Makes it run.</p></div>'),
    [`${dir}/ScriptReference/docdata/index.json`]: index([['Zebra.Run', 'Zebra.Run']], [['Makes it run.', 0]]),
  };
}

test('parseSections splits on headings outside fences and keeps the heading trail', () => {
  const s = parseSections('intro\n# A\ntext a\n## B\n```\n# not a heading\n```\n## B\nsee [x](other.md#part) and [w](https://x.y)\n# Empty\n## C\nc');
  assert.deepStrictEqual(s.map(x => x.title), ['', 'A', 'B', 'B', 'C']);
  assert.deepStrictEqual(s[2].trail, ['A', 'B']);
  assert.match(s[2].text, /# not a heading/);
  assert.deepStrictEqual([s[2].slug, s[3].slug], ['b', 'b-1']);
  assert.deepStrictEqual(s[3].links, ['other.md#part']);
  assert.deepStrictEqual(s[4].trail, ['Empty', 'C']);
  assert.deepStrictEqual([s[1].line, s[1].endLine], [2, 3]);
});

test('parseRst splits on underlined and overlined titles, levels in order of first use', () => {
  const s = parseRst('Intro text\n\n=====\nTitle\n=====\n\nlead\n\nSection A\n---------\na body\n\nSub\n~~~\nsub body\n\n' +
    'Section B\n---------\nb\n\nnot a title\n--\n\n    indented\n    --------\n');
  assert.deepStrictEqual(s.map(x => x.title), ['', 'Title', 'Section A', 'Sub', 'Section B']);
  assert.deepStrictEqual(s[3].trail, ['Title', 'Section A', 'Sub']);
  assert.deepStrictEqual(s[4].trail, ['Title', 'Section B']);
  assert.match(s[4].text, /not a title\n--\n\n {4}indented/);
  assert.deepStrictEqual([s[2].line, s[2].endLine, s[2].slug], [9, 11, 'section-a']);
  assert.deepStrictEqual(parseRst('Doc\n===\nPart\n----\ntext\n').map(x => x.trail), [['Doc', 'Part']]);
});

test('parseAsciidoc splits on = and # titles outside delimited blocks', () => {
  const s = parseAsciidoc('= Guide\n:toc:\n\nIntro.\n\n== Setup\nInstall it.\n\n----\n== not a title\n----\n\n' +
    '=== Details\nMore.\n\n## Markdown style\nok\n');
  assert.deepStrictEqual(s.map(x => x.title), ['Guide', 'Setup', 'Details', 'Markdown style']);
  assert.match(s[1].text, /== not a title/);
  assert.deepStrictEqual(s[2].trail, ['Guide', 'Setup', 'Details']);
  assert.deepStrictEqual(s[3].trail, ['Guide', 'Markdown style']);
  assert.deepStrictEqual([s[1].line, s[1].endLine], [6, 11]);
});

test('parseHtml splits on h1-h6 into text, drops scripts and menus, keeps source lines and relative links', () => {
  const s = parseHtml('<!DOCTYPE html>\n<html><head><title>T</title><style>h1{}</style></head>\n<body><nav><h2>Menu</h2></nav>\n' +
    '<h1 id="Top">Pooling &amp; reuse</h1>\n' +
    '<p>Reuse <b>pooled</b> buffers.<br>See <a href="other.html#part">other</a>, <a href="https://x.y">web</a>.</p>\n' +
    '<script>var h = "<h2>no</h2>";</script>\n<h2>Free&nbsp;lists</h2>\n<ul><li>one</li><li>two&#33;</li></ul>\n' +
    '<h2><a name="x"></a>Empty</h2>\n</body></html>\n');
  assert.deepStrictEqual(s.map(x => x.title), ['Pooling & reuse', 'Free lists']);
  assert.strictEqual(s[0].text, 'Reuse pooled buffers.\nSee other, web.');
  assert.deepStrictEqual([s[0].slug, s[0].line, s[0].endLine, s[0].links], ['top', 4, 5, ['other.html#part']]);
  assert.deepStrictEqual([s[1].trail, s[1].text], [['Pooling & reuse', 'Free lists'], 'one\ntwo!']);
});

test('parseHtml keeps code indentation and puts a table row on one line', () => {
  const text = html => parseHtml(html)[0].text;
  assert.strictEqual(text('<p>Use:</p><pre class="cs">\nvoid <b>A</b>()\n{\n\n    B&lt;int&gt;();<br>    C();  \n}\n</pre><p>Done.</p>'),
    'Use:\nvoid A()\n{\n\n    B<int>();\n    C();\n}\nDone.');
  assert.strictEqual(text('<table><tr><th>Name</th><th>What</th></tr>\n<tr><td>a</td>\n<td><p>one <b>t</b>wo</p><ul><li>x</li></ul></td></tr></table>'),
    'Name | What\na | one two x');
  // A table inside a cell: the inner rows stay rows.
  assert.strictEqual(text('<table><tr><td>out<table><tr><td>1</td><td>2</td></tr></table></td></tr></table>'), 'out\n1 | 2');
});

test('parseText keeps a text file as one section', () => {
  assert.deepStrictEqual(parseText('Line one\n\nLine two\n\n').map(x => [x.title, x.line, x.endLine, x.text]),
    [['', 1, 3, 'Line one\n\nLine two']]);
  assert.deepStrictEqual(parseText(''), []);
});

test('parsePdf returns one section per page with text, titled by the outline', async () => {
  const marks = [{ title: 'Pooling', page: 2 }, { title: 'Arenas', page: 4, name: 'arenas' }];
  const s = await parsePdf(pdf(['Intro words', 'Pooling details here', '', 'Arena text', 'More arena text'], marks));
  assert.deepStrictEqual(s.map(x => [x.trail, x.text, x.line, x.endLine, x.slug, x.unit]), [
    [[], 'Intro words', 1, 1, 'page=1', 'page'],
    [['Pooling'], 'Pooling details here', 2, 2, 'page=2', 'page'],
    [['Arenas'], 'Arena text', 4, 4, 'page=4', 'page'],
    [['Arenas'], 'More arena text', 5, 5, 'page=5', 'page'],
  ]);
});

test('search lists every format through git and points PDF results at their page', async () => {
  const project = tree({
    '.gitignore': 'ignored.txt\n',
    'ignored.txt': 'zebra pooling\n',
    'docs/guide.rst': 'Guide\n=====\n\nThe zebra guide.\n',
    'docs/page.html': '<h1>Zebra page</h1>\n<p>Zebra in HTML.</p>\n',
    'docs/style.css': '/* zebra */\n',
    'notes.txt': 'zebra notes\n',
  });
  fs.writeFileSync(path.join(project, 'docs/manual.pdf'), pdf(['Intro', 'Zebra pooling details'], [{ title: 'Pooling', page: 2 }]));
  spawnSync('git', ['init', '-q'], { cwd: project });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  assert.match(await index.search('pooling details'), /^## Pooling\ndocs\/manual\.pdf page 2\nZebra pooling details\n/);
  const out = await index.search('zebra', { detail: 'titles' });
  for (const where of ['docs/guide.rst:1-4', 'docs/page.html:1-2', 'notes.txt:1-1', 'docs/manual.pdf page 2']) assert.ok(out.includes(where), where);
  assert.doesNotMatch(out, /ignored\.txt|style\.css/);
});

test('docs in git submodules belong to the project, paths outside it do not', () => {
  const root = tree({
    'main/.gitmodules': '[submodule "lib"]\n\tpath = External/lib\n\turl = x\n[submodule "missing"]\n\tpath = External/missing\n' +
      '[submodule "out"]\n\tpath = ../other\n[submodule "self"]\n\tpath = .\n',
    'main/own.md': '# Own\nzebra\n',
    'main/External/lib/.gitignore': 'skip.md\n',
    'main/External/lib/lib.md': '# Lib\nzebra\n',
    'main/External/lib/skip.md': '# Skip\nzebra\n',
    'other/other.md': '# Other\nzebra\n',
  });
  for (const repo of ['main', 'main/External/lib', 'other']) spawnSync('git', ['init', '-q'], { cwd: path.join(root, repo) });
  const files = listFiles({ name: 'project', root: path.join(root, 'main'), folders: null });
  assert.deepStrictEqual(files.map(f => path.basename(f)), ['own.md', 'lib.md']);
});

test('collections find the project, the user marker and enabled plugins with markers only', () => {
  const project = tree({ 'README.md': '# Readme\nzebra\n' });
  process.env.CLAUDE_CONFIG_DIR = config(project);
  assert.deepStrictEqual(collections(project).map(c => c.name), ['project', 'user', 'good']);
});

test('search returns whole sections within the budget, titles past it, and linked sections', async () => {
  const big = 'zebra filler '.repeat(400);
  const project = tree({
    'docs/a.md': '# Alpha\n## Zebra crossing\nZebra rules: stop at the zebra. See [beta](b.md#details).\n',
    'docs/b.md': '# Beta\n## Details\nBeta details.\n',
    'docs/big.md': `# Big\n## Zebra essay\n${big}\n`,
  });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  const out = await index.search('zebra crossing', { maxTokens: 300 });
  assert.match(out, /^## Alpha > Zebra crossing\ndocs\/a\.md:2-3\n/);
  assert.doesNotMatch(out, /filler/);
  assert.match(out, /- Big > Zebra essay: docs\/big\.md:2-3 \(~\d+ tokens\)/);
  assert.match(out, /See also[^]*Beta > Details: docs\/b\.md:2-3/);
  assert.match(await index.search('zebra', { detail: 'titles' }), /^Matches/);
  assert.match(await index.search('nothing-here-at-all'), /^No match/);
});

test('scope limits results to one collection and exact identifiers rank first', async () => {
  const project = tree({
    'a.md': '# Arrays\nA native array of items, native and array.\n',
    'b.md': '# Containers\nUse NativeArray here.\n',
  });
  process.env.CLAUDE_CONFIG_DIR = config(project);
  const index = new KnowledgeIndex(project);
  assert.match(await index.search('NativeArray'), /^## Containers/);
  assert.match(await index.search('zebra', { scope: 'good' }), /Pooling/);
  assert.doesNotMatch(await index.search('zebra', { scope: 'good' }), /Style/);
  assert.match(await index.search('zebra', { scope: 'nope' }), /^Unknown scope "nope"\. Scopes: project, user, good\./);
});

test('index refreshes changed files between queries', async () => {
  const project = tree({ 'a.md': '# A\nold words\n' });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  assert.match(await index.search('old'), /old words/);
  fs.writeFileSync(path.join(project, 'a.md'), '# A\nfresh content here\n');
  assert.match(await index.search('fresh'), /fresh content/);
});

test('docs of installed Unity packages are searched without setup and follow installs, updates and removals', async () => {
  const pkg = 'Library/PackageCache/com.acme.zebra';
  const project = tree({
    [`${pkg}@1a/Documentation~/index.md`]: '# Zebra package\nStripe settings.\n',
    'Library/PackageCache/com.acme.nodocs/README.md': '# Stripe readme\n',
  });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  const stripes = () => index.search('stripe settings', { scope: 'packages' });
  const out = await stripes();
  assert.ok(out.startsWith(`## Zebra package\n${pkg}@1a/Documentation~/index.md:1-2\nStripe settings.`), out);
  assert.doesNotMatch(out, /readme/);
  fs.renameSync(path.join(project, `${pkg}@1a`), path.join(project, `${pkg}@2b`));
  assert.match(await stripes(), /zebra@2b/);
  fs.rmSync(path.join(project, `${pkg}@2b`), { recursive: true });
  assert.match(await stripes(), /^No match/);
});

/**
 * A project with one Unity package whose docs link to each other.
 * @param {string} name A word that is only in these docs, so no other test shares their saved index.
 * @returns {{project: string, doc: string}} The project folder and the main doc of the package.
 */
function packageProject(name) {
  const docs = 'Library/PackageCache/com.acme.pkg@1a/Documentation~';
  const project = tree({ 'own.md': '# Own\nnothing\n', [`${docs}/a.md`]: `# ${name}\nUse ${name}, see [more](b.md#more).\n`, [`${docs}/b.md`]: '# B\nb\n## More\nmore\n' });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  return { project, doc: path.join(project, docs, 'a.md') };
}

/**
 * Lists the saved index files.
 * @returns {string[]} Their absolute paths.
 */
function savedFiles() {
  return fs.readdirSync(cacheDir()).map(f => path.join(cacheDir(), f));
}

test('package docs are saved once, reused by the next session and packed again when they changed or the file is damaged', async () => {
  const { project, doc } = packageProject('quagga');
  const before = fs.existsSync(cacheDir()) ? savedFiles() : [];
  const session = async () => {
    const index = new KnowledgeIndex(project);
    const out = await index.search('quagga');
    // Windows does not replace a file that is open.
    for (const unit of index.units) unit.part.close();
    return out;
  };
  // Two sessions at once save the same file.
  const [first, second] = await Promise.all([session(), session()]);
  assert.match(first, /^## quagga\n[^]*Use quagga[^]*See also[^]*B > More: .*b\.md:3-4/);
  assert.strictEqual(second, first);
  const [file, ...more] = savedFiles().filter(f => !before.includes(f));
  assert.deepStrictEqual([path.extname(file), more], ['.idx', []]);
  const bytes = fs.readFileSync(file);
  for (const damaged of [bytes.subarray(0, bytes.length - 5), Buffer.from('junk'), Buffer.alloc(0)]) {
    fs.writeFileSync(file, damaged);
    assert.strictEqual(await session(), first);
    assert.ok(fs.readFileSync(file).equals(bytes));
  }
  fs.writeFileSync(doc, '# quagga\nEdited by hand.\n');
  assert.match(await session(), /Edited by hand/);
});

test('saved files nobody opened for long are deleted, and docs are searched without a usable cache folder', async () => {
  fs.mkdirSync(cacheDir(), { recursive: true });
  const [old, recent, foreign] = ['old.idx', 'recent.idx', 'old.txt'].map(f => path.join(cacheDir(), f));
  for (const f of [old, recent, foreign]) fs.writeFileSync(f, '');
  for (const f of [old, foreign]) fs.utimesSync(f, new Date(0), new Date(0));
  assert.match(await new KnowledgeIndex(packageProject('okapi').project).search('okapi'), /^## okapi/);
  assert.deepStrictEqual([old, recent, foreign].map(f => fs.existsSync(f)), [false, true, true]);
  const cache = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = path.join(tree({ file: '' }), 'file');
  try {
    assert.match(await new KnowledgeIndex(packageProject('bongo').project).search('bongo'), /^## bongo/);
  } finally {
    process.env.XDG_CACHE_HOME = cache;
  }
});

test('a project too large for memory is searched in part, and every answer says so', async () => {
  const project = tree({ 'a.md': '# A\nzebra one\n', 'b.md': '# B\nzebra two\n', 'c.md': '# C\nzebra three\n' });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project, 10);
  for (let i = 0; i < 2; i++) {
    const out = await index.search('zebra');
    assert.match(out, /zebra two[^]*\nNote: this folder is too large to search completely; .*c\.md and what follows were left out\./);
    assert.doesNotMatch(out, /zebra three/);
  }
  assert.doesNotMatch(await new KnowledgeIndex(project).search('zebra'), /too large/);
});

test('a git worktree gets the package docs of its main checkout, as absolute paths', async () => {
  const main = tree({ 'Library/PackageCache/com.acme.zebra@1a/Documentation~/index.md': '# Zebra package\nStripe settings.\n' });
  const worktree = tree({ '.git': `gitdir: ${main}/.git/worktrees/w\n`, 'a.md': '# Own\ntext\n' });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const file = path.join(main, 'Library/PackageCache/com.acme.zebra@1a/Documentation~/index.md').replace(/\\/g, '/');
  assert.ok((await new KnowledgeIndex(worktree).search('stripe')).startsWith(`## Zebra package\n${file}:1-2\n`));
});

test('a project section ranks before a slightly better match in package docs', async () => {
  const project = tree({
    'z.md': '# Zebra\nStripe settings of this project here.\n',
    'Library/PackageCache/z/Documentation~/z.md': '# Zebra\nStripe settings.\n',
  });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  assert.match(await new KnowledgeIndex(project).search('stripe settings'), /^## Zebra\nz\.md[^]*## Zebra\nLibrary\//);
});

test('Unity docs of the project version are searched page by page, without menus, forms and footers', async () => {
  const editor = tree(unityDocFiles('Editor/Data/Documentation/en', '<b>Unity 9.1</b> (9999.1)'));
  const project = tree({
    'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 9999.1.2f1\n',
    'Library/EditorInstance.json': JSON.stringify({ version: '9999.1.2f1', app_contents_path: `${editor}/Editor/Data` }),
    'own.md': '# Paint stripes\nStripes of this project need its own kind of paint.\n',
  });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  const docs = `${editor}/Editor/Data/Documentation/en`.replace(/\\/g, '/');
  assert.strictEqual(await index.search('Zebra.Run', { scope: 'unity' }),
    `## Zebra.Run\n${docs}/ScriptReference/Zebra.Run.html:3-6\nDeclaration\npublic void Run(int speed);\nDescription\nMakes it run.\n`);
  const out = await index.search('paint stripes');
  assert.ok(out.startsWith(`## Paint stripes\nown.md:1-2\n`), out);
  assert.ok(out.includes(`## Paint stripes\n${docs}/Manual/stripes.html:3-4\nStripes need paint.\n`), out);
  assert.doesNotMatch(out, /Footer|feedback|Menu/);
  assert.doesNotMatch(await index.search('paint stripes', { scope: 'project' }), /Manual/);
});

test('Unity docs are found through the C# project files of the main checkout, the Hub folder and a macOS install', () => {
  const version = { 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 9999.1.2f1\n' };
  const windows = tree(unityDocFiles('Editor/Data/Documentation/en', '<b>9999.1</b>'));
  const main = tree({ 'A.csproj': `<HintPath>Library\\x.dll</HintPath>\n<HintPath>${windows}\\Editor\\Data\\Managed\\UnityEngine.dll</HintPath>` });
  const worktree = tree({ ...version, '.git': `gitdir: ${main}/.git/worktrees/w\n` });
  assert.strictEqual(unityDocs(worktree).dir, path.join(windows, 'Editor/Data/Documentation/en'));

  const mac = tree(unityDocFiles('Documentation/en', '<b>9999.1</b>'));
  const opened = tree({ ...version, 'Library/EditorInstance.json': JSON.stringify({ app_contents_path: `${mac}/Unity.app/Contents` }) });
  assert.strictEqual(unityDocs(opened).dir, path.join(mac, 'Documentation/en'));

  const hub = tree(unityDocFiles('9999.1.7f1/Editor/Data/Documentation/en', '<b>9999.1</b>'));
  const setting = JSON.stringify(hub);
  const home = tree({
    'UnityHub/secondaryInstallPath.json': setting,
    '.config/UnityHub/secondaryInstallPath.json': setting,
    'Library/Application Support/UnityHub/secondaryInstallPath.json': setting,
  });
  const { APPDATA, HOME } = process.env;
  Object.assign(process.env, { APPDATA: home, HOME: home });
  try {
    assert.strictEqual(unityDocs(tree(version)).dir, path.join(hub, '9999.1.7f1/Editor/Data/Documentation/en'));
  } finally {
    for (const [name, value] of Object.entries({ APPDATA, HOME })) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

test('an API the query names comes first, and one no doc contains is named as missing', async () => {
  const docs = 'Editor/Data/Documentation/en';
  const files = unityDocFiles(docs, '<b>Unity 9.1</b> (9999.1)');
  // More member pages than one search reads, all repeating the type's name.
  const members = Array.from({ length: 12 }, (_, i) => `Herd.Herd${'abcdefghijkl'[i]}`);
  const pages = [['Unity.Animals.Herd_1', 'Herd<T0>'], ...members.map(m => [m, m])];
  for (const [name, title] of pages) files[`${docs}/ScriptReference/${name}.html`] = `<h1>${title.replace(/</g, '&lt;')}</h1>\n<p>Page of ${name}.</p>`;
  files[`${docs}/ScriptReference/docdata/index.json`] = JSON.stringify({ pages, info: pages.map((_, i) => [i ? 'Herd herd.' : 'Many animals that live together.', i]) });
  const editor = tree(files);
  const project = tree({
    'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 9999.1.2f1\n',
    'Library/EditorInstance.json': JSON.stringify({ app_contents_path: `${editor}/Editor/Data` }),
    'own.md': '# Herd\nHerd herd herd.\n',
  });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  for (const query of ['Herd<T>', 'Herd', 'Unity.Animals.Herd']) assert.match(await index.search(query), /^## Herd<T0>\n/, query);
  assert.match(await index.search('how big is a herd'), /^## Herd\nown\.md/);
  assert.match(await index.search('Herd.RunAway'), /^No result contains Herd\.RunAway: /);
  assert.doesNotMatch(await index.search('Herd.Herda'), /No result contains/);
});

test('docs of another Unity version are never used, and one answer says how to install the right ones', async () => {
  const editor = tree(unityDocFiles('Editor/Data/Documentation/en', '<b>Unity 9.10</b> (9999.10)'));
  const instance = JSON.stringify({ app_contents_path: `${editor}/Editor/Data` });
  const project = tree({ 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 9999.1.2f1\n', 'Library/EditorInstance.json': instance });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  assert.match(await index.search('zebra run'), /^No match[^]*\nNote: Unity 9999\.1's own docs .*Manage modules > Documentation.*\/en\/9999\.1\/UnityDocumentation\.zip/);
  assert.doesNotMatch(await index.search('zebra run'), /Note:/);
  assert.strictEqual(unityDocs(tree({ 'a.md': '# A\na\n' })), null);
});

test('a first load leaves the event loop free to answer the client', async () => {
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(tree({ 'a.md': '# A\na\n', 'b.md': '# B\nb\n' }));
  let answered = false;
  setImmediate(() => { answered = true; });
  await index.refresh();
  assert.ok(answered);
});

test('MCP server lists the tool and answers a call', () => {
  const project = tree({ 'a.md': '# Guide\nHow to bake zebra bread.\n' });
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_knowledge', arguments: { query: 'zebra bread' } } },
  ].map(m => JSON.stringify(m)).join('\n') + '\n';
  const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main.js')], {
    input: lines, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: project, CLAUDE_CONFIG_DIR: tree({}) },
  });
  const replies = r.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.deepStrictEqual(replies.map(x => x.id), [1, 2, 3]);
  assert.match(replies[0].result.instructions, /call search_knowledge first/);
  assert.strictEqual(replies[1].result.tools[0].name, 'search_knowledge');
  assert.match(replies[2].result.content[0].text, /^## Guide\na\.md:1-2\nHow to bake zebra bread\./);
});
