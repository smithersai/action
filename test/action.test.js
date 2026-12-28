'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { run, escapeCommand } = require('../dist/index.js');

const sha = 'a'.repeat(40);
const config = overrides => ({ token: 'secret', base: 'https://api.example/api/repos/team/repo', workflow: 'Node CI', ref: 'main', sha,
  inputs: {}, wait: true, timeoutMs: 60000, pollMs: 1, ...overrides });
function server(responses) {
  const calls = [];
  return { calls, sleep: async () => {}, fetchImpl: async (url, options) => {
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
test('Docs: With `wait: false`, the first status check still verifies the revision.', async () => {
  const stub = server([dispatch, status('queued')]);
  const outputs = {};
  assert.equal((await run(config({ wait: false }), { ...stub, output: (k, v) => { outputs[k] = v; } })).status, 'queued');
  assert.equal(outputs.status, 'queued');
  assert.equal(stub.calls.length, 2);
  const stale = server([dispatch, { body: { ...status('queued').body, trigger_commit_sha: 'c'.repeat(40) } }, { status: 204 }]);
  await assert.rejects(run(config({ wait: false }), stale), /expected GitHub commit/);
  assert.equal(stale.calls.at(-1).url, config().base + '/runs/42/cancel');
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
test('rejects invalid identities and unknown statuses', async () => {
  await assert.rejects(run(config(), server([dispatch, { body: { id: 99 } }, { status: 204 }])), /different run ID/);
  await assert.rejects(run(config(), server([dispatch, status('completed'), { status: 204 }])), /unrecognized/);
});
test('escapes GitHub command control characters', () => {
  assert.equal(escapeCommand('a%\n::error::\r'), 'a%25%0A::error::%0D');
});

test('parser diagnostics omit response fragments', async () => {
  await assert.rejects(run(config(), { fetchImpl: async () => new Response('private-fragment') }), /Invalid Cloud JSON response\.$/);
});
