const { configuration, run } = require('../dist');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
let seed = 1741;
const next = n => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) % n;
const sha = 'a'.repeat(40);
const env = { INPUT_TOKEN: 'fixture', GITHUB_SHA: sha, GITHUB_REPOSITORY: 'a/b' };
const statuses = ['success','failure','cancelled','error','queued','pending','waiting','running','blocked',null,{},'success\nx=1'];
const rows = Array.from({ length: 20000 }, (_, k) => {
  const status = k % 5 ? statuses[next(statuses.length)] : String.fromCharCode(next(128)) + next(999);
  return { status, id: next(3) ? 42 : '42', revision: next(3) ? sha : null, wait: !!next(2) };
});
const input = rows.map(({ id, revision, wait, status }) =>
  [+ (id === 42), +!!revision, +wait, /^[a-z]+$/.test(String(status)) ? status ?? 'bad' : 'bad'].join(' ')).join('\n');
const expected = execFileSync('verify/lean/.lake/build/bin/oracle', { input, encoding: 'utf8' }).trim().split('\n');
assert.equal(expected.length, rows.length);
(async () => {
  for (const [k, { id, revision, wait, status }] of rows.entries()) {
    const pos = next(40);
    assert.throws(() => configuration({ ...env, INPUT_SHA: sha.slice(0,pos) + '!' + sha.slice(pos+1) }));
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
