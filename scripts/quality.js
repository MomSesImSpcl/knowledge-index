// Measures search quality on a real project: how often the expected page of each query in quality-queries.json comes
// first or in the first 3 or 5 results. Needs a Unity 6 project whose Editor docs and packages are installed, and the
// unity-handbook plugin; queries whose scope is missing are left out.
// Usage: node scripts/quality.js <projectDir> [src folder of another version to compare]
const path = require('path');
const queries = require('./quality-queries.json');
const { KnowledgeIndex } = require(path.resolve(process.argv[3] ?? path.join(__dirname, '../src'), 'index.js'));

/** The scope that must be there for a group of queries. */
const SCOPE = { api: 'unity', unity: 'unity', packages: 'packages', 'unity-handbook': 'unity-handbook' };

(async () => {
  const index = new KnowledgeIndex(process.argv[2] ?? '.');
  await index.refresh();
  const misses = [];
  for (const [group, list] of Object.entries(queries)) {
    if (!index.collections.some(c => c.name === SCOPE[group])) { console.log(`${group}: scope missing, left out`); continue; }
    const ranks = [];
    for (const [query, expected] of list) {
      const answer = await index.search(query, { detail: 'titles' });
      const files = [...answer.split('See also')[0].matchAll(/^- .*?: (\S.*?)(?::\d+-\d+| page \d+) \(~/gm)].map(m => m[1]);
      const rank = files.findIndex(f => new RegExp(expected).test(f)) + 1;
      ranks.push(rank);
      if (rank !== 1) misses.push(`${group} | ${query} | ${rank || 'not in the first 10'} | first: ${files[0]?.split('/').slice(-2).join('/')}`);
    }
    const top = n => ranks.filter(r => r && r <= n).length;
    console.log(`${group}: ${ranks.length} queries, first ${top(1)}, top 3 ${top(3)}, top 5 ${top(5)}, ` +
      `mean reciprocal rank ${(ranks.reduce((a, r) => a + (r && 1 / r), 0) / ranks.length).toFixed(2)}`);
  }
  console.log(`\nNot first:\n${misses.join('\n')}`);
})();
