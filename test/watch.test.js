'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync, mkdirSync, readdirSync, readFileSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, dirname } = require('node:path');

// Real Git repositories on disk. Only the model is replaced.
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'watch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', env });
  const remote = name => join(root, 'remote', name);
  const commit = (name, files) => {
    const dir = remote(name);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
      git(dir, 'init', '-q', '-b', 'main');
      git(dir, 'config', 'uploadpack.allowFilter', 'true');
      git(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    }
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      if (text === null) rmSync(join(dir, path)); else writeFileSync(join(dir, path), text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'change');
  };
  const requests = [];
  const review = async pages => {
    requests.push(pages.map(p => p.doc.path));
    return pages.map(({ doc, tests }) => {
      const [, port] = /=== (\d+)/.exec(tests[0].contents);
      const right = doc.contents.includes(port);
      return { needsUpdate: !right, findings: [{ file: doc.path, line: 1, severity: right ? 'info' : 'error', message: 'the test asserts ' + port }] };
    });
  };
  const state = join(root, 'state');
  const run = async (config, extra = {}) => {
    const { watch } = await import('../docs/watch.mjs');
    requests.length = 0;
    return watch(config, state, { review, remote: name => 'file://' + remote(name), log() {}, ...extra });
  };
  const receipt = name => JSON.parse(readFileSync(join(state, 'repos', name + '.json'), 'utf8'));
  return { commit, run, requests, receipt, state };
}
const project = (port, map = { 'README.md': ['test/port.test.js'] }) => ({
  '.smithers/doc-tests.json': JSON.stringify(map),
  'README.md': `The port is ${port}.`,
  'test/port.test.js': `assert(port() === ${port})`
});

test('Docs: Each page is reviewed once. Later commits review it again only when the page or a mapped test changes.', async t => {
  const { commit, run, requests } = world(t);
  const config = { repositories: ['a/one'] };
  commit('a/one', project(80));
  assert.equal((await run(config)).reviewed, 1);
  assert.equal((await run(config)).reviewed, 0);
  commit('a/one', { 'src/index.js': 'unrelated' });
  assert.equal((await run(config)).reviewed, 0);
  assert.deepEqual(requests, []);
  commit('a/one', { 'README.md': 'Use port 80.' });
  assert.equal((await run(config)).reviewed, 1);
});

test('Docs: A changed test marks its page for an update, names the test and saves a proposed patch.', async t => {
  const { commit, run, receipt, state } = world(t);
  const config = { repositories: ['a/one'] };
  const propose = async ({ doc }, findings) => { assert.equal(findings[0].severity, 'error'); return 'patch for ' + doc.path; };
  commit('a/one', project(80));
  assert.equal((await run(config, { propose })).contradicted, 0);
  commit('a/one', { 'test/port.test.js': 'assert(port() === 8080)' });
  const result = await run(config, { propose });
  assert.equal(result.contradicted, 1);
  const page = receipt('a/one').pages['README.md'];
  assert.deepEqual([page.reason, page.stale, page.testChanges], ['tests changed', true, ['test/port.test.js']]);
  assert.equal(readFileSync(join(state, page.patch), 'utf8'), 'patch for README.md');
  const report = readFileSync(join(state, 'report.md'), 'utf8');
  assert.match(report, /a\/one README\.md[\s\S]*Changed tests: test\/port\.test\.js[\s\S]*the test asserts 8080/);
  commit('a/one', { 'README.md': 'The port is 8080.' });
  assert.equal((await run(config, { propose })).contradicted, 0);
  assert.equal(existsSync(join(state, page.patch)), false);
});

