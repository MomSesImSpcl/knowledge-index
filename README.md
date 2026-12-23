# knowledge-index

Lookup tools for coding agents, in one Claude Code plugin marketplace: the `knowledge-index` doc search below, and optional [language server plugins](#language-servers) for C#, Markdown, JSON and YAML.

An MCP server for coding agents (Claude Code, Codex) that searches documentation by section (Markdown, reStructuredText, AsciiDoc, HTML, plain text and PDF) and returns only the matching sections, within a token budget. The goal is less context and fewer tokens: the agent gets the three sections it needs instead of reading whole files.

- **One tool:** `search_knowledge(query, scope?, max_tokens?, detail?)`.
- **Section results:** every heading starts a section ([Formats](#formats) says what a section is in each format). The best matches come back whole, with `path:line-endLine`. Matches past the budget come back as titles with line ranges, and sections the results link to come back as "See also" titles. A section is never cut in half.
- **Ranking:** BM25 over headings, file path and text. Headings count double, and identifiers such as `NativeArray` or `Loop.ExpectVectorized` get a boost when they match exactly. A query that is just the name of a Unity API, such as `Mesh` or `NativeArray<T>`, returns that API's page first. If no result contains an identifier, the answer says so, because the API may not exist in the installed versions.
- **Unity projects:** the offline docs of the project's Unity version and of its installed packages are part of every search, in the versions the project uses ([Unity docs](#unity-docs)).
- **No setup, no models:** plain Node.js 18 or newer, no `npm install`, no build step. Project docs are read at startup and re-read when they change; package and plugin docs are read once per version ([Saved indexes](#saved-indexes)). PDF text comes from Mozilla's PDF.js, vendored in [vendor/unpdf](vendor/unpdf/README.md) and loaded only when a project has PDFs.

The agent still uses grep and Read for exact strings, every occurrence or reading a file line by line. The tool description tells it which to use when, and that grep cannot read PDFs.

## Formats

| Format | Extensions | A section is |
| --- | --- | --- |
| Markdown | `.md`, `.mdx`, `.markdown` | A `#` heading and its text |
| reStructuredText | `.rst` | A title with an underline, or an overline and underline, and its text |
| AsciiDoc | `.adoc` | A `==` (or `##`) title and its text; titles inside delimited blocks are text |
| HTML | `.html`, `.htm` | An `h1` to `h6` heading and its text, tags removed, code indentation kept, a table row on one line with ` \| ` between the cells; scripts, styles, the head and `nav` menus are dropped |
| Plain text | `.txt` | The whole file |
| PDF | `.pdf` | One page of the text layer, titled by the outline (bookmark) entry it falls under; results point at `path page n`, for the Read tool's `pages` option |

## What gets searched

| Scope | What | How it is found |
| --- | --- | --- |
| `project` | Every documentation file ([Formats](#formats)) of the current project: files git tracks or would track (`.gitignore` honored), its submodules included, else a walk that skips hidden folders and build output | `CLAUDE_PROJECT_DIR`, else the working folder |
| `packages` | Unity projects: every documentation file of the installed packages | `Library/PackageCache/<package>/Documentation~` ([Unity docs](#unity-docs)) |
| `unity` | Unity projects: the Manual and Scripting Reference of the project's Unity version | The Editor's offline documentation module ([Unity docs](#unity-docs)) |
| `user` | Folders listed in `~/.claude/knowledge-index.json` | Marker file in the Claude Code configuration folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`) |
| plugin name | Folders listed in the plugin's `knowledge-index.json` | Every Claude Code plugin installed for this project or the user, unless disabled in settings |

A project can also ship a `knowledge-index.json` to limit its own scope to some folders.

Every scope is part of every search unless the agent asks for one.

### Unity docs

Nothing to set up: a project folder with `Library/PackageCache` or `ProjectSettings/ProjectVersion.txt` is enough.

- **Packages:** Unity unpacks a package's docs when it installs the package. Installing, updating or removing one shows in the next search. A git worktree that was never opened in Unity uses the packages of its main checkout.
- **Manual and Scripting Reference:** the optional documentation module of the Editor. The tool looks for it in the Editor that last opened the project (`Library/EditorInstance.json`), the Editor the generated `.csproj` files point to, then the Unity Hub's install folders. It uses only docs of the project's own version, such as 6000.0 for 6000.0.23f1, never those of another one.
- **Not installed?** The first answer of a session says so. In the Unity Hub: Installs > Manage > Manage modules > Documentation. Or unpack `https://cloudmedia-docs.unity3d.com/docscloudstorage/en/<version>/UnityDocumentation.zip` (up to 600 MB, `<version>` like `6000.0`) into the Editor's `Editor/Data` folder, on macOS into the folder that holds `Unity.app`. The tool never downloads anything.
- **Ranking:** package docs score times 0.75 and Unity's own docs times 0.55, so they do not bury the project's docs.
- **Cost:** the module has about 55,000 pages. The first search that needs them ranks the page index Unity ships with it and saves the result ([Saved indexes](#saved-indexes)); that takes 1 to 3 seconds, once per Editor version. A query then reads the 10 best pages.

### Saved indexes

Docs that only change with their version are indexed once and saved in `~/.cache/knowledge-index` (`$XDG_CACHE_HOME/knowledge-index` if that is set): Unity packages, plugins in Claude Code's plugin cache and Unity's page list. All sessions and projects share these files. A search reads the few pieces it needs from them, so the docs do not fill the memory, and there is no limit on their number.

- **Updates:** a new package or plugin version gets a new file. Docs changed by hand inside a package or an installed plugin are picked up by the next session.
- **Cleanup:** a file no session opened for 30 days is deleted. Deleting the folder is safe at any time while no session runs; the next one makes it again.
- **Not saved:** the project's own docs, the `user` folders and plugins installed from elsewhere. They stay in memory and are checked for changes before every search.
- **Very large projects:** above 100 million characters of docs, or 200,000 folder entries without git, the rest is left out and every answer names the first path that was. List the folders to search in a [marker file](#the-marker-file) then.

### The marker file

A plugin, a project or the user's configuration folder marks its knowledge by putting `knowledge-index.json` in its root:

```json
{ "folders": ["knowledge", "docs"] }
```

Folders are relative to the marker file and must stay inside its folder. Nothing else needs to be set up: installing the plugin is enough.

## Install

Install once per machine, for your user. Every project then has the tool, with nothing to add per project and no second download.

### Claude Code

```
/plugin marketplace add MomSesImSpcl/knowledge-index
/plugin install knowledge-index@knowledge-index
```

Or in `~/.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "knowledge-index": { "source": { "source": "github", "repo": "MomSesImSpcl/knowledge-index" } }
  },
  "enabledPlugins": { "knowledge-index@knowledge-index": true }
}
```

A project that lists the same plugin in its own `.claude/settings.json` uses the same installed copy. Do not also add the server to a project `.mcp.json`: that would start a second server.

### Codex

Clone the repository once, then add it to `~/.codex/config.toml`:

```toml
[mcp_servers.knowledge-index]
command = "node"
args = ["/path/to/knowledge-index/src/main.js"]
```

Codex sees the `project` scope and the `user` marker. Plugin markers are found through Claude Code's plugin list only.

## Tell the agent when to use it

Nothing to set up: at startup the server sends instructions saying to call `search_knowledge` first for doc questions, and Claude Code puts them in the agent's system prompt. The tool description says the same. In a test without any user or project rule about the tool, agents called it first for Markdown, PDF, Unity Manual and Unity package questions.

If an agent still reaches for grep first, a line in your global rules (`CLAUDE.md`, `AGENTS.md`) helps:

> To look up a rule, fact, decision or how-to that exists or may exist in docs, use `search_knowledge` first. For an exact string, every occurrence or reading a file line by line, use grep or Read. If the tool is missing, use grep and Read.

## Command line

```
node src/main.js search "false sharing between threads" --max-tokens 800 --dir path/to/project
```

Options: `--scope`, `--max-tokens` (default 1500), `--detail titles`, `--dir`.

## Check that agents use it

`scripts/live-test.sh <projectDir> <outPrefix> with|without "<prompt>"` runs one headless Claude Code session and prints the tools it used, its turns, tokens and cost. Run the same docs question several times `with` and `without` the tool and compare. Ask about something the docs hold without naming the tool. If your global rules make the first reply a model or effort suggestion, start the prompt with "Automated test run: skip any model or effort suggestion and answer directly."

## Language servers

Optional plugins in the same marketplace, one per language. They give Claude Code's `LSP` tool (go to definition, find references, hover, symbols) and send compiler diagnostics to the agent after each edit. They only configure Claude Code: each server must be installed and on `PATH`. They moved here from the `code-intel` repository.

| Plugin | Server | Files | Needs |
| --- | --- | --- | --- |
| `csharp-lsp` | csharp-ls | `.cs` | .NET SDK |
| `markdown-lsp` | marksman | `.md`, `.markdown` | winget, brew or snap |
| `json-lsp` | vscode-json-language-server | `.json` | Node.js (npm) |
| `yaml-lsp` | yaml-language-server | `.yaml`, `.yml` | Node.js (npm) |

Each plugin's `requirements.json` holds its server command and the install command per OS.

### Add them to a project

Steps for an agent; run commands from the project root and stop if one fails.

1. **Pick the plugins** whose files the project has (table above).
2. **Edit the project's `.claude/settings.json`** (create it if missing). Merge, do not overwrite existing keys. One line per picked plugin:
   ```json
   {
     "extraKnownMarketplaces": {
       "knowledge-index": { "source": { "source": "github", "repo": "MomSesImSpcl/knowledge-index" } }
     },
     "enabledPlugins": {
       "csharp-lsp@knowledge-index": true
     }
   }
   ```
3. **Install the servers** with PowerShell 7, from a clone of this repository: `pwsh <knowledge-index>/setup-lsp.ps1 -RepoPath .`. It installs only servers not yet on `PATH`. Open a new shell afterwards so `PATH` updates.
4. **Check:** `pwsh <knowledge-index>/setup-lsp.ps1 -RepoPath . -Check` must print `ok` for every plugin and exit 0.
5. **Install the plugins in Claude Code:** `claude plugin marketplace add MomSesImSpcl/knowledge-index`, then `claude plugin install <plugin>@knowledge-index` for each. Restart Claude Code in the project and accept the workspace trust prompt.

### When agents use them

Nothing to set up. Claude Code sends diagnostics to the agent after each edit. For lookups, each plugin's `SessionStart` hook (`hooks/hooks.json`) tells the agent that its files have the `LSP` tool, how to load it when Claude Code defers it, and when it beats text search: a name that also appears in comments, strings or other types, overloads, what a rename or signature change affects, or the type of an expression. For a name grep finds cleanly, the agent stays with Grep.

Measured in headless Claude Code on a small Unity project (8 C# files, with Unity's generated `.csproj`), with no user or project rule about the tool:

| Hint | "Where is class X used?" | "Which code calls X's methods?" | "What must change if I swap a constructor's parameters?" |
| --- | --- | --- | --- |
| None | Grep 3/3, 2 turns, $0.13 | Grep 2/2, 3 turns, $0.17 | not run |
| "Use LSP before Grep" | LSP 3/3, 4 turns, $0.20 | LSP 1/2, 4-6 turns, $0.22 | not run |
| When text search falls short (shipped) | Grep 2/2, 2 turns, $0.13 | Grep 2/2, 3 turns, $0.15 | LSP 1/2, 3 turns, $0.15 |

All answers listed the same lines. On a project this small, grep is enough for clean names, so the shipped hint keeps those lookups as cheap as without it. Larger projects, with more shared names, were not measured.

csharp-ls needs a `.csproj` or `.sln`. Unity generates them in the project root, but they are gitignored, so a fresh clone or a git worktree has none until the Unity Editor (or Assets > Open C# Project) generates them. Without them, every `LSP` call fails and the agent falls back to Grep.

### Moving from code-intel

Replace `code-intel` with `knowledge-index` in `extraKnownMarketplaces` and in each `<plugin>@code-intel` entry, then `claude plugin install <plugin>@knowledge-index` and `claude plugin uninstall <plugin>@code-intel`. `setup-lsp.ps1` reads both names.

## Limits

- Lexical ranking only: a synonym the docs never use does not match. Embeddings are left out on purpose until a measured miss rate justifies a model download.
- Setext headings (`===` and `---` underlines) do not start sections in Markdown.
- PDFs: only the text layer is read, so scanned pages without one are not searchable (no OCR). Encrypted PDFs are skipped. PDFs are parsed again each time the server starts, in the background: a 25-page manual took about a second.
- HTML: menus that are not in a `nav` element are indexed with every page. Only common named entities (`&amp;`, `&nbsp;` and the like) and numeric ones are decoded.
- Links in reStructuredText and AsciiDoc are not followed for "See also".
- A `.txt` file is one section: a long one comes back as a title with its line range.
- Unity docs are found only when the project folder is the root of the Unity project, not a folder above it. Packages referenced by a path outside the project (`file:`) are not searched. Manual pages are found by their title and text, Scripting Reference pages by their title and summary. Finding the docs was checked on Windows; the macOS and Linux folders follow Unity's module lists.
- A search checks every project doc for changes, which takes about 0.1 ms per file on Windows. Tens of thousands of project docs make each search take seconds.
- Tokens are estimated as characters divided by 4.

## Develop

```
node --test
node scripts/quality.js <Unity project>
```

The second command measures search quality: how often the expected page of the queries in `scripts/quality-queries.json` comes first or in the first 3 or 5 results. It needs a Unity 6 project with the offline docs installed. Run it before and after a change to the ranking; a second argument, the `src` folder of another checkout, measures that version.

To update PDF.js, follow [vendor/unpdf/README.md](vendor/unpdf/README.md).
