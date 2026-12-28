'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync, mkdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'native-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const map = { 'guide.mdx': ['tests/cli.py'], 'README.md': ['tests/cli.py', 'tests/cli.rs'] };
  const write = (name, text) => writeFileSync(join(root, name), text);
  mkdirSync(join(root, 'tests'));
  write('tests/cli.py', 'assert default_port() == 1234');
  write('tests/cli.rs', 'assert_eq!(default_port(), 1234);');
  write('guide.mdx', 'Use port 1234.');
  write('README.md', 'The default port is 1234.');
  write('baseline.json', JSON.stringify(map));
  const run = input => spawnSync(process.execPath, [join(__dirname, '../docs/impact.mjs'), 'baseline.json'], {
    input, cwd: root, encoding: 'utf8',
  });
  return { root, map, run, write };
}

test('Docs: Editing a shared test requires updating every linked page.', t => {
  const { run, root } = fixture(t);
  const onlyOne = run('tests/cli.py\0README.md\0');
  assert.notEqual(onlyOne.status, 0);
  assert.match(onlyOne.stderr, /guide\.mdx/);
  const changed = 'README.md\0tests/cli.py\0guide.mdx\0';
  const both = run(changed);
  assert.equal(both.status, 0, both.stderr);
  assert.deepEqual(JSON.parse(both.stdout).affected, ['guide.mdx', 'README.md']);
  rmSync(join(root, 'tests/cli.py'));
  assert.notEqual(run(changed).status, 0);
  assert.notEqual(run('tests/cli.rs\n').status, 0);
});

test('Docs: A guide edit selects its current test sources for review. Unrelated edits select no pages.', async t => {
  const { root, map } = fixture(t);
  const { checkImpact } = await import('../docs/impact.mjs');
  const seen = [];
  const review = async (_, pair) => seen.push(pair);
  await checkImpact(root, map, ['unrelated'], review);
  assert.equal(seen.length, 0);
  await checkImpact(root, map, ['README.md'], review);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].doc.path, 'README.md');
  assert.equal(seen[0].tests[0].contents, 'assert default_port() == 1234');
  assert.equal(seen[0].tests[1].contents, 'assert_eq!(default_port(), 1234);');
  await assert.rejects(checkImpact(root, map, ['guide.mdx'], async () => { throw Error('contradiction'); }), /contradiction/);
  await assert.rejects(checkImpact(root, {}, []), /No documentation/);
  await assert.rejects(checkImpact(root, { 'README.md': [] }, []), /Invalid test mapping/);
});

test('Docs: A missing base commit or removing an association cannot hide a test-only edit.', t => {
  const { root, write, map } = fixture(t);
  const git = (...args) => require('node:child_process').execFileSync('git',
    ['-c', 'user.name=Example', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false',
      '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const run = base => spawnSync(process.execPath, [join(__dirname, '../docs/native/check.mjs')], {
    cwd: root, env: { PATH: process.env.PATH, INPUT_BASE: base }, encoding: 'utf8',
  });
  git('init', '-q');
  const initial = commit();
  mkdirSync(join(root, '.smithers'));
  write('.smithers/doc-tests.json', JSON.stringify(map));
  commit();
  assert.notEqual(run(initial).status, 0);
  write('guide.mdx', 'See tests/cli.py');
  write('README.md', 'See tests/cli.py and tests/cli.rs');
  const baseline = commit();
  const added = run(initial);
  assert.equal(added.status, 0, added.stderr);
  assert.notEqual(run('f'.repeat(40)).status, 0);
  assert.notEqual(run('HEAD').status, 0);
  write('tests/cli.rs', 'assert_eq!(default_port(), 5678);');
  write('.smithers/doc-tests.json', JSON.stringify({ 'guide.mdx': map['guide.mdx'] }));
  commit();
  const stale = run(baseline);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /README.md/);
  write('README.md', 'The default port is now 5678.');
  commit();
  assert.equal(run(baseline).status, 0);
});

test('Docs: A workspace review reports unlinked tests and guides, even when other pages are covered.', async () => {
  const { planReview } = await import('../docs/impact.mjs');
  const map = { 'README.md': ['test/cli.py'] };
  const changed = ['test/cli.py', 'guide.md', 'new_test.go', 'main.go'];
  const plan = planReview(map, map, changed, {
    guides: ['README.md', 'guide.md'], tests: ['test/cli.py', 'new_test.go']
  });
  assert.deepEqual(plan.unlinkedTests, ['new_test.go']);
  assert.deepEqual(plan.unlinkedGuides, ['guide.md']);
  assert.deepEqual(plan.stale, [{ page: 'README.md', tests: ['test/cli.py'] }]);
  assert.deepEqual(plan.pages, map);
  assert.equal(plan.needsUpdate, true);
  assert.throws(() => planReview(map, map, changed, { tests: [] }), /inventory/);
});

