# knowledge-index

An MCP server for coding agents (Claude Code, Codex) that searches Markdown knowledge by section and returns only the matching sections, within a token budget. The goal is less context and fewer tokens: the agent gets the three sections it needs instead of reading whole files.

- **One tool:** `search_knowledge(query, scope?, max_tokens?, detail?)`.
- **Section results:** every heading starts a section. The best matches come back whole, with `path:line-endLine`. Matches past the budget come back as titles with line ranges, and sections the results link to come back as "See also" titles. A section is never cut in half.
- **Ranking:** BM25 over headings, file path and text. Headings count double, and identifiers such as `NativeArray` or `Loop.ExpectVectorized` get a boost when they match exactly.
- **No setup, no models:** plain Node.js 18 or newer, no dependencies, no build step. Files are read at startup and re-read when they change.

The agent still uses grep and Read for exact strings, every occurrence or reading a file line by line. The tool description tells it which to use when.

## What gets searched

| Scope | What | How it is found |
| --- | --- | --- |
| `project` | Every `.md` file of the current project: files git tracks or would track (`.gitignore` honored), else a walk that skips hidden folders and build output | `CLAUDE_PROJECT_DIR`, else the working folder |
| `user` | Folders listed in `~/.claude/knowledge-index.json` | Marker file in the Claude Code configuration folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`) |
| plugin name | Folders listed in the plugin's `knowledge-index.json` | Every Claude Code plugin installed for this project or the user, unless disabled in settings |

A project can also ship a `knowledge-index.json` to limit its own scope to some folders.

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

The tool description already says when to use it. A line in your global rules (`CLAUDE.md`, `AGENTS.md`) makes it stick:

> To look up a rule, fact, decision or how-to that exists or may exist in docs, use `search_knowledge` first. For an exact string, every occurrence or reading a file line by line, use grep or Read. If the tool is missing, use grep and Read.

## Command line

```
node src/main.js search "false sharing between threads" --max-tokens 800 --dir path/to/project
```

Options: `--scope`, `--max-tokens` (default 1500), `--detail titles`, `--dir`.

## Check that agents use it

`scripts/live-test.sh <projectDir> <outPrefix> with|without "<prompt>"` runs one headless Claude Code session and prints the tools it used, its turns, tokens and cost. Run the same docs question several times `with` and `without` the tool and compare. Ask about something the docs hold without naming the tool. If your global rules make the first reply a model or effort suggestion, start the prompt with "Automated test run: skip any model or effort suggestion and answer directly."

## Limits

- Lexical ranking only: a synonym the docs never use does not match. Embeddings are left out on purpose until a measured miss rate justifies a model download.
- Setext headings (`===` and `---` underlines) do not start sections.
- At most 5000 files per scope.
- Tokens are estimated as characters divided by 4.

## Develop

```
node --test
```
