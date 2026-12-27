'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { configuration, run, escapeCommand } = require('../dist/index.js');

const sha = 'a'.repeat(40);
const config = overrides => ({ token: 'secret', base: 'https://api.example/api/repos/team/repo', workflow: 'Node CI', ref: 'main', sha,
  inputs: {}, wait: true, timeoutMs: 60000, pollMs: 1, ...overrides });
function server(responses) {
  const calls = [];
  return { calls, fetchImpl: async (url, options) => {
    calls.push({ url, ...options });
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, 'Bearer secret');
    assert.ok(responses.length, 'unexpected HTTP request');
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return new Response(response.status === 204 ? null : JSON.stringify(response.body), { status: response.status || 200 });
  } };
}
const dispatch = { status: 201, body: { runs: [{ id: 42 }] } };
const status = value => ({ body: { id: 42, status: value, trigger_commit_sha: sha } });

test('dispatches once, polls to success, and exposes the durable run', async () => {
  const stub = server([dispatch, status('queued'), status('running'), status('success')]);
  const outputs = {};
  const result = await run(config(), { ...stub, output: (k, v) => { outputs[k] = v; } });
  assert.equal(result.status, 'success');
  assert.equal(outputs['run-id'], 42);
  assert.equal(outputs.status, 'success');
  assert.equal(stub.calls[0].url, 'https://api.example/api/repos/team/repo/workflows/Node%20CI/dispatch');
  assert.deepEqual(JSON.parse(stub.calls[0].body), { ref: 'main', inputs: {} });
  assert.equal(stub.calls.filter(c => c.method === 'POST').length, 1);
});
for (const terminal of ['failure', 'cancelled', 'error']) {
  test(`fails for Cloud ${terminal}`, async () => {
    const stub = server([dispatch, status(terminal)]);
    await assert.rejects(run(config(), stub), new RegExp(terminal));
    assert.equal(stub.calls.length, 2);
  });
}
test('never accepts a successful run of a different commit', async () => {
  const stub = server([dispatch, { body: { id: 42, status: 'success', trigger_commit_sha: 'b'.repeat(40) } }]);
  await assert.rejects(run(config(), stub), /expected GitHub commit/);
});
for (const prior of ['queued', 'pending', 'running', 'waiting', 'blocked']) {
  test(`a different run ID after ${prior} cancels only the dispatched run`, async () => {
    const switched = { body: { ...status('success').body, id: 99 } };
    const stub = server([dispatch, status(prior), switched, { status: 204 }]);
    await assert.rejects(run(config(), stub), /different run ID/);
    assert.deepEqual(stub.calls.slice(1).map(({ method, url }) => [method, url]), [
      ['GET', config().base + '/runs/42'],
      ['GET', config().base + '/runs/42'],
      ['POST', config().base + '/runs/42/cancel'],
    ]);
  });
}
test('cancels a stale queued revision', async () => {
  const stub = server([dispatch, { body: { id: 42, status: 'queued', trigger_commit_sha: '' } }, { status: 204 }]);
  await assert.rejects(run(config(), stub), /expected GitHub commit/);
  assert.equal(stub.calls[2].url, config().base + '/runs/42/cancel');
});
test('wait=false verifies the revision but does not claim completion', async () => {
  const stub = server([dispatch, status('queued')]);
  const outputs = {};
  assert.equal((await run(config({ wait: false }), { ...stub, output: (k, v) => { outputs[k] = v; } })).status, 'queued');
  assert.equal(outputs.status, 'queued');
  assert.equal(stub.calls.length, 2);
});
test('times out and cancels its run', async () => {
  let clock = 0;
  const stub = server([dispatch, status('running'), { status: 204 }]);
  await assert.rejects(run(config({ timeoutMs: 1 }), { ...stub, now: () => clock, sleep: async ms => { clock += ms; } }), /Timed out/);
  assert.equal(stub.calls.at(-1).url, config().base + '/runs/42/cancel');
});
test('cancels on interruption and gives cleanup an independent signal', async () => {
  const controller = new AbortController();
  const stub = server([dispatch, status('running'), { status: 204 }]);
  await assert.rejects(run(config(), { ...stub, signal: controller.signal, sleep: async () => {
    controller.abort(); throw new Error('cancelled');
  } }), /cancelled/);
  assert.equal(stub.calls.at(-1).signal.aborted, false);
});
test('does not retry ambiguous dispatch failures or print server bodies', async () => {
  const stub = server([{ status: 503, body: { token: 'secret' } }]);
  await assert.rejects(run(config(), stub), error => error.message.includes('503') && !error.message.includes('secret'));
  assert.equal(stub.calls.length, 1);
});
test('rejects dispatch without a run', async () => {
  await assert.rejects(run(config(), server([{ body: { runs: [] } }])), /exactly one run/);
});
test('rejects invalid identities and unknown statuses', async () => {
  await assert.rejects(run(config(), server([dispatch, { body: { id: 99 } }, { status: 204 }])), /different run ID/);
  await assert.rejects(run(config(), server([dispatch, status('completed'), { status: 204 }])), /unrecognized/);
});
test('validates configuration and normalizes API origin', () => {
  const env = { INPUT_TOKEN: 'secret', GITHUB_REPOSITORY: 'team/repo', GITHUB_REF_NAME: 'topic', GITHUB_SHA: sha };
  assert.equal(configuration(env).ref, 'topic');
  assert.equal(configuration({ ...env, 'INPUT_API-URL': 'https://api.example/api/' }).base, config().base);
  assert.throws(() => configuration({ ...env, 'INPUT_API-URL': 'http://api.example' }), /HTTPS/);
  assert.throws(() => configuration({ ...env, INPUT_REPOSITORY: '../repo' }), /owner\/name/);
  assert.throws(() => configuration({ ...env, 'INPUT_INPUTS-JSON': '[]' }), /JSON object/);
  assert.throws(() => configuration({ ...env, INPUT_WAIT: 'yes' }), /true or false/);
  assert.throws(() => configuration({ ...env, 'INPUT_POLL-SECONDS': '-1' }), /positive/);
  assert.throws(() => configuration({ ...env, INPUT_SHA: 'main' }), /commit object ID/);
});
test('escapes GitHub command control characters', () => {
  assert.equal(escapeCommand('a%\n::error::\r'), 'a%25%0A::error::%0D');
});