test('Docs: The page limit defers work instead of dropping it, and changed tests go first.', async t => {
  const { commit, run, requests } = world(t);
  commit('b/two', project(1));
  assert.equal((await run({ repositories: ['b/two'] })).reviewed, 1);
  const pages = ['1.md', '2.md', '3.md'];
  commit('a/one', { ...project(5, Object.fromEntries(pages.map(p => [p, ['test/port.test.js']]))), ...Object.fromEntries(pages.map(p => [p, 'Port 5'])) });
  commit('b/two', { 'test/port.test.js': 'assert(port() === 2)' });
  const config = { repositories: ['a/one', 'b/two'], limit: 2, parallel: 1 };
  const first = await run(config);
  assert.deepEqual([first.reviewed, first.deferred], [2, 2]);
  assert.deepEqual(requests[0], ['README.md']);
  assert.equal((await run(config)).deferred, 0);
  assert.deepEqual(requests, [['2.md', '3.md']]);
});

test('Docs: A failed review, a missing test or an unreachable repository is reported and stays due.', async t => {
  const { commit, run, receipt } = world(t);
  commit('a/one', project(80));
  commit('b/two', project(90, { 'README.md': ['test/gone.test.js'] }));
  const config = { repositories: ['a/one', 'b/two', 'c/absent'] };
  const failed = await run(config, { review: async () => { throw new Error('offline'); } });
  assert.deepEqual(failed.details.map(d => d.repository).sort(), ['a/one', 'b/two', 'c/absent']);
  assert.deepEqual(receipt('a/one').pages, {});
  const next = await run(config);
  assert.deepEqual([next.reviewed, next.failures], [1, 2]);
});

test('Docs: One model request never mixes repositories, and a file that matches a known credential format is never sent.', async t => {
  const { commit, run, requests } = world(t);
  commit('a/one', project(80));
  commit('b/two', project(90));
  // Construct the synthetic marker at runtime so this suite can itself be reviewed.
  const pemHeader = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');
  const secrets = ['ghp_' + 'a'.repeat(36), 'github_pat_' + 'a'.repeat(30), 'AKIA' + 'A'.repeat(16), 'xoxb-' + '1'.repeat(24), 'sk-' + 'a'.repeat(40), pemHeader];
  const held = secrets.map((secret, i) => ['c/' + i, secret, i % 2 ? 'README.md' : 'test/port.test.js']);
  for (const [name, secret, path] of held) commit(name, { ...project(70), [path]: project(70)[path] + ' ' + secret });
  const result = await run({ repositories: ['a/one', 'b/two', ...held.map(([name]) => name)] });
  assert.deepEqual(requests, [['README.md'], ['README.md']]);
  assert.deepEqual(result.details.map(d => [d.repository, d.message]).sort(), held.map(([name, , path]) => [name, 'Check ' + path + ' before review']));
});

test('Docs: The report says why a contradicted page has no drafted correction.', async t => {
  const { commit, run, receipt, state } = world(t);
  commit('a/one', { ...project(80), 'README.md': 'The port is 1.' });
  const propose = async () => { throw new Error('text shaped like a credential'); };
  assert.equal((await run({ repositories: ['a/one'] }, { propose })).contradicted, 1);
  assert.equal(receipt('a/one').pages['README.md'].proposal, 'text shaped like a credential');
  assert.match(readFileSync(join(state, 'report.md'), 'utf8'), /No correction drafted: text shaped like a credential/);
});

test('A page that keeps failing goes behind the others until it changes', async t => {
  const { commit, run } = world(t);
  commit('a/one', project(80));
  commit('b/two', project(90));
  const config = { repositories: ['a/one', 'b/two'], limit: 1 };
  const seen = [];
  const review = async pages => {
    seen.push(pages[0].doc.contents);
    if (/80|81/.test(pages[0].doc.contents)) throw new Error('refused');
    return pages.map(() => ({ needsUpdate: false, findings: [{ severity: 'info', message: 'ok' }] }));
  };
  assert.deepEqual([(await run(config, { review })).reviewed, (await run(config, { review })).reviewed], [0, 1]);
  assert.match(seen.at(-1), /90/);
  commit('a/one', { 'README.md': 'The port is 81.' });
  await run(config, { review });
  assert.match(seen.at(-1), /81/);
});