test('Docs: Replacing a linked test requires editing the guide and reviewing its new assertions.', async () => {
  const { planReview } = await import('../docs/impact.mjs');
  const previous = { 'one.md': ['old.test.js'], 'two.md': ['old.test.js'] };
  const current = { 'one.md': ['new.test.js'], 'two.md': ['old.test.js'] };
  const inventory = { guides: Object.keys(current), tests: ['old.test.js', 'new.test.js'] };
  const plan = planReview(previous, current, ['old.test.js', 'two.md'], inventory);
  assert.deepEqual(plan.pages, current);
  assert.deepEqual(plan.stale, [{ page: 'one.md', tests: ['old.test.js'] }]);
  assert.deepEqual(plan.mapEdits, ['one.md']);
  assert.equal(plan.needsUpdate, true);
  const fixed = planReview(previous, current, ['old.test.js', 'one.md', 'two.md'], inventory);
  assert.equal(fixed.needsUpdate, false);
  assert.deepEqual(fixed.pages, current);
  const removed = planReview(current, {}, [], inventory);
  assert.equal(removed.needsUpdate, true);
  assert.deepEqual(removed.mapEdits, ['one.md', 'two.md']);
  assert.deepEqual(planReview(current, current, ['unrelated'], inventory).pages, {});
});

test('Docs: Identical paths in different projects get separate review results in input order.', async () => {
  const { batchSnapshot, pageResults } = await import('../docs/batch.mjs');
  const pair = n => ({
    doc: { path: 'README.md', contents: 'Print ' + n },
    tests: [{ path: 'test/cli.py', contents: 'assert output() == ' + n }]
  });
  const input = [pair(1), pair(2)];
  const batch = batchSnapshot(input);
  assert.deepEqual(batch.guides, ['page-1/README.md', 'page-2/README.md']);
  assert.deepEqual(batch.context, ['page-1/test/cli.py', 'page-2/test/cli.py']);
  assert.equal(batch.snapshot[3].contents, 'assert output() == 2');
  assert.equal(input[0].doc.path, 'README.md');
  const info = { file: batch.guides[1], line: 1, severity: 'info', message: 'asserts 2' };
  const warn = { ...info, file: batch.guides[0], severity: 'warning', message: 'partial' };
  const results = pageResults(batch.guides, [info, warn]);
  assert.deepEqual(results.map(r => r.needsUpdate), [true, false]);
  assert.equal(results[0].findings[0].file, 'README.md');
  assert.equal(results[1].findings[0].message, 'asserts 2');
  assert.throws(() => pageResults(batch.guides, [warn, warn]), /Missing review/);
  // A finding on a test belongs to that test's page. It never counts for another page.
  const [own, other] = pageResults(batch.guides, [{ ...warn, line: 3, file: batch.context[0] }, info]);
  assert.deepEqual([own.needsUpdate, own.findings[0].message, other.needsUpdate], [true, 'test/cli.py:3: partial', false]);
  assert.throws(() => pageResults(batch.guides, [warn, { ...warn, file: batch.context[0] }]), /Missing review/);
  assert.throws(() => pageResults(batch.guides, [{ ...warn, file: 'page-3/README.md' }]), /Unexpected/);
});

test('Docs: An empty, duplicate or oversized review input stops the batch.', async () => {
  const { batchSnapshot } = await import('../docs/batch.mjs');
  const doc = { path: 'README.md', contents: 'Guide' };
  for (const tests of [[], [doc], [{ ...doc, path: '../a' }], [{ path: 'test.py', contents: ' ' }]]) {
    assert.throws(() => batchSnapshot([{ doc, tests }]));
  }
  const large = { path: 'test.py', contents: 'x'.repeat(435000) };
  assert.throws(() => batchSnapshot([{ doc, tests: [large] }]), /Split/);
  assert.throws(() => batchSnapshot([]), /one to six/);
  assert.throws(() => batchSnapshot(Array(7).fill({ doc })), /one to six/);
});