const env = { INPUT_TOKEN: 'fixture', GITHUB_REPOSITORY: 'team/repo', GITHUB_SHA: sha };
for (const bad of [{ INPUT_SHA: ' ' }, { INPUT_WORKFLOW: '..' }, { INPUT_TOKEN: 'x\ny' },
  { GITHUB_EVENT_NAME: 'pull_request_target' }, { GITHUB_EVENT_NAME: 'pull_request' },
  { INPUT_TOKEN: '', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fixture' }]) {
  test('rejects unsafe ' + Object.keys(bad)[0] + ' ' + (bad.GITHUB_EVENT_NAME || ''), () =>
    assert.throws(() => configuration({ ...env, ...bad })));
}
test('fork confinement survives explicit SHA', t => {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'action-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const pr = { ...env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: dir + '/event' };
  for (const full_name of ['other/repo', 'team/repo']) {
    fs.writeFileSync(pr.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { head: { repo: { full_name }, sha } } }));
    if (full_name === 'team/repo') assert.equal(configuration(pr).sha, sha);
    else assert.throws(() => configuration({ ...pr, INPUT_SHA: sha }), /Untrusted/);
  }
});
test('wrong revision cannot publish success in summary', async () => {
  let summary;
  await assert.rejects(run(config(), { 
    summary: s => { summary = s; }, fetchImpl: server([dispatch, { body: { id: 42, status: 'success' } }]).fetchImpl }));
  assert.match(summary, /unknown/);
});
test('parser diagnostics omit response fragments', async () => {
  await assert.rejects(run(config(), { fetchImpl: async () => new Response('private-fragment') }), /Invalid Cloud JSON response\.$/);
});