test('Docs: A map in the config covers a repository that has none. A changed test goes first even if its page was never reviewed.', async t => {
  const { commit, run, receipt, requests } = world(t);
  const pages = ['1.md', '2.md', '3.md'];
  commit('a/one', { 'README.md': 'Port 5', 'late.test.js': 'assert(port() === 5)', 'test/port.test.js': 'assert(port() === 5)', ...Object.fromEntries(pages.map(p => [p, 'Port 5'])) });
  const map = { ...Object.fromEntries(pages.map(p => [p, ['test/port.test.js']])), 'README.md': ['late.test.js'] };
  const config = { repositories: ['a/one'], maps: { 'a/one': map }, limit: 1 };
  assert.deepEqual([(await run(config)).deferred, requests], [3, [['1.md']]]);
  commit('a/one', { 'late.test.js': 'assert(port() === 6)' });
  assert.equal((await run(config)).contradicted, 1);
  assert.deepEqual(requests, [['README.md']]);
  await assert.rejects(run({ ...config, maps: { 'b/two': map } }), /not in repositories/);
  // A page that leaves the map and returns later is new again.
  assert.deepEqual(Object.keys(receipt('a/one').seen).sort(), pages.slice(1));
  await run({ repositories: ['a/one'] });
  assert.deepEqual([receipt('a/one').seen, receipt('a/one').pages], [{}, {}]);
  // The repository's own map wins.
  commit('a/one', { '.smithers/doc-tests.json': JSON.stringify({ '2.md': ['test/port.test.js'] }) });
  requests.length = 0;
  await run(config);
  assert.deepEqual(requests, [['2.md']]);
});

test('Repositories whose joined names match keep separate state', async t => {
  const { commit, run, receipt } = world(t);
  commit('a/b--c', project(1));
  assert.equal((await run({ repositories: ['a/b--c', 'a--b/c'] })).failures, 1);
  assert.deepEqual([Object.keys(receipt('a/b--c').pages), Object.keys(receipt('a--b/c').pages)], [['README.md'], []]);
});

test('A removed page or test association leaves no stale receipt', async t => {
  const { commit, run, receipt } = world(t);
  const config = { repositories: ['a/one'] };
  commit('a/one', { ...project(80, { 'README.md': ['test/port.test.js', 'test/more.test.js'] }), 'test/more.test.js': 'x' });
  await run(config);
  commit('a/one', { '.smithers/doc-tests.json': JSON.stringify({ 'README.md': ['test/port.test.js'] }), 'test/more.test.js': null });
  assert.equal((await run(config)).reviewed, 1);
  assert.deepEqual(receipt('a/one').pages['README.md'].testChanges, ['test/more.test.js']);
  commit('a/one', { '.smithers/doc-tests.json': JSON.stringify({ 'other.md': ['test/port.test.js'] }), 'other.md': 'Port 80' });
  await run(config);
  assert.deepEqual(Object.keys(receipt('a/one').pages), ['other.md']);
});

test('Invalid repository lists are refused before any work', async t => {
  const { run } = world(t);
  for (const repositories of [[], undefined, ['a'], ['a/b/c'], ['../x'], ['a/b', 'a/b']]) await assert.rejects(run({ repositories }), /OWNER\/REPO/);
});

test('A limit or a parallel setting below one is refused instead of reviewing nothing', async t => {
  const { commit, run, receipt } = world(t);
  commit('a/one', project(80));
  for (const value of [0, -1, 1.5, '3', null]) {
    await assert.rejects(run({ repositories: ['a/one'], parallel: value }), /parallel must be a positive integer/);
    await assert.rejects(run({ repositories: ['a/one'], limit: value }), /limit must be a positive integer/);
  }
  assert.throws(() => receipt('a/one'), /ENOENT/);
});

test('A repository whose setup was cut short is finished by the next run', async t => {
  const { commit, run, state } = world(t);
  commit('a/one', project(80));
  mkdirSync(join(state, 'git', 'a/one.git'), { recursive: true });
  assert.equal((await run({ repositories: ['a/one'] })).reviewed, 1);
});

