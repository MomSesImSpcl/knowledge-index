// Finds what Unity installs next to a project's own files: the packages with their docs, and the offline docs of the
// Editor version the project uses (Manual and Scripting Reference, an optional module of about 55,000 HTML pages).
// Those pages are ranked with the search index Unity ships in them; only the best ones are read and split.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Bm25 } = require('./bm25');
const { parseHtml } = require('./formats');
const { pack, savedPart } = require('./store');

/**
 * Where the docs are below an Editor's install folder: Windows and Linux, macOS, and Linux when the zip is unpacked to
 * the folder the Hub's module list names. Only Windows was checked on a real install.
 */
const DOCS_DIRS = ['Editor/Data/Documentation/en', 'Documentation/en', 'Editor/Data/Documentation/Documentation/en'];

/** The parts of a docs page around its content: header and menus, the feedback form, the footer. */
const PAGE_CHROME = /^[\s\S]*?(?=<h1\b)|<div class="scrollToFeedback">[\s\S]*?(?=<div class="subsection")|<div id="_content">[\s\S]*$/g;

/** Headings inside the entry of one API member. They do not start sections: a declaration or parameter list says little alone. */
const MEMBER_HEADING = /<h[23]>(Declaration|Parameters|Returns|Description)<\/h[23]>/g;

/** The two halves of the docs, each a folder with its own search index. */
const DOC_PARTS = ['Manual', 'ScriptReference'];

/** The search index Unity ships in each of {@link DOC_PARTS}. */
const PAGE_LIST = 'docdata/index.json';

/** The most docs pages read per query. */
const MAX_PAGES = 10;

/**
 * The name to look an API page up by: no type parameters (`NativeArray<T0>`, `NativeArray_1`) and a dot before properties.
 * @param {string} name A page's title or file name.
 * @returns {string} The name, such as `Unity.Collections.NativeArray` or `Transform.position`.
 */
function apiName(name) {
  return name.replace(/<[^>]*>|_\d+(?=[.-]|$)/g, '').replace(/-/g, '.');
}

/**
 * Reads a JSON file.
 * @param {string} file The file path.
 * @returns {any} The parsed value, or `null` when the file is missing or malformed.
 */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * Reads a text file that may be missing.
 * @param {string} file The file path.
 * @returns {string} The text; empty when the file cannot be read.
 */
function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

/**
 * Lists a folder that may be missing.
 * @param {string} dir The folder.
 * @returns {string[]} The entry names; empty when the folder cannot be read.
 */
function list(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

/**
 * The folders that can hold what Unity generates for a project and git ignores (`Library`, `.csproj` files): the
 * project, and for a git worktree also its main checkout, because nobody may have opened the worktree in Unity. Git
 * writes the main checkout's path to the worktree's `.git` file.
 * @param {string} projectDir The project folder.
 * @returns {string[]} One or two folders, the project first.
 */
function checkouts(projectDir) {
  const main = readText(path.join(projectDir, '.git')).match(/^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/]/)?.[1];
  return main ? [projectDir, path.resolve(projectDir, main)] : [projectDir];
}

/**
 * Finds the folder Unity installs a project's packages into.
 * @param {string} projectDir The project folder.
 * @returns {string|undefined} The `Library/PackageCache` folder, or `undefined` when there is none.
 */
function packageCache(projectDir) {
  return checkouts(projectDir).map(d => path.join(d, 'Library', 'PackageCache')).find(d => fs.existsSync(d));
}

/**
 * Lists the install folders of Editors that may have the docs, most likely first: the Editor that last opened the
 * project, the one its C# project files reference, then those of the wanted version in the Unity Hub's folders.
 * @param {string} projectDir The project folder.
 * @param {string} version The major and minor version, such as `6000.0`.
 * @returns {Generator<string>} The install folders; some may be gone or of another version.
 */
function* editors(projectDir, version) {
  for (const dir of checkouts(projectDir)) {
    // `<install>/Editor/Data` on Windows and Linux, `<install>/Unity.app/Contents` on macOS.
    const contents = readJson(path.join(dir, 'Library', 'EditorInstance.json'))?.app_contents_path;
    if (typeof contents === 'string') yield path.resolve(contents, '../..');
    for (const file of list(dir).filter(f => f.endsWith('.csproj'))) {
      const install = readText(path.join(dir, file)).match(/<HintPath>(.+?)[\\/](?:Editor[\\/]Data|Unity\.app[\\/]Contents)[\\/]/)?.[1];
      if (install) yield install;
    }
  }
  const home = os.homedir();
  const [config, installs] = {
    win32: [path.join(process.env.APPDATA ?? home, 'UnityHub'), path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'Unity/Hub/Editor')],
    darwin: [path.join(home, 'Library/Application Support/UnityHub'), '/Applications/Unity/Hub/Editor'],
  }[process.platform] ?? [path.join(home, '.config/UnityHub'), path.join(home, 'Unity/Hub/Editor')];
  for (const hub of [readJson(path.join(config, 'secondaryInstallPath.json')), installs]) {
    if (hub) yield* list(hub).filter(v => v.startsWith(`${version}.`)).map(v => path.join(hub, v));
  }
}

