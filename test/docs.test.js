'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examples-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.smithers'));
  const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
  const read = () => fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  const script = path.resolve(__dirname, '../docs/check.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH },
  });
  write('.smithers/doc-tests.json', JSON.stringify({ 'README.md': ['sum.test.js'] }));
  write('README.md', '# Guide\n<!-- smithers:examples -->\n<!-- /smithers:examples -->\nFooter\n');
  const body = "require('node:test')('Docs: Adds two numbers.', () => require('node:assert/strict').equal(1 + 2, 3));";
  write('sum.test.js', body);
  return { dir, read, write, run, body };
}

test('Docs: An assertion change makes the page stale. Refresh preserves surrounding prose.', t => {
  const { read, write, run, body } = project(t);
  const first = run('--write');
  assert.equal(first.status, 0, first.stderr);
  assert.match(read(), /Adds two numbers\. \[Test\]\(sum.test.js#L1\)/);
  const before = read();
  assert.equal(run().status, 0);
  write('sum.test.js', body.replace('1 + 2', '2 + 1'));
  const stale = run();
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /update README.md/);
  assert.equal(read(), before);
  assert.equal(run('--write').status, 0);
  assert.notEqual(read(), before);
  assert.match(read(), /^# Guide\n[\s\S]*Footer\n$/);
  assert.equal(run().status, 0);
});

test('Docs: Missing, failing, skipped and empty examples prevent a refresh.', t => {
  const { dir, read, write, run, body } = project(t);
  const before = read();
  for (const source of [body.replace('2, 3', '2, 4'), body.replace("test')(", "test').skip("),
    body.replace('Docs: ', ''), '', null]) {
    if (source === null) fs.unlinkSync(path.join(dir, 'sum.test.js'));
    else write('sum.test.js', source);
    assert.notEqual(run('--write').status, 0);
    assert.equal(read(), before);
  }
});

test('rejects ambiguous markers, empty maps, paths outside the checkout and links', async t => {
  const { dir, write, run, read } = project(t);
  const { pairs } = await import('../docs/check.mjs');
  write('README.md', read() + '<!-- smithers:examples -->');
  assert.notEqual(run('--write').status, 0);
  fs.symlinkSync('sum.test.js', path.join(dir, 'link.test.js'));
  for (const [map, reason] of [[{}, /nonempty documentation map/], [{ 'README.md': [] }, /distinct test paths/],
    [{ 'README.md': ['../sum.test.js'] }, /Invalid documentation or test path/],
    [{ 'README.md': ['link.test.js'] }, /regular files inside the checkout/],
    [{ 'README.md': ['sum.test.js', 'sum.test.js'] }, /distinct test paths/]]) {
    write('.smithers/doc-tests.json', JSON.stringify(map));
    assert.throws(() => pairs(dir), reason);
  }
});

test('Docs: Published guides can link to tests on GitHub without shipping test files.', t => {
  const { read, write, run } = project(t);
  const configure = repository => write('.smithers/doc-tests.json', JSON.stringify({
    $repository: repository, 'README.md': ['sum.test.js'],
  }));
  configure('example/adder.js');
  const refresh = run('--write');
  assert.equal(refresh.status, 0, refresh.stderr);
  assert.ok(read().includes('[Test](https://github.com/example/adder.js/blob/main/sum.test.js#L1)'));
  assert.equal(run().status, 0);
  for (const invalid of ['../other', 'repo', 'repo/name?x', 'repo/name/extra', null]) {
    configure(invalid);
    assert.notEqual(run('--write').status, 0);
  }
  write('.smithers/doc-tests.json', JSON.stringify({ $repository: 'example/adder' }));
  assert.notEqual(run().status, 0);
});

test('A checker started through a symlink still checks', t => {
  const { dir, write, read } = project(t);
  fs.symlinkSync(path.resolve(__dirname, '../docs'), path.join(dir, 'linked'));
  const run = script => spawnSync(process.execPath, [path.join(dir, 'linked', script)], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH } });
  const stale = run('check.mjs');
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /README\.md/);
  for (const script of ['impact.mjs', 'watch.mjs']) assert.match(run(script).stderr, /Usage/);
});

test('A killed run leaves no lock that stops the next one, and a live run keeps its lock', t => {
  const { dir, write } = project(t);
  const state = path.join(dir, 'state');
  fs.mkdirSync(state);
  write('config.json', '{"repositories":[]}');
  const run = () => spawnSync(process.execPath, [path.resolve(__dirname, '../docs/watch.mjs'), 'config.json', state], { cwd: dir, encoding: 'utf8' });
  write('state/lock', String(process.pid));
  assert.equal(run().status, 75);
  const gone = spawnSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).stdout.trim();
  write('state/lock', gone);
  assert.notEqual(run().status, 75);
  assert.equal(fs.existsSync(path.join(state, 'lock')), false);
  write('state/pause', '');
  assert.match(run().stdout, /Paused/);
});