test('A lock left empty or by a dead process is taken over, and a live one is not', async t => {
  const { acquire } = await import('../docs/watch.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'watch-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, 'lock');
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  for (const left of [undefined, '', '0', 'x', String(dead)]) {
    if (left !== undefined) writeFileSync(lock, left);
    assert.equal(acquire(lock), true, `lock left as ${JSON.stringify(left)}`);
    assert.equal(readFileSync(lock, 'utf8'), String(process.pid));
    assert.equal(acquire(lock), false);
    assert.deepEqual(readdirSync(dir), ['lock']);
    rmSync(lock);
  }
  assert.throws(() => acquire(join(dir, 'absent', 'lock')), /ENOENT/);
});

test('One refused answer costs one page, not its batch', async t => {
  const { commit, run, receipt } = world(t);
  commit('a/one', { ...project(5, { '1.md': ['test/port.test.js'], '2.md': ['test/port.test.js'] }), '1.md': 'Port 5', '2.md': 'Port 5' });
  const info = [{ severity: 'info', message: 'asserts 5' }];
  const review = async pages => {
    if (pages.some(p => p.doc.path === '1.md')) throw new Error('malformed answer');
    return pages.map(() => ({ needsUpdate: false, findings: info }));
  };
  const result = await run({ repositories: ['a/one'] }, { review });
  assert.deepEqual(result.details, [{ repository: 'a/one', page: '1.md', message: 'review stopped: malformed answer' }]);
  assert.deepEqual(Object.keys(receipt('a/one').pages), ['2.md']);
});

test('Docs: A failed refresh, changed inputs or a missing file cannot count a prior review or offer its old patch.', async t => {
  const { commit, run, state, receipt } = world(t);
  const config = { repositories: ['a/one'] };
  const propose = async () => 'correction';
  commit('a/one', { ...project(80), 'README.md': 'Port 1' });
  await run(config, { propose });
  const patch = join(state, receipt('a/one').pages['README.md'].patch);
  assert.equal(existsSync(patch), true);
  commit('a/one', { 'test/port.test.js': 'assert(port() === 81)' });
  const failed = await run(config, { review: async () => { throw new Error('offline'); } });
  assert.deepEqual([failed.pages, failed.contradicted, failed.failures], [0, 0, 1]);
  assert.equal(existsSync(patch), false);
  assert.doesNotMatch(readFileSync(join(state, 'report.md'), 'utf8'), /asserts 80/);
  assert.equal((await run(config, { propose })).contradicted, 1);
  assert.equal(receipt('a/one').pages['README.md'].reason, 'tests changed');
  rmSync(join(state, 'git/a/one.git'), { recursive: true });
  rmSync(join(state, '../remote/a/one'), { recursive: true });
  const offline = await run(config);
  assert.deepEqual([offline.pages, offline.failures], [0, 1]);
  const { 'test/port.test.js': omitted, ...incomplete } = project(81);
  assert.equal(existsSync(patch), false);
  commit('a/one', incomplete);
  const missing = await run(config);
  assert.deepEqual([missing.pages, missing.failures], [0, 1]);
  assert.equal(existsSync(patch), false);
});

test('Docs: A project with no map or a malformed map is reported as unreviewed.', async t => {
  const { commit, run, requests } = world(t);
  commit('a/one', { 'README.md': 'Port 80' });
  commit('b/two', project(90, { 'README.md': [] }));
  commit('c/three', project(100, { 'README.md': ['README.md'] }));
  const result = await run({ repositories: ['a/one', 'b/two', 'c/three'] });
  assert.deepEqual([result.failures, result.mapped, result.pages, requests.length], [3, 0, 0, 0]);
});

