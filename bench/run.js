const { configuration, escapeCommand } = require('../dist');
const assert = require('node:assert/strict');
const env = { INPUT_TOKEN: 'fixture', GITHUB_SHA: 'A'.repeat(40), GITHUB_REPOSITORY: 'team/repo' };
const inputs = Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['shard-' + i, { index: i, enabled: i % 2 === 0 }]));
const matrix = { ...env, 'INPUT_INPUTS-JSON': JSON.stringify(inputs) };
const longLabel = 'worker '.repeat(128);
const jobs = [
  ['configuration', () => configuration(env), {
    token: 'fixture', base: 'https://api.jjhub.tech/api/repos/team/repo', workflow: 'CI',
    ref: 'main', sha: 'a'.repeat(40), inputs: {}, wait: true, timeoutMs: 3600000, pollMs: 15000
  }],
  ['escape', () => escapeCommand('%\r\n'.repeat(64)), '%25%0D%0A'.repeat(64)]
];
jobs.push(
  ['matrix inputs', () => configuration(matrix), { ...jobs[0][2], inputs }],
  ['escape plain label', () => escapeCommand(longLabel), longLabel],
  ['custom endpoint', () => configuration({ ...env, 'INPUT_API-URL': 'https://runner.example:8443/api/' }),
    { ...jobs[0][2], base: 'https://runner.example:8443/api/repos/team/repo' }]
);
const samples = jobs.map(() => []);
const order = jobs.map((_, i) => i);
for (let round = 0; round <= 1100; round++) {
  for (const i of order.reverse()) {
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
