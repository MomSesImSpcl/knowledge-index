// Summarizes one headless Claude Code run (stream-json output) for scripts/live-test.sh.
// Usage: node live-test-summary.js <run.jsonl> <label>
const fs = require('fs');

/**
 * Prints a run's turns, tokens and cost, the tools it called in order, and the start of its answer.
 * @param {string} file The stream-json file `claude -p --output-format stream-json --verbose` wrote.
 * @param {string} label The name printed at the start of the summary line.
 */
function summarize(file, label) {
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  const tools = [];
  for (const m of lines) {
    if (m.type !== 'assistant') continue;
    for (const c of m.message?.content ?? []) {
      if (c.type === 'tool_use') tools.push(`${c.name.replace(/^mcp__.*__/, '')}(${JSON.stringify(c.input).slice(0, 70)})`);
    }
  }
  const r = lines.find(m => m.type === 'result') ?? {};
  const u = r.usage ?? {};
  console.log(`${label} | turns ${r.num_turns} | cost $${(r.total_cost_usd ?? 0).toFixed(4)} | in ${u.input_tokens} ` +
    `cacheRead ${u.cache_read_input_tokens} cacheWrite ${u.cache_creation_input_tokens} out ${u.output_tokens}`);
  console.log(`  tools: ${tools.join(' -> ') || 'none'}`);
  console.log(`  answer: ${String(r.result ?? '').replace(/\s+/g, ' ').slice(0, 260)}`);
}

summarize(process.argv[2], process.argv[3]);
