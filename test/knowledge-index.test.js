// Tests for the section parser, collection discovery, budgeted search and the MCP server. Run: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseSections } = require('../src/markdown');
const { KnowledgeIndex, collections } = require('../src/index');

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

test('collections find the project, the user marker and enabled plugins with markers only', () => {
  const project = tree({ 'README.md': '# Readme\nzebra\n' });
  process.env.CLAUDE_CONFIG_DIR = config(project);
  assert.deepStrictEqual(collections(project).map(c => c.name), ['project', 'user', 'good']);
});

test('search returns whole sections within the budget, titles past it, and linked sections', () => {
  const big = 'zebra filler '.repeat(400);
  const project = tree({
    'docs/a.md': '# Alpha\n## Zebra crossing\nZebra rules: stop at the zebra. See [beta](b.md#details).\n',
    'docs/b.md': '# Beta\n## Details\nBeta details.\n',
    'docs/big.md': `# Big\n## Zebra essay\n${big}\n`,
  });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  const out = index.search('zebra crossing', { maxTokens: 300 });
  assert.match(out, /^## Alpha > Zebra crossing\ndocs\/a\.md:2-3\n/);
  assert.doesNotMatch(out, /filler/);
  assert.match(out, /- Big > Zebra essay: docs\/big\.md:2-3 \(~\d+ tokens\)/);
  assert.match(out, /See also[^]*Beta > Details: docs\/b\.md:2-3/);
  assert.match(index.search('zebra', { detail: 'titles' }), /^Matches/);
  assert.match(index.search('nothing-here-at-all'), /^No match/);
});

test('scope limits results to one collection and exact identifiers rank first', () => {
  const project = tree({
    'a.md': '# Arrays\nA native array of items, native and array.\n',
    'b.md': '# Containers\nUse NativeArray here.\n',
  });
  process.env.CLAUDE_CONFIG_DIR = config(project);
  const index = new KnowledgeIndex(project);
  assert.match(index.search('NativeArray'), /^## Containers/);
  assert.match(index.search('zebra', { scope: 'good' }), /Pooling/);
  assert.doesNotMatch(index.search('zebra', { scope: 'good' }), /Style/);
  assert.match(index.search('zebra', { scope: 'nope' }), /^Unknown scope "nope"\. Scopes: project, user, good\./);
});

test('index refreshes changed files between queries', () => {
  const project = tree({ 'a.md': '# A\nold words\n' });
  process.env.CLAUDE_CONFIG_DIR = tree({});
  const index = new KnowledgeIndex(project);
  assert.match(index.search('old'), /old words/);
  fs.writeFileSync(path.join(project, 'a.md'), '# A\nfresh content here\n');
  assert.match(index.search('fresh'), /fresh content/);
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
  assert.strictEqual(replies[1].result.tools[0].name, 'search_knowledge');
  assert.match(replies[2].result.content[0].text, /^## Guide\na\.md:1-2\nHow to bake zebra bread\./);
});
