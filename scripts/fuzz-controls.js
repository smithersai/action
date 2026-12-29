'use strict';
// Run the same oracle against one change at a time. A syntax error, missing
// toolchain or crash is not evidence that a policy regression was detected.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const source = fs.readFileSync('dist/index.js', 'utf8');
const mutations = [
  ['late verdict', 'now() >= deadline', 'now() > deadline', 'verdict'],
  ['skipped poll', 'await sleep(', "throw Error('early rejection'); await sleep(", 'polling'],
  ['unbounded poll', 'Math.min(config.pollMs, deadline - now())', 'config.pollMs', 'polling'],
  ['missed cancellation', 'id > 0 && !terminal', 'id > 0 && false', 'cleanup'],
  ['terminal cancellation', 'id > 0 && !terminal', 'id > 0', 'cleanup'],
  ['wrong run', '/runs/${id}/cancel', '/runs/${id + 1}/cancel', 'cleanup'],
];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'action-controls-'));
try {
  for (const dir of ['scripts', 'dist']) fs.mkdirSync(path.join(root, dir));
  const fuzz = path.join(root, 'scripts/fuzz.js');
  fs.copyFileSync('scripts/fuzz.js', fuzz);
  for (const [name, target, replacement, check] of mutations) {
    assert.equal(source.split(target).length, 2, 'stale mutation: ' + name);
    fs.writeFileSync(path.join(root, 'dist/index.js'), source.replace(target, replacement));
    // Keep the project cwd so every mutant uses the same compiled Lean oracle.
    const result = spawnSync(process.execPath, [fuzz], { encoding: 'utf8', timeout: 30000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1, name + ' survived or crashed: ' + result.stderr);
    assert.match(result.stderr, new RegExp('AssertionError.*' + check + ' at vector [0-9]+'));
    console.log('detected', name);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