test('Docs: On the first pass, each project gets a turn before another gets a second page.', async t => {
  const { commit, run, requests } = world(t);
  for (const name of ['a/one', 'b/two', 'c/three']) {
    commit(name, { ...project(1, { 'README.md': ['test/port.test.js'], 'other.md': ['test/port.test.js'] }), 'other.md': 'Port 1' });
  }
  const config = { repositories: ['a/one', 'b/two', 'c/three'], limit: 2, parallel: 1 };
  const first = await run(config);
  assert.deepEqual([first.mapped, first.pages, first.deferred], [3, 2, 4]);
  assert.deepEqual(requests, [['README.md'], ['README.md']]);
  const second = await run(config);
  assert.deepEqual([second.reviewedRepositories, second.pages, second.deferred], [3, 4, 2]);
  assert.deepEqual(requests, [['README.md'], ['other.md']]);
  commit('a/one', { 'test/port.test.js': 'assert(port() === 2)' });
  const deferred = await run({ ...config, limit: 1 });
  assert.deepEqual([deferred.pages, deferred.contradicted, deferred.deferred], [3, 1, 3]);
});

test('A partial review result cannot certify a batch or hide its missing pages', async t => {
  const { commit, run } = world(t);
  commit('a/one', { ...project(1, { 'README.md': ['test/port.test.js'], 'other.md': ['test/port.test.js'] }), 'other.md': 'Port 1' });
  const config = { repositories: ['a/one'] };
  const partial = await run(config, { review: async () => [] });
  assert.deepEqual([partial.pages, partial.failures], [0, 2]);
  assert.equal((await run(config)).reviewed, 2);
});

test('Docs: Turning off batch retries leaves a failed request due without making extra calls.', async t => {
  const { commit, run } = world(t);
  commit('a/one', { ...project(1, { 'README.md': ['test/port.test.js'], 'other.md': ['test/port.test.js'] }), 'other.md': 'Port 1' });
  const config = { repositories: ['a/one'], retryBatch: false };
  let calls = 0;
  const failed = await run(config, { review: async () => { calls++; throw new Error('unavailable'); } });
  assert.deepEqual([calls, failed.failures, failed.pages], [1, 2, 0]);
  assert.equal((await run(config)).reviewed, 2);
});

test('Docs: A suite exclusion removes the test from review. A page with no active tests loses its verdict and patch.', async t => {
  const { commit, run, receipt, requests, state } = world(t);
  const file = 'docs/excluded.json', name = 'a/one', page = 'README.md', first = 'test/port.test.js';
  const other = 'test/old.test.js', config = { repositories: [name], exclusions: { [name]: file } };
  commit(name, { ...project(80, { [page]: [first, other] }), [file]: JSON.stringify([other]),
    [other]: 'assert(port() === 90)', [first]: 'assert(port() === 81)' });
  const seen = [];
  const options = {
    review: async ([pair]) => {
      seen.push(pair.tests.map(t => t.path));
      return [{ needsUpdate: true, findings: [{ file: page, line: 1, severity: 'error', message: 'port changed' }] }];
    },
    propose: async () => 'proposed correction'
  };
  assert.equal((await run(config, options)).reviewed, 1);
  assert.deepEqual(seen, [[first]]);
  const patch = join(state, receipt(name).pages[page].patch);
  assert.ok(existsSync(patch));

  commit(name, { [file]: JSON.stringify([first, other]) });
  const blocked = await run(config);
  assert.deepEqual([blocked.pages, blocked.deferred, blocked.failures], [0, 0, 1]);
  assert.match(blocked.details[0].message, /no active mapped test/i);
  assert.equal(receipt(name).pages[page], undefined);
  assert.equal(existsSync(patch), false);
  assert.deepEqual(requests, []);
  assert.equal((await run(config)).failures, 1);

  commit(name, { [file]: JSON.stringify([first]) });
  assert.equal((await run(config, options)).reviewed, 1);
  assert.deepEqual(seen, [[first], [other]]);
});

