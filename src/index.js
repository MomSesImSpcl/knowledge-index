// Finds the documentation files to search (the project, its Unity packages and Unity's own docs, the user's marked
// folders, installed plugins' marked folders), keeps their sections indexed between queries and assembles token-budgeted answers.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Bm25, tokenize } = require('./bm25');
const { EXTENSIONS, parseFile } = require('./formats');
const { UnityPages, packageCache, readJson, readText, unityDocs } = require('./unity');

/** The marker file a folder ships to have its knowledge indexed: `{ "folders": ["knowledge"] }`. */
const MARKER = 'knowledge-index.json';

/** Folders never walked when a project is not a git repository: build output, caches, dependencies. */
const SKIP_DIRS = new Set(['node_modules', 'Library', 'Temp', 'obj', 'bin', 'Logs', 'UserSettings', 'dist', 'build']);

/** The most files indexed per collection, so a huge tree cannot stall the server. */
const MAX_FILES = 5000;

/** The token budget of an answer when the caller gives none. */
const DEFAULT_TOKENS = 1500;

/** Characters per token, to estimate sizes without a tokenizer. */
const CHARS_PER_TOKEN = 4;

/** Matches scoring below this share of the best score are dropped as noise. */
const MIN_RELATIVE = 0.3;

/**
 * Score factors of Unity's docs, so a passing match in thousands of their pages does not outrank the project's or a
 * plugin's own docs; other collections count in full. On 34 queries about own docs, Unity's docs took the first place
 * 22 times at full weight and 3 times with these; lower ones cost queries about packages and Unity their first places.
 */
const WEIGHTS = { packages: 0.75, unity: 0.55 };

/** The most matches listed by title after the full sections. */
const MAX_TITLES = 10;

/** The most linked sections listed under "See also". */
const MAX_SEE_ALSO = 8;

/**
 * @typedef {object} Collection
 * @property {string} name `project`, `packages`, `unity`, `user` or a plugin name.
 * @property {string} root The folder its paths are relative to.
 * @property {string[]|null} folders The marked folders, or `null` for every documentation file of the project.
 */

/**
 * @typedef {import('./markdown').Section & { file: string, collection: Collection }} Entry
 */

/**
 * The Claude Code configuration folder: `CLAUDE_CONFIG_DIR`, else `~/.claude`.
 * @returns {string} The folder path.
 */
function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/**
 * Resolves a path so that paths of the same folder or file compare equal, ignoring case on Windows.
 * @param {string} p The path.
 * @returns {string} The key to compare or look up by; not for display.
 */
