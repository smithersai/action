'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

// Run the packaged entry point with the runner's real output-file protocol.
// Only the HTTP boundary is replaced. The child inherits no runner secrets.
const sha = 'b'.repeat(40);
const base = 'https://ci.example/api/repos/demo/app';
const url = base + '/runs/73';
function invoke(t, replies, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-action-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  const read = name => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : '';
  fs.writeFileSync(file('preload.cjs'), `
    const fs = require('node:fs');
    const replies = JSON.parse(process.env.REPLIES);
    global.fetch = async (url, init) => {
      const call = { method: init.method, url, body: init.body && JSON.parse(init.body) };
      fs.appendFileSync('calls', JSON.stringify(call) + '\\n');
      const reply = replies.shift();
      if (!reply) throw new Error('unexpected fetch');
      if (reply.failure) throw new Error(reply.failure);
      return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status });
    };
  `);
  fs.writeFileSync(file('outputs'), 'other=value\n');
  fs.writeFileSync(file('summary'), '## CI\n');
  fs.writeFileSync(file('event'), JSON.stringify({ pull_request: { head: {
    sha, ref: 'topic/from-event', repo: { full_name: 'demo/app' }
  }}}));
  const result = spawnSync(process.execPath, ['--require', file('preload.cjs'), require.resolve('../dist')], {
    cwd: dir, encoding: 'utf8', timeout: 15_000,
    env: {
      INPUT_TOKEN: 'local%fixture', GITHUB_REPOSITORY: 'demo/app', GITHUB_SHA: sha,
      'INPUT_API-URL': 'https://ci.example', 'INPUT_POLL-SECONDS': '0.001',
      GITHUB_EVENT_PATH: file('event'), GITHUB_OUTPUT: file('outputs'),
      GITHUB_STEP_SUMMARY: file('summary'), REPLIES: JSON.stringify(replies), ...overrides
    }
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const calls = read('calls').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { ...result, calls, outputs: read('outputs'), summary: read('summary') };
}
const dispatched = { status: 201, body: { runs: [{ workflow_run_id: 73 }] } };
const poll = status => ({ status: 200, body: { id: 73, trigger_commit_sha: sha, status } });
const cancel = { status: 204 };
const header = 'other=value\nrun-id=73\nrun-url=' + url + '\n';

test('the runner appends progress in order but summarizes only the completed run', t => {
  const r = invoke(t, [dispatched, poll('pending'), poll('running'), poll('success')]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '::add-mask::local%25fixture\nSmithers Cloud run 73: ' + url + '\n');
  assert.equal(r.outputs, header + 'status=pending\nstatus=running\nstatus=success\n');
  assert.equal(r.summary, '## CI\nSmithers Cloud run [73](' + url + ') — success\n');
  assert.deepEqual(r.calls.slice(1), Array(3).fill({ method: 'GET', url }));
});

test('Docs: Pull requests use the head revision and preserve typed workflow inputs.', t => {
  const inputs = { suite: 'core', shards: [0, 2], optional: false, tags: { build: null } };
  const r = invoke(t, [dispatched, poll('success')], {
    GITHUB_EVENT_NAME: 'pull_request', GITHUB_SHA: 'c'.repeat(40), GITHUB_HEAD_REF: 'topic/one',
    GITHUB_REF_NAME: '35/merge', INPUT_WORKFLOW: 'Build / λ', 'INPUT_INPUTS-JSON': JSON.stringify(inputs)
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls[0], { method: 'POST', url: base + '/workflows/Build%20%2F%20%CE%BB/dispatch',
    body: { ref: 'topic/one', inputs } });
});

test('Docs: Without `GITHUB_HEAD_REF`, a pull request uses its event branch instead of the merge ref.', t => {
  const r = invoke(t, [dispatched, poll('success')], {
    GITHUB_EVENT_NAME: 'pull_request', GITHUB_SHA: 'c'.repeat(40), GITHUB_REF_NAME: '35/merge'
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls[0].body.ref, 'topic/from-event');
});

test('a failing terminal run publishes its failure before exiting nonzero', t => {
  const r = invoke(t, [dispatched, poll('failure')]);
  assert.equal(r.status, 1);
  assert.equal(r.outputs, header + 'status=failure\n');
  assert.match(r.summary, / — failure\n$/);
  assert.equal(r.stderr, '::error::Smithers Cloud run 73 finished with status failure.\n');
  assert.equal(r.calls.length, 2);
});

test('a nonwaiting runner leaves a blocked run active without requiring file channels', t => {
  const r = invoke(t, [dispatched, poll('blocked')], { INPUT_WAIT: 'false', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.outputs, 'other=value\n');
  assert.equal(r.summary, '## CI\n');
  assert.equal(r.calls.length, 2);
});

test('a failed poll still records the dispatch and requests cancellation exactly once', t => {
  const r = invoke(t, [dispatched, { status: 503, body: {} }, cancel]);
  assert.equal(r.status, 1);
  assert.equal(r.outputs, header);
  assert.match(r.summary, / — unknown\n$/);
  assert.deepEqual(r.calls.slice(1), [{ method: 'GET', url }, { method: 'POST', url: url + '/cancel' }]);
});

test('a transport failure is emitted as a single escaped runner error', t => {
  const r = invoke(t, [{ failure: 'unavailable\r\nlocal%fixture at 20%' }]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, '::error::unavailable%0D%0A[REDACTED] at 20%25\n');
  assert.equal(r.outputs, 'other=value\n');
  assert.equal(r.summary, '## CI\n');
  assert.equal(r.calls.length, 1);
});

test('a configuration error exits before dispatch or creation of a run summary', t => {
  const r = invoke(t, [], { 'INPUT_INPUTS-JSON': '{' });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, '::error::Invalid inputs-json.\n');
  assert.equal(r.stdout, '');
  assert.deepEqual(r.calls, []);
  assert.equal(r.summary, '## CI\n');
});

test('generated progress histories always link one dispatch to one final outcome', async () => {
  const { configuration, run } = require('../dist');
  const active = ['queued', 'pending', 'waiting', 'blocked', 'running'];
  const outcomes = ['success', 'failure', 'error', 'cancelled'];
  const config = configuration({ INPUT_TOKEN: 'fixture', GITHUB_SHA: sha, GITHUB_REPOSITORY: 'demo/app' });
  let seed = 73;
  const draw = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  for (let i = 0; i < 128; i++) {
    const terminal = outcomes[i % outcomes.length];
    const progress = Array.from({ length: draw(15) }, () => active[draw(active.length)]);
    const replies = [dispatched, ...progress.map(poll), poll(terminal)];
    const methods = [], statuses = [], summaries = [];
    const work = run(config, {
      fetchImpl: async (_, init) => {
        methods.push(init.method);
        const reply = replies.shift();
        return Response.json(reply.body, { status: reply.status });
      },
      sleep: async () => {},
      output: (name, value) => { if (name === 'status') statuses.push(value); },
      summary: line => summaries.push(line)
    });
    if (terminal === 'success') assert.equal((await work).status, terminal);
    else await assert.rejects(work, new RegExp('finished with status ' + terminal));
    assert.deepEqual(methods, ['POST', ...Array(progress.length + 1).fill('GET')]);
    assert.deepEqual(statuses, [...progress, terminal]);
    assert.equal(summaries.length, 1);
    assert.ok(summaries[0].endsWith(' — ' + terminal + '\n'));
  }
});
