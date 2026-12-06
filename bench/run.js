const { configuration, escapeCommand } = require('../dist');
const assert = require('node:assert/strict');
const env = { INPUT_TOKEN: 'fixture', GITHUB_SHA: 'A'.repeat(40), GITHUB_REPOSITORY: 'team/repo' };
const jobs = [
  ['configuration', () => configuration(env), {
    token: 'fixture', base: 'https://api.jjhub.tech/api/repos/team/repo', workflow: 'CI',
    ref: 'main', sha: 'a'.repeat(40), inputs: {}, wait: true, timeoutMs: 3600000, pollMs: 15000
  }],
  ['escape', () => escapeCommand('%\r\n'.repeat(64)), '%25%0D%0A'.repeat(64)]
];
const samples = [[], []];
for (let round = 0; round <= 1100; round++) {
  for (const i of round % 2 ? [1,0] : [0,1]) {
    const [name, fn, expected] = jobs[i];
    const start = process.hrtime.bigint();
    const result = fn();
    const ns = Number(process.hrtime.bigint() - start);
    assert.deepStrictEqual(result, expected);
    if (!round) console.log(name, 'first call ns', ns);
    if (round > 100) samples[i].push(ns);
  }
}
samples.forEach((values, i) => {
  values.sort((a,b) => a-b);
  const q = p => values[Math.ceil(values.length*p)-1];
  console.log(jobs[i][0], 'ns', { median:q(.5), p95:q(.95), p99:q(.99), iqr:q(.75)-q(.25) });
});