function pathKey(p) {
  const full = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

/**
 * Reads a folder's marker file.
 * @param {string} dir The folder that may hold `knowledge-index.json`.
 * @returns {string[]|null} The marked folders relative to `dir`, or `null` when there is no valid marker.
 */
function markerFolders(dir) {
  const folders = readJson(path.join(dir, MARKER))?.folders;
  return Array.isArray(folders) ? folders.filter(f => typeof f === 'string') : null;
}

/**
 * Lists the installed Claude Code plugins that apply to a project: a project or local install for this project wins
 * over the user install; plugins disabled in the user or project settings are left out.
 * @param {string} projectDir The project folder.
 * @param {string} cfg The Claude Code configuration folder.
 * @returns {Array<[string, string]>} Plugin name and install folder pairs.
 */
function installedPlugins(projectDir, cfg) {
  const installed = readJson(path.join(cfg, 'plugins', 'installed_plugins.json'))?.plugins ?? {};
  const enabled = {
    ...readJson(path.join(cfg, 'settings.json'))?.enabledPlugins,
    ...readJson(path.join(projectDir, '.claude', 'settings.json'))?.enabledPlugins,
    ...readJson(path.join(projectDir, '.claude', 'settings.local.json'))?.enabledPlugins,
  };
  const result = [];
  for (const [key, entries] of Object.entries(installed)) {
    if (enabled[key] === false || !Array.isArray(entries)) continue;
    const entry = entries.find(e => e.scope !== 'user' && e.projectPath && pathKey(e.projectPath) === pathKey(projectDir)) ??
      entries.find(e => e.scope === 'user');
    if (entry?.installPath) result.push([key.split('@')[0], entry.installPath]);
  }
  return result;
}

/**
 * The collections to search for a project: the project itself, the offline docs of its installed Unity packages and
 * of its Unity version, the configuration folder if it has a marker, and every applicable plugin with a marker. A
 * folder already in the list is not added twice.
 * @param {string} projectDir The project folder.
 * @returns {Collection[]} The collections, project first.
 */
function collections(projectDir) {
  const out = [];
  const add = (name, root, folders) => { if (!out.some(c => pathKey(c.root) === pathKey(root))) out.push({ name, root, folders }); };
  add('project', projectDir, markerFolders(projectDir));
  const cache = packageCache(projectDir);
  if (cache) add('packages', cache, fs.readdirSync(cache).map(p => `${p}/Documentation~`));
  const unity = unityDocs(projectDir)?.dir;
  // No folders to index: its pages are too many, so a search reads the few it needs.
  if (unity) add('unity', unity, []);
  const cfg = configDir();
  const userFolders = markerFolders(cfg);
  if (userFolders) add('user', cfg, userFolders);
  for (const [name, root] of installedPlugins(projectDir, cfg)) {
    const folders = markerFolders(root);
    if (folders) add(name, root, folders);
  }
  return out;
}

/**
 * Tells whether a path is a folder or a path inside it.
 * @param {string} root The folder.
 * @param {string} p The absolute path.
 * @returns {boolean} False for anything outside.
 */
function inside(root, p) {
  const rel = path.relative(root, p);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Lists a collection's documentation files ({@link EXTENSIONS}): the marked folders, else the project's tracked and
 * untracked-but-not-ignored files from git, else a walk of the project. Marked folders outside the collection root are ignored.
 * @param {Collection} c The collection.
 * @returns {string[]} Absolute file paths, at most {@link MAX_FILES}.
 */
function listFiles(c) {
  if (c.folders) {
    return c.folders.flatMap((f) => {
      const dir = path.resolve(c.root, f);
      return inside(c.root, dir) ? walk(dir) : [];
    }).slice(0, MAX_FILES);
  }
  return (gitFiles(c.root) ?? walk(c.root)).slice(0, MAX_FILES);
}

/**
 * Asks git for the documentation files under a folder and in its submodules, which honors `.gitignore`. Starts a
 * `git` process for the folder and one per submodule.
 * @param {string} root The folder.
 * @returns {string[]|null} Absolute paths, or `null` when git lists none, the folder is not in a git repository or git is missing.
 */
function gitFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', ...EXTENSIONS.map(e => `*${e}`)],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000, maxBuffer: 64 << 20 });
    const files = out.split('\0').filter(Boolean).map(f => path.join(root, f));
    // `--recurse-submodules` cannot list untracked files, so each submodule is asked on its own.
    for (const [, sub] of readText(path.join(root, '.gitmodules')).matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)) {
      const dir = path.resolve(root, sub);
      if (inside(root, dir) && pathKey(dir) !== pathKey(root)) files.push(...gitFiles(dir) ?? []);
    }
    // None can mean the folder is ignored by an enclosing repository (a plugin cache inside ~/.claude): walk it.
    return files.length ? files : null;
  } catch {
    return null;
  }
}

/**
 * Walks a folder for documentation files, skipping hidden entries and {@link SKIP_DIRS}.
 * @param {string} dir The folder.
 * @param {string[]} [out] The list to append to.
 * @returns {string[]} Absolute file paths; stops growing past {@link MAX_FILES}.
 */
function walk(dir, out = []) {
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const item of items) {
    if (out.length >= MAX_FILES) break;
    if (item.name.startsWith('.')) continue;
    const full = path.join(dir, item.name);
    if (item.isDirectory()) { if (!SKIP_DIRS.has(item.name)) walk(full, out); } else if (EXTENSIONS.includes(path.extname(item.name).toLowerCase())) out.push(full);
  }
  return out;
}

/**
 * Finds the identifiers in a query: words with an inner capital, dot or underscore (`NativeArray`, `Loop.Foo`).
 * @param {string} query The raw query.
 * @returns {string[]} The identifiers, matched case-sensitively against section text.
 */
function identifiers(query) {
  return words(query).filter(w => w.length >= 3 && /[a-z][A-Z]|[\w][._][\w]/.test(w));
}

/**
 * The text a section is ranked by. Headings count twice and the file path once, so a heading match outranks a passing
 * mention in a body.
 * @param {Entry} e The section.
 * @returns {string} The text.
 */
function searchText(e) {
  const trail = e.trail.join(' ');
  return `${trail} ${trail} ${path.relative(e.collection.root, e.file).replace(/\.[^.\\/]+$/, '')} ${e.text}`;
}

/**
 * Splits a query into words as written, keeping dotted names whole.
 * @param {string} query The raw query.
 * @returns {string[]} The words, without single letters (`T` in `NativeArray<T>`).
 */
function words(query) {
  return (query.match(/[A-Za-z_][\w.]*\w/g) ?? []);
}

