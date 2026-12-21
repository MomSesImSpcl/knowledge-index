#!/bin/bash
# Runs one headless Claude Code session and prints which tools it used, its turns, tokens and cost, to check that an
# agent picks search_knowledge on its own and what that saves.
#
# Arguments:
#   $1  Project folder the session runs in.
#   $2  Output file prefix for the raw stream (a .jsonl and a .err file are written).
#   $3  `with` (search_knowledge allowed) or `without` (search_knowledge denied).
#   $4  The prompt. Do not name the tool: the point is whether the agent picks it.
# Outputs:
#   One summary line, the tools used in order, and the start of the answer.
# Requires a signed-in `claude` CLI and `node`. Each run costs tokens.
set -u
dir=$1
out=$2
mode=$3
prompt=$4
tool=mcp__plugin_knowledge-index_knowledge-index__search_knowledge
if [ "$mode" = with ]; then
  allow=(--allowedTools "$tool,Read,Grep,Glob")
else
  allow=(--allowedTools "Read,Grep,Glob" --disallowedTools "$tool")
fi
(cd "$dir" && claude -p "$prompt" --output-format stream-json --verbose --max-turns 10 "${allow[@]}") > "$out.jsonl" 2> "$out.err"
node "$(dirname "$0")/live-test-summary.js" "$out.jsonl" "$(basename "$out") ($mode)"
