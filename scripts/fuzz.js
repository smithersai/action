const { configuration, run } = require('../dist');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
let seed = 1741;
const next = n => Math.floor((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32 * n);
const sha = 'a'.repeat(40);
const env = { INPUT_TOKEN: 'fixture', GITHUB_SHA: sha, GITHUB_REPOSITORY: 'a/b' };
const statuses = ['success','failure','cancelled','error','queued','pending','waiting','running','blocked',null,{},'success\nx=1'];
const rows = Array.from({ length: 20000 }, (_, k) => {
  const status = k % 5 ? statuses[next(statuses.length)] : String.fromCharCode(next(128)) + next(999);
  return { status, id: next(3) ? 42 : '42', revision: next(3) ? sha : null, wait: !!next(2) };
});
// Only a matching run and revision can reach the status decision.
const pairs = new Set(rows
  .filter(r => r.id === 42 && r.revision === sha && statuses.includes(r.status))
  .map(r => statuses.indexOf(r.status) + ':' + r.wait));
assert.equal(pairs.size, statuses.length * 2, 'every status must be fuzzed with both wait values');
const hex = length => Array.from({ length }, () => next(16).toString(16)).join('');
const nonHex = ['!', 'g', 'G', '-', ' ', '\n'];
const badShas = rows.map((_, k) => {
  if (k % 2) {
    const length = [39, 41, 63, 65][k >> 1] ?? 32 + next(41);
    return hex(length === 40 || length === 64 ? length + 1 : length);
  }
  const value = hex(k % 4 ? 64 : 40);
  const pos = 1 + next(value.length - 2);
  return value.slice(0, pos) + nonHex[next(nonHex.length)] + value.slice(pos + 1);
});
assert.equal(new Set(badShas).size, rows.length, 'malformed object IDs must be distinct');
const input = rows.map(({ id, revision, wait, status }) =>
  [+ (id === 42), +!!revision, +wait, /^[a-z]+$/.test(String(status)) ? status ?? 'bad' : 'bad'].join(' ')).join('\n');
const expected = execFileSync('verify/lean/.lake/build/bin/oracle', { input, encoding: 'utf8' }).trim().split('\n');
assert.equal(expected.length, rows.length);
(async () => {
  for (const [k, { id, revision, wait, status }] of rows.entries()) {
    assert.throws(() => configuration({ ...env, INPUT_SHA: badShas[k] }), 'accepted malformed SHA ' + JSON.stringify(badShas[k]));
    const replies = [{ runs: [{ id: 42 }] }, { id, trigger_commit_sha: revision, status }];
    const outputs = [];
    const ok = await run(configuration({ ...env, INPUT_WAIT: String(wait) }), {
      fetchImpl: async () => ({ ok: true, json: async () => replies.shift() }),
      output: (_, value) => outputs.push(value),
      sleep: async () => { throw Error('still pending'); }
    }).then(() => true, () => false);
    assert.equal(String(ok), expected[k], 'vector ' + k);
    for (const value of outputs) assert.doesNotMatch(String(value), /[\r\n]/);
  }
  console.log(rows.length, 'Lean comparisons and invalid SHA mutations');
})();
