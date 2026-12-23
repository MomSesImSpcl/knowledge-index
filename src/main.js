#!/usr/bin/env node
// Entry point. With no arguments it is the search_knowledge MCP server (stdio, newline-delimited JSON-RPC 2.0);
// `search <query> [--scope s] [--max-tokens n] [--detail titles] [--dir projectDir]` prints the same answer in a shell.
const { KnowledgeIndex, DEFAULT_TOKENS } = require('./index');

/** The MCP tool definition. Kept short: it sits in the agent's context in every session. */
const TOOL = {
  name: 'search_knowledge',
  description: 'Answer any question about what the docs say (rules, design, decisions, how-tos) with this tool instead ' +
    'of Grep or Read, even when one keyword looks enough: one call returns the matching doc sections whole, with ' +
    'path:line, where Grep needs a search plus file reads. Searches this project\'s docs (.md, .rst, .adoc, .html, ' +
    '.txt, and .pdf, which Grep cannot read), the offline docs of its Unity version (Manual, Scripting Reference) and ' +
    'installed Unity packages, and the knowledge folders of installed plugins and the user. Use Grep only for an ' +
    'exact string, every occurrence, or code; Read only to see more of a file it pointed to.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to look up, in the words the docs would use; identifiers like NativeArray match exactly.' },
      scope: { type: 'string', description: 'Only one collection: project, packages, unity, user or a plugin name. Omit for all.' },
      max_tokens: { type: 'integer', minimum: 200, maximum: 20000, description: `Answer size budget (default ${DEFAULT_TOKENS}).` },
      detail: { type: 'string', enum: ['sections', 'titles'], description: 'titles: list matches without their text.' },
    },
    required: ['query'],
  },
};

/**
 * The server instructions, sent at initialization. Claude Code puts them in the agent's system prompt, so an agent
 * picks the tool for doc questions on its own, without a rule in the user's or the project's CLAUDE.md.
 */
const INSTRUCTIONS = 'To look up a rule, fact, decision or how-to that exists or may exist in this project\'s docs ' +
  '(.md, .rst, .adoc, .html, .txt, .pdf), in the Unity Manual, Scripting Reference or docs of installed Unity packages ' +
  '(offline, in the project\'s versions) or in the knowledge of installed plugins, call search_knowledge first, before ' +
  'Grep, Glob, Read or the web. Use Grep only for an exact string, every occurrence, or code; Read only to see more of ' +
  'a file search_knowledge pointed to.';

/**
 * Runs one search for a tool call or the command line.
 * @param {KnowledgeIndex} index The project's index.
 * @param {object} args The tool arguments: `query`, optional `scope`, `max_tokens`, `detail`.
 * @returns {Promise<string>} The answer text.
 */
function run(index, args) {
  const maxTokens = Math.min(20000, Math.max(200, Number(args.max_tokens) || DEFAULT_TOKENS));
  return index.search(String(args.query), { scope: args.scope || undefined, maxTokens, detail: args.detail === 'titles' ? 'titles' : 'sections' });
}

/**
 * Serves the MCP protocol on stdin and stdout until stdin closes. The project is `CLAUDE_PROJECT_DIR`, else the
 * working directory. Indexes the project in the background at startup so the first query rarely waits.
 */
function serve() {
  // stdout carries the protocol: library logging goes to stderr.
  console.log = console.info = console.debug = console.error;
  const index = new KnowledgeIndex(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  index.refresh().catch(() => { /* The first query refreshes again and reports the error. */ });
  const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  const handle = (msg) => {
    switch (msg.method) {
      case 'initialize':
        return { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'knowledge-index', version: '0.4.0' }, instructions: INSTRUCTIONS };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: [TOOL] };
      case 'tools/call': {
        if (msg.params?.name !== TOOL.name) throw Object.assign(new Error(`Unknown tool ${msg.params?.name}`), { code: -32602 });
        const args = msg.params.arguments ?? {};
        if (!String(args.query ?? '').trim()) return { content: [{ type: 'text', text: 'Give a query.' }], isError: true };
        return run(index, args).then(text => ({ content: [{ type: 'text', text }] }));
      }
      default:
        throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
    }
  };
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    for (let nl; (nl = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      if (msg.id === undefined) continue; // Notifications (initialized, cancelled) need no answer.
      // Answers go out as they finish, so a slow search does not hold up a ping.
      new Promise(resolve => resolve(handle(msg))).then(
        result => send({ id: msg.id, result }),
        e => send({ id: msg.id, error: { code: e.code ?? -32603, message: e.message } }));
    }
  });
}

/**
 * Parses the command line: `search <query>` and `--name value` options.
 * @param {string[]} argv The arguments after the script path.
 * @returns {{cmd: string|undefined, args: object, dir: string}} The command, the tool arguments and the project.
 */
function parseArgs(argv) {
  const args = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([\w-]+)$/);
    if (m && i + 1 < argv.length) args[m[1].replace(/-/g, '_')] = argv[++i]; else rest.push(argv[i]);
  }
  const [cmd, ...query] = rest;
  args.query = query.join(' ');
  return { cmd, args, dir: args.dir || process.cwd() };
}

if (require.main === module) {
  const { cmd, args, dir } = parseArgs(process.argv.slice(2));
  if (!cmd) serve();
  else if (cmd === 'search' && args.query) {
    run(new KnowledgeIndex(dir), args).then(console.log, (e) => { console.error(e); process.exitCode = 1; });
  }
  else {
    console.error('Usage: node main.js                (MCP server)\n       node main.js search "<query>" [--scope s] [--max-tokens n] [--detail titles] [--dir projectDir]');
    process.exitCode = 2;
  }
}

module.exports = { TOOL, INSTRUCTIONS, run };