test('An unreadable or invalid exclusion list never enables all tests', async t => {
  const { commit, run, requests } = world(t);
  const file = 'skip.json', config = { repositories: ['a/one'], exclusions: { 'a/one': file } };
  commit('a/one', project(80));
  assert.equal((await run(config)).failures, 1);
  for (const invalid of ['{}', '[null]', '["../test.js"]', 'not json']) {
    commit('a/one', { [file]: invalid });
    const result = await run(config);
    assert.deepEqual([result.failures, result.pages, result.mapped], [1, 0, 0]);
    assert.deepEqual(requests, []);
  }
  await assert.rejects(run({ ...config, exclusions: { 'a/two': file } }), /exclusion/i);
  await assert.rejects(run({ ...config, exclusions: { 'a/one': '../skip.json' } }), /exclusion/i);
});

test('The report counts only repositories with current reviews', async t => {
  const { commit, run, state } = world(t);
  commit('a/one', project(80));
  commit('a/two', project(81));
  await run({ repositories: ['a/one', 'a/two'], limit: 1 });
  assert.match(readFileSync(join(state, 'report.md'), 'utf8'), /1 of 2 repositories/);
});

test('Docs: Unlinked guides and possible tests stay on the work list until mapped or removed. Their contents stay out of model requests.', async t => {
  const { commit, run, state, requests } = world(t);
  const config = { repositories: ['a/one'] };
  const inventory = () => JSON.parse(readFileSync(join(state, 'unlinked.json'), 'utf8'))['a/one'];
  const guide = 'docs/Other Guide.mdx', example = 'src/port_test.go';
  commit('a/one', { ...project(80), [guide]: 'unmapped text', [example]: 'unmapped test',
    'vendor/test/sample.js': 'ignore', 'node_modules/example/README.md': 'ignore',
    'docs/manual.rst': 'manual', 'tests/test_port.py': 'test' });
  const result = await run(config);
  assert.deepEqual([result.unlinkedGuides, result.unlinkedTests], [2, 2]);
  assert.deepEqual(requests, [['README.md']]);
  assert.deepEqual(inventory().guides, [guide, 'docs/manual.rst']);
  assert.deepEqual(inventory().tests, [example, 'tests/test_port.py']);
  assert.deepEqual(inventory().changed, []);
  assert.doesNotMatch(JSON.stringify(inventory()), /unmapped text|unmapped test/);

  commit('a/one', { [example]: 'test changed', 'another.md': 'new page', [guide]: null });
  assert.equal((await run(config)).reviewed, 0);
  assert.deepEqual(inventory().changed, ['another.md', example]);
  assert.equal((await run(config)).reviewed, 0);
  assert.deepEqual(inventory().changed, ['another.md', example]);
  commit('a/one', { ...project(80, { 'README.md': ['test/port.test.js'], 'another.md': [example] }),
    [example]: 'assert(port() === 80)' });
  assert.equal((await run(config)).reviewed, 1);
  assert.deepEqual(inventory().changed, []);
  assert.deepEqual(inventory().guides, ['docs/manual.rst']);
  assert.deepEqual(inventory().tests, ['tests/test_port.py']);
});

test('A vanished association is flagged even when neither file changed, and a failed fetch cannot publish old inventory', async t => {
  const { commit, run, state } = world(t);
  const config = { repositories: ['a/one'] };
  const inventory = () => JSON.parse(readFileSync(join(state, 'unlinked.json'), 'utf8'));
  commit('a/one', { ...project(80, { 'README.md': ['test/port.test.js'], 'docs/other.md': ['src/other.spec.ts'] }),
    'docs/other.md': 'port 80', 'src/other.spec.ts': 'assert(port() === 80)' });
  await run(config);
  commit('a/one', project(80));
  const result = await run(config);
  assert.equal(result.changedUnlinked, 2);
  assert.deepEqual(inventory()['a/one'].changed, ['docs/other.md', 'src/other.spec.ts']);
  rmSync(join(state, '..', 'remote', 'a', 'one'), { recursive: true });
  assert.equal((await run(config)).failures, 1);
  assert.deepEqual(inventory(), {});
});