/** Searchable documentation of one project, refreshed from disk before every query. */
class KnowledgeIndex {
  /**
   * Creates an empty index; files are read on the first {@link KnowledgeIndex#search}.
   * @param {string} projectDir The project folder.
   */
  constructor(projectDir) {
    /** @type {string} The project folder. */
    this.projectDir = projectDir;
    /** @type {Map<string, {mtimeMs: number, size: number, sections: import('./markdown').Section[]}>} Parsed files. */
    this.files = new Map();
    /** @type {Entry[]} Every indexed section. */
    this.entries = [];
    /** @type {Map<string, Entry[]>} The sections of each file by {@link pathKey}, to resolve links. */
    this.byFile = new Map();
    /** @type {Collection[]} The collections of the last refresh. */
    this.collections = [];
    /** @type {Bm25|null} The ranking over {@link KnowledgeIndex#entries}. */
    this.bm25 = null;
    /** @type {UnityPages|null} Unity's own docs, loaded by the first search that includes them. */
    this.unity = null;
    /** @type {boolean} Whether an answer already said that Unity's own docs are not installed. */
    this.noted = false;
    /** @type {Promise<void>} The last queued refresh; refreshes run one at a time. */
    this.queue = Promise.resolve();
  }

  /**
   * Re-lists every collection and re-parses files whose size or modification time changed; rebuilds the ranking only
   * when something changed. Waits for a refresh already running. Reads files and may start a `git` process.
   * @returns {Promise<void>} Settles when the index is current.
   */
  refresh() {
    const run = this.queue.then(() => this.load());
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * Does the work of {@link KnowledgeIndex#refresh}; never runs twice at once.
   * @returns {Promise<void>} Settles when the index is current.
   */
  async load() {
    const cols = collections(this.projectDir);
    let changed = !this.bm25 || JSON.stringify(cols) !== JSON.stringify(this.collections);
    const fresh = new Map();
    const owner = new Map();
    for (const c of cols) {
      for (const file of listFiles(c)) {
        if (fresh.has(file)) continue;
        let st;
        try { st = fs.statSync(file); } catch { continue; }
        let f = this.files.get(file);
        if (!f || f.mtimeMs !== st.mtimeMs || f.size !== st.size) {
          changed = true;
          // Reading asynchronously lets the server answer `initialize` while a first load of many files runs.
          try { f = { mtimeMs: st.mtimeMs, size: st.size, sections: await parseFile(file, await fs.promises.readFile(file)) }; } catch { continue; }
        }
        fresh.set(file, f);
        owner.set(file, c);
      }
    }
    if (fresh.size !== this.files.size) changed = true;
    this.files = fresh;
    this.collections = cols;
    if (!changed) return;
    this.byFile = new Map();
    for (const [file, f] of fresh) this.byFile.set(pathKey(file), f.sections.map(s => ({ ...s, file, collection: owner.get(file) })));
    this.entries = [...this.byFile.values()].flat();
    this.bm25 = new Bm25(this.entries.map(searchText));
  }

  /**
   * Searches the indexed sections and assembles an answer that fits a token budget: the best sections whole, the
   * rest by title and line range, then sections the returned ones link to. A section never gets cut.
   * @param {string} query What to look up, in the words the docs would use.
   * @param {object} [options] Search options.
   * @param {string} [options.scope] Only this collection: `project`, `packages`, `unity`, `user` or a plugin name.
   * @param {number} [options.maxTokens] The approximate answer size in tokens; default {@link DEFAULT_TOKENS}.
   * @param {'sections'|'titles'} [options.detail] `titles` lists matches without their text.
   * @returns {Promise<string>} The answer text, or a message saying nothing matched.
   */
  async search(query, { scope, maxTokens = DEFAULT_TOKENS, detail = 'sections' } = {}) {
    await this.refresh();
    const names = this.collections.map(c => c.name);
    const note = this.missingDocsNote();
    if (scope && !names.includes(scope)) return `Unknown scope "${scope}". Scopes: ${names.join(', ')}.${note}`;
    const ids = identifiers(query);
    const tokens = tokenize(query);
    const named = words(query);
    const unseen = new Set(ids);
    const ranked = [];
    const rank = (e, i, score) => {
      if (scope && e.collection.name !== scope) return;
      const body = `${e.trail.join(' ')}\n${e.text}`;
      const found = ids.filter(id => body.includes(id));
      for (const id of found) unseen.delete(id);
      // The page of an API the query names is no passing match. A query of little more than the name wants that page first.
      const first = e.exact === true && named.length <= 2 && e.trail.length === 1;
      ranked.push({ e, i, first, score: score * (e.exact ? 1 : WEIGHTS[e.collection.name] ?? 1) * (1 + 0.5 * found.length) });
    };
    for (const [i, score] of this.bm25.scores(tokens)) rank(this.entries[i], i, score);
    const unity = this.collections.find(c => c.name === 'unity');
    if (unity && (!scope || scope === 'unity')) {
      if (this.unity?.dir !== unity.root) this.unity = new UnityPages(unity.root);
      for (const s of this.unity.sections(tokens, named)) {
        const e = { ...s, collection: unity };
        rank(e, this.entries.length, this.bm25.scoreText(tokens, searchText(e)));
      }
    }
    const best = ranked.reduce((max, h) => Math.max(max, h.score), 0);
    ranked.sort((a, b) => b.first - a.first || b.score - a.score || a.i - b.i);
    if (!ranked.length) {
      return `No match for "${query}" in ${this.entries.length} sections of ${this.files.size} files (scopes: ${names.join(', ')}). ` +
        `Try other words, or grep for an exact string.${note}`;
    }
    const hits = ranked.filter(h => h.first || h.score >= best * MIN_RELATIVE);
    let budget = Math.max(200, maxTokens) * CHARS_PER_TOKEN;
    const full = [];
    const fullEntries = [];
    const titles = [];
    for (const { e } of hits) {
      const block = `## ${this.heading(e)}\n${this.where(e)}\n${e.text}\n`;
      if (detail !== 'titles' && block.length <= budget) {
        full.push(block);
        fullEntries.push(e);
        budget -= block.length;
      } else if (titles.length < MAX_TITLES) {
        const size = Math.ceil(e.text.length / CHARS_PER_TOKEN);
        titles.push(`- ${this.heading(e)}: ${this.where(e)} (~${size} tokens)`);
      }
    }
    const shown = new Set(hits.map(h => h.e));
    const seeAlso = this.linked(fullEntries, shown)
      .map(e => `- ${this.heading(e)}: ${this.where(e)}`);
    const parts = [...full];
    if (unseen.size) {
      parts.unshift(`No result contains ${[...unseen].join(' or ')}: it may not exist in the installed versions, or its package ` +
        'or docs are not installed. The matches below are only similar.\n');
    }
    if (titles.length) parts.push(`${full.length ? 'More matches' : 'Matches'} (read the lines if needed):\n${titles.join('\n')}`);
    if (seeAlso.length) parts.push(`See also (linked from the sections above):\n${seeAlso.join('\n')}`);
    return parts.join('\n') + note;
  }

  /**
   * Says, once per index, how to install Unity's own docs when a Unity project's version has none on this machine.
   * @returns {string} The line to end an answer with, or nothing.
   */
  missingDocsNote() {
    const unity = this.noted ? null : unityDocs(this.projectDir);
    if (!unity || unity.dir) return '';
    this.noted = true;
    return `\nNote: Unity ${unity.version}'s own docs (Manual, Scripting Reference) are not installed, so they were not searched. ` +
      'To add them: Unity Hub > Installs > Manage > Manage modules > Documentation, or unpack ' +
      `https://cloudmedia-docs.unity3d.com/docscloudstorage/en/${unity.version}/UnityDocumentation.zip ` +
      `into the Editor's ${process.platform === 'darwin' ? 'install' : 'Editor/Data'} folder.`;
  }

  /**
   * Resolves the links of some sections to indexed sections not shown yet.
   * @param {Entry[]} from The sections whose links to follow.
   * @param {Set<Entry>} shown Sections already in the answer; also receives the linked ones.
   * @returns {Entry[]} The linked sections, at most {@link MAX_SEE_ALSO}.
   */
  linked(from, shown) {
    const out = [];
    for (const e of from) {
      for (const target of e.links) {
        if (out.length >= MAX_SEE_ALSO) return out;
        const [file, anchor] = target.split('#');
        const abs = file ? path.resolve(path.dirname(e.file), decodeURI(file)) : e.file;
        const sections = this.byFile.get(pathKey(abs)) ?? [];
        const hit = (anchor && sections.find(x => x.slug === anchor.toLowerCase())) || sections[0];
        if (hit && !shown.has(hit)) { shown.add(hit); out.push(hit); }
      }
    }
    return out;
  }

  /**
   * A section's heading trail for display.
   * @param {Entry} e The section.
   * @returns {string} The headings joined by ` > `, or the file name for text before the first heading.
   */
  heading(e) {
    return e.trail.join(' > ') || path.basename(e.file);
  }

  /**
   * Where a section is, ready for the Read tool: files in the project folder relative to it, others absolute.
   * @param {Entry} e The section.
   * @returns {string} `path:line-endLine`, or `path page n` for a PDF page, with forward slashes.
   */
  where(e) {
    const rel = path.relative(this.projectDir, e.file);
    const file = (rel.startsWith('..') || path.isAbsolute(rel) ? e.file : rel).replace(/\\/g, '/');
    return e.unit === 'page' ? `${file} page ${e.line}` : `${file}:${e.line}-${e.endLine}`;
  }
}

module.exports = { KnowledgeIndex, collections, listFiles, MARKER, DEFAULT_TOKENS };
