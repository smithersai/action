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