/**
 * Finds the offline docs of the Unity version a project uses. The version comes from the docs' own pages, so an
 * Editor of another minor version, whose docs would look right and be wrong, never counts.
 * @param {string} projectDir The project folder.
 * @returns {{version: string, dir?: string}|null} The major and minor version, and the docs folder when they are
 * installed; `null` when the project is not a Unity project.
 */
function unityDocs(projectDir) {
  const version = readText(path.join(projectDir, 'ProjectSettings', 'ProjectVersion.txt')).match(/^m_EditorVersion: *(\d+\.\d+)\./m)?.[1];
  if (!version) return null;
  for (const editor of editors(projectDir, version)) {
    for (const docs of DOCS_DIRS) {
      const dir = path.join(editor, docs);
      // `Version: <b>2022.3</b>`, or `Version: <b>Unity 6.1</b> (6000.1)` since Unity 6.
      const stated = readText(path.join(dir, 'Manual', 'index.html')).match(/Version: ?<b>([^<]*<\/b>[^<]*)/)?.[1];
      if (stated?.split(/[^\d.]+/).includes(version)) return { version, dir };
    }
  }
  return { version };
}

/**
 * Packs the page list of one installed copy of Unity's docs, ranked by the titles and summaries in the search index
 * Unity ships with them. Takes over a second and blocks.
 * @param {string} dir The docs folder of {@link unityDocs}.
 * @returns {Buffer} The page files relative to the docs folder, with the Scripting Reference pages by {@link apiName}.
 */
function packPages(dir) {
  const files = [];
  const texts = [];
  // With and without namespace.
  const names = new Map();
  for (const part of DOC_PARTS) {
    // `pages` lists [page name, title]; `info` lists [passage, page number], many per Manual page.
    const { pages = [], info = [] } = readJson(path.join(dir, part, PAGE_LIST)) ?? {};
    const first = texts.length;
    for (const [name, title] of pages) {
      if (part === 'ScriptReference') {
        for (const key of [apiName(title), apiName(name)]) names.set(key, (names.get(key) ?? new Set()).add(files.length));
      }
      files.push(`${part}/${name}.html`);
      texts.push(`${title} ${title} ${title}`);
    }
    for (const [text, page] of info) if (page < pages.length) texts[first + page] += ` ${text}`;
  }
  return pack(files, (_, i) => texts[i], [...names].map(([name, pages]) => [name, ...pages]));
}

/** The pages of one installed copy of Unity's docs. */
class UnityPages {
  /**
   * Opens the page list, packed by the first session that needs it.
   * @param {string} dir The docs folder of {@link unityDocs}.
   * @returns {Promise<UnityPages>} The pages.
   */
  static async open(dir) {
    const stamps = DOC_PARTS.map((part) => {
      try { const st = fs.statSync(path.join(dir, part, PAGE_LIST)); return [st.size, st.mtimeMs]; } catch { return null; }
    });
    return new UnityPages(dir, await savedPart(JSON.stringify([dir, stamps]), () => packPages(dir)));
  }

  /**
   * Takes over a packed page list.
   * @param {string} dir The docs folder.
   * @param {import('./store').Part} part What {@link packPages} packed.
   */
  constructor(dir, part) {
    /** @type {string} The docs folder. */
    this.dir = dir;
    /** @type {import('./store').Part} The page files. */
    this.part = part;
    /** @type {Map<string, number[]>} Scripting Reference pages by {@link apiName}. */
    this.names = new Map(part.extra.map(([name, ...pages]) => [name, pages]));
    part.extra = null;
    /** @type {Bm25} The ranking over the pages. */
    this.bm25 = new Bm25([part]);
  }

  /**
   * Reads the pages of the APIs a query names and the pages that match it best, and splits them into sections.
   * @param {string[]} queryTokens The query, as `tokenize` returns it.
   * @param {string[]} [words] The query's words as written; one that is an API's exact name adds its page.
   * @returns {Array<import('./markdown').Section & { file: string, exact: boolean }>} The sections with their absolute
   * file paths, and whether the page is one the query names.
   */
  sections(queryTokens, words = []) {
    // The ranking alone misses type pages: `Mesh` has hundreds of member pages that repeat the word.
    const named = new Set(words.flatMap(w => [...this.names.get(w) ?? []]).slice(0, MAX_PAGES));
    const best = [...this.bm25.scores(queryTokens)].sort((a, b) => b.score - a.score).slice(0, MAX_PAGES).map(h => h.i);
    return [...new Set([...named, ...best])].slice(0, MAX_PAGES).flatMap((i) => {
      const file = path.join(this.dir, this.part.record(i));
      // Cut parts become spaces, so line numbers still match the file.
      const html = readText(file).replace(PAGE_CHROME, m => m.replace(/[^\n]/g, ' ')).replace(MEMBER_HEADING, '<p>$1</p>');
      return parseHtml(html).map(s => ({ ...s, file, exact: named.has(i) }));
    });
  }
}

module.exports = { UnityPages, packageCache, readJson, readText, unityDocs };
