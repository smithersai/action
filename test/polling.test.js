'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../dist/index.js');

// Everything below is synthetic: no network, credentials, or real waiting.
const BASE = 'https://cloud.invalid/api/repos/team/repo';
const TOKEN = 'synthetic-token';
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const DISPATCH = 'POST /workflows/CI/dispatch';
const STATUS = 'GET /runs/42';
const CANCEL = 'POST /runs/42/cancel';

const config = overrides => ({
  token: TOKEN, base: BASE, workflow: 'CI', ref: 'main', sha: SHA,
  inputs: {}, wait: true, timeoutMs: 60000, pollMs: 10, ...overrides,
});
const json = (body, status = 200) => () => new Response(JSON.stringify(body), { status });
const dispatched = (id = 42) => json({ runs: [{ id }] }, 201);
const state = (status, overrides) => json({ id: 42, status, trigger_commit_sha: SHA, ...overrides });
const noContent = () => new Response(null, { status: 204 });
const throws = error => () => { throw error; };
const untilAborted = signal => new Promise((_, reject) => {
  if (signal.aborted) reject(signal.reason);
  else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

function harness(...replies) {
  const h = { clock: 0, calls: [], sleeps: [], outputs: [], logs: [], summaries: [] };
  h.deps = {
    fetchImpl: async (url, options) => {
      h.calls.push({ url, ...options });
      const reply = replies.shift();
      if (!reply) throw new Error('unexpected HTTP request');
      return reply(options);
    },
    now: () => h.clock,
    sleep: async (ms, _value, options) => {
      h.sleeps.push({ ms, options });
      h.clock += ms;
    },
    output: (key, value) => h.outputs.push([key, value]),
    summary: text => h.summaries.push(text),
    log: text => h.logs.push(text),
  };
  h.routes = () => h.calls.map(c => `${c.method} ${c.url.slice(BASE.length)}`);
  h.statuses = () => h.outputs.filter(([key]) => key === 'status').map(([, value]) => value);
  return h;
}

// --- Request construction -------------------------------------------------

test('dispatch declares JSON request and response media types', async () => {
  const h = harness(dispatched(), state('success'));
  await run(config(), h.deps);
  const headers = new Headers(h.calls[0].headers);
  assert.equal(headers.get('accept'), 'application/json');
  assert.equal(headers.get('content-type'), 'application/json');
});

test('dispatch forwards the ref and nested inputs without altering them', async () => {
  const h = harness(dispatched(), state('success'));
  const inputs = { target: 'prod', flags: { dry: false, shards: [1, 2] }, note: 'héllo\n"quoted"', empty: null };
  await run(config({ ref: 'feature/ünicode', inputs }), h.deps);
  assert.deepEqual(JSON.parse(h.calls[0].body), { ref: 'feature/ünicode', inputs });
});

test('workflow names with URL delimiters stay inside one path segment', async () => {
  const h = harness(dispatched(), state('success'));
  const workflow = 'build/test?x=1#part';
  await run(config({ workflow }), h.deps);
  const url = new URL(h.calls[0].url);
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  const segments = url.pathname.split('/');
  assert.equal(segments.at(-1), 'dispatch');
  assert.equal(decodeURIComponent(segments.at(-2)), workflow);
});

test('status requests are GETs without a body', async () => {
  const h = harness(dispatched(), state('success'));
  await run(config(), h.deps);
  assert.equal(h.calls[1].method, 'GET');
  assert.equal(h.calls[1].body, undefined);
});

test('cancellation is authenticated and refuses redirects', async () => {
  const h = harness(dispatched(), state('queued', { trigger_commit_sha: OTHER_SHA }), noContent);
  await assert.rejects(run(config(), h.deps));
  const cancel = h.calls[2];
  assert.equal(cancel.url, `${BASE}/runs/42/cancel`);
  assert.equal(new Headers(cancel.headers).get('authorization'), `Bearer ${TOKEN}`);
  assert.equal(cancel.redirect, 'error');
});

// --- Dispatch results -----------------------------------------------------

test('accepts workflow_run_id as the dispatched run identity', async () => {
  const h = harness(json({ runs: [{ workflow_run_id: 42 }] }), state('success'));
  const result = await run(config(), h.deps);
  assert.equal(result.id, 42);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS]);
});

test('Docs: A dispatch that returns multiple runs fails before polling.', async () => {
  const h = harness(json({ runs: [{ id: 42 }, { id: 43 }] }));
  await assert.rejects(run(config(), h.deps), /exactly one run/);
  assert.deepEqual(h.routes(), [DISPATCH]);
  assert.deepEqual(h.outputs, []);
});

test('a missing dispatch result explains how to check the workflow', async () => {
  for (const reply of [noContent, json(null), json({ runs: [] }), json({ runs: [null] })]) {
    const h = harness(reply);
    await assert.rejects(run(config(), h.deps), /exactly one run.*manualDispatch/);
    assert.deepEqual(h.routes(), [DISPATCH]);
    assert.deepEqual([h.outputs, h.summaries], [[], []]);
  }
});

test('an empty status response cancels the known run and reports the missing status', async () => {
  const h = harness(dispatched(), noContent, noContent);
  await assert.rejects(run(config(), h.deps), /missing run status/i);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, CANCEL]);
  assert.deepEqual(h.statuses(), []);
});

test('an invalid run ID never reaches a URL, output, or summary', async () => {
  const h = harness(dispatched('42/../../other'));
  await assert.rejects(run(config(), h.deps), /invalid run ID/);
  assert.deepEqual(h.routes(), [DISPATCH]);
  assert.deepEqual([h.outputs, h.summaries, h.logs], [[], [], []]);
});

test('a dispatch 404 points at the repository connection and workflow name', async () => {
  const h = harness(json({}, 404));
  await assert.rejects(run(config(), h.deps), error => {
    assert.match(error.message, /404/);
    assert.match(error.message, /repository connection/);
    assert.match(error.message, /workflow name/);
    return true;
  });
});

test('authentication and authorization failures point at token access', async () => {
  for (const code of [401, 403]) {
    const h = harness(json({}, code));
    await assert.rejects(run(config(), h.deps), error => {
      assert.ok(error.message.includes(String(code)));
      assert.match(error.message, /token/);
      assert.match(error.message, /write access/);
      return true;
    });
  }
});

test('a dispatch network failure is preserved, not retried, and reports no run', async () => {
  const failure = new Error('synthetic connection reset');
  const h = harness(throws(failure));
  await assert.rejects(run(config(), h.deps), error => error === failure);
  assert.deepEqual(h.routes(), [DISPATCH]);
  assert.deepEqual([h.outputs, h.summaries], [[], []]);
});

// --- Outputs, log, and result ---------------------------------------------

test('publishes the run ID and URL before the first status request', async () => {
  let published;
  const h = harness(dispatched(), () => {
    published = Object.fromEntries(h.outputs);
    return state('success')();
  });
  await run(config(), h.deps);
  assert.deepEqual(published, { 'run-id': 42, 'run-url': `${BASE}/runs/42` });
});

test('returns the run identity, final status, and URL', async () => {
  const h = harness(dispatched(), state('success'));
  assert.deepEqual(await run(config(), h.deps), { id: 42, status: 'success', url: `${BASE}/runs/42` });
});

test('logs the dispatched run ID and URL', async () => {
  const h = harness(dispatched(), state('success'));
  await run(config(), h.deps);
  assert.ok(h.logs.some(line => line.includes('42') && line.includes(`${BASE}/runs/42`)));
});

test('publishes each observed status in order', async () => {
  const h = harness(dispatched(), state('queued'), state('running'), state('success'));
  await run(config(), h.deps);
  assert.deepEqual(h.statuses(), ['queued', 'running', 'success']);
});

test('publishes the failed status before rejecting', async () => {
  const h = harness(dispatched(), state('failure'));
  await assert.rejects(run(config(), h.deps), /failure/);
  assert.deepEqual(h.statuses(), ['failure']);
});

test('an unrecognized status cannot inject text into outputs or the summary', async () => {
  const h = harness(dispatched(), state('success\ninjected=value'), noContent);
  await assert.rejects(run(config(), h.deps), /unrecognized/);
  assert.deepEqual(h.statuses(), []);
  assert.equal(h.summaries.length, 1);
  assert.doesNotMatch(h.summaries[0], /injected/);
  assert.match(h.summaries[0], /unknown/);
});

test('the token is absent from outputs, logs, summary, and result', async () => {
  const h = harness(dispatched(), state('running'), state('success'));
  const result = await run(config(), h.deps);
  assert.ok(!JSON.stringify([h.outputs, h.logs, h.summaries, result]).includes(TOKEN));
});

// --- Summary --------------------------------------------------------------

test('writes one summary linking the successful run', async () => {
  const h = harness(dispatched(), state('running'), state('success'));
  await run(config(), h.deps);
  assert.equal(h.summaries.length, 1);
  assert.ok(h.summaries[0].includes(`[42](${BASE}/runs/42)`));
  assert.match(h.summaries[0], /success/);
});

test('the summary reports a terminal failure status', async () => {
  const h = harness(dispatched(), state('failure'));
  await assert.rejects(run(config(), h.deps));
  assert.equal(h.summaries.length, 1);
  assert.match(h.summaries[0], /failure/);
});

test('the summary for wait=false reports the still-active status', async () => {
  const h = harness(dispatched(), state('queued'));
  await run(config({ wait: false }), h.deps);
  assert.equal(h.summaries.length, 1);
  assert.match(h.summaries[0], /queued/);
});

test('a foreign run response cannot redirect the summary link', async () => {
  const h = harness(dispatched(), state('success', { id: 99 }), noContent);
  await assert.rejects(run(config(), h.deps), /different run ID/);
  assert.ok(h.summaries[0].includes(`${BASE}/runs/42`));
  assert.doesNotMatch(h.summaries[0], /99|success/);
});

// --- Revision checks ------------------------------------------------------

test('commit comparison ignores hexadecimal letter case', async () => {
  const h = harness(dispatched(), state('success', { trigger_commit_sha: SHA.toUpperCase() }));
  assert.equal((await run(config(), h.deps)).status, 'success');
});

test('fails closed when no expected commit is configured', async () => {
  const h = harness(dispatched(), state('success', { trigger_commit_sha: '' }));
  await assert.rejects(run(config({ sha: '' }), h.deps), /expected GitHub commit/);
  assert.deepEqual(h.statuses(), []);
});

test('a revision change after a valid poll cancels and invalidates the summary', async () => {
  const h = harness(dispatched(), state('running'),
    state('running', { trigger_commit_sha: OTHER_SHA }), noContent);
  await assert.rejects(run(config(), h.deps), /expected GitHub commit/);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, STATUS, CANCEL]);
  assert.match(h.summaries[0], /unknown/);
});

for (const [reason, revision] of [
  ['different', OTHER_SHA], ['missing', undefined], ['non-string', 42],
]) {
  test(`a finished run with a ${reason} commit is neither accepted nor cancelled`, async () => {
    const response = state('success', { trigger_commit_sha: revision });
    const h = harness(dispatched(), response);
    await assert.rejects(run(config(), h.deps), /expected GitHub commit/);
    assert.deepEqual(h.routes(), [DISPATCH, STATUS]);
    assert.deepEqual(h.statuses(), []);
    assert.equal(h.summaries.length, 1);
    assert.match(h.summaries[0], /unknown/);
    assert.doesNotMatch(h.summaries[0], /success/);
  });
}

// --- Polling and deadline -------------------------------------------------

test('sleeps for the poll interval only between status requests', async () => {
  const h = harness(dispatched(), state('queued'), state('running'), state('success'));
  await run(config({ pollMs: 250 }), h.deps);
  assert.deepEqual(h.sleeps.map(s => s.ms), [250, 250]);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, STATUS, STATUS]);
});

test('passes the interruption signal to the poll sleep', async () => {
  const { signal } = new AbortController();
  const h = harness(dispatched(), state('running'), state('success'));
  await run(config(), { ...h.deps, signal });
  assert.equal(h.sleeps[0].options.signal, signal);
});

test('wait=false still fails when the run has already failed', async () => {
  const h = harness(dispatched(), state('failure'));
  await assert.rejects(run(config({ wait: false }), h.deps), /failure/);
  assert.deepEqual(h.sleeps, []);
});

test('dispatch time counts toward the deadline and shortens the final sleep', async () => {
  const h = harness(() => { h.clock = 40; return dispatched()(); }, state('running'), noContent);
  await assert.rejects(run(config({ timeoutMs: 100, pollMs: 1000 }), h.deps), /Timed out/);
  assert.deepEqual(h.sleeps.map(s => s.ms), [60]);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, CANCEL]);
  assert.match(h.summaries[0], /running/);
});

test('a dispatch that consumes the deadline cancels without polling', async () => {
  const h = harness(() => { h.clock = 100; return dispatched()(); }, noContent);
  await assert.rejects(run(config({ timeoutMs: 100 }), h.deps), /Timed out/);
  assert.deepEqual(h.routes(), [DISPATCH, CANCEL]);
});

for (const wait of [true, false]) {
  for (const status of ['running', 'success']) {
    test(`a late ${status} response times out with wait=${wait}`, async () => {
      const h = harness(dispatched(), () => {
        h.clock = 100;
        return state(status)();
      }, noContent);
      await assert.rejects(run(config({ timeoutMs: 100, wait }), h.deps), /Timed out/);
      assert.deepEqual(h.statuses(), []);
      assert.deepEqual(h.summaries, [`Smithers Cloud run [42](${BASE}/runs/42) — unknown\n`]);
      assert.deepEqual(h.sleeps, []);
      assert.deepEqual(h.routes(), status === 'running' ? [DISPATCH, STATUS, CANCEL] : [DISPATCH, STATUS]);
    });
  }
}

test('request timeouts respect the remaining deadline while cleanup gets its own', async t => {
  const limits = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    limits.push(ms);
    return new AbortController().signal;
  });
  const h = harness(() => { h.clock = 40; return dispatched()(); }, state('running'), noContent);
  await assert.rejects(run(config({ timeoutMs: 100, pollMs: 1000 }), h.deps), /Timed out/);
  assert.equal(limits.length, 3);
  assert.ok(limits[0] > 0 && limits[0] <= 100);
  assert.ok(limits[1] > 0 && limits[1] <= 60);
  assert.ok(limits[2] > 0, 'cleanup must have time after the job deadline');
});

test('a stalled status request times out and cancels even with a caller signal', async t => {
  const timeouts = [];
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController();
    timeouts.push(controller);
    return controller.signal;
  });
  const expired = new Error('synthetic request timeout');
  const h = harness(dispatched(), ({ signal }) => {
    const pending = untilAborted(signal);
    timeouts[1].abort(expired);
    return pending;
  }, noContent);
  await assert.rejects(run(config(), { ...h.deps, signal: new AbortController().signal }),
    error => error === expired);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, CANCEL]);
});

// --- Interruption and cleanup ---------------------------------------------

test('interruption aborts an in-flight dispatch without inventing a run to cancel', async () => {
  const controller = new AbortController();
  const reason = new Error('synthetic job cancellation');
  const h = harness(({ signal }) => {
    const pending = untilAborted(signal);
    controller.abort(reason);
    return pending;
  });
  await assert.rejects(run(config(), { ...h.deps, signal: controller.signal }), error => error === reason);
  assert.deepEqual(h.routes(), [DISPATCH]);
});

test('a status HTTP failure cancels the run and hides the response body', async () => {
  const h = harness(dispatched(), json({ detail: 'private-fragment' }, 500), noContent);
  await assert.rejects(run(config(), h.deps), error => {
    assert.match(error.message, /500/);
    assert.doesNotMatch(error.message, /private-fragment/);
    return true;
  });
  assert.equal(h.routes().at(-1), CANCEL);
});

test('failed cleanup keeps the original error, warns safely, and still summarizes', async () => {
  const original = new Error('synthetic status failure');
  const h = harness(dispatched(), throws(original), throws(new Error(`proxy echoed ${TOKEN}`)));
  await assert.rejects(run(config(), h.deps), error => error === original);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, CANCEL]);
  assert.ok(h.logs.some(line => /could not cancel/i.test(line) && line.includes('42')));
  assert.ok(!h.logs.join('\n').includes(TOKEN));
  assert.equal(h.summaries.length, 1);
});

test('waits for cancellation to settle before rejecting', async () => {
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const original = new Error('synthetic status failure');
  const h = harness(dispatched(), throws(original), async () => {
    started.resolve();
    await gate.promise;
    return noContent();
  });
  let settled = false;
  const outcome = run(config(), h.deps).then(
    () => { settled = true; return undefined; },
    error => { settled = true; return error; });
  await started.promise;
  await new Promise(resolve => setImmediate(resolve));
  const settledEarly = settled;
  gate.resolve();
  assert.equal(await outcome, original);
  assert.equal(settledEarly, false);
});

test('an output write failure after dispatch cancels the run', async () => {
  const failure = new Error('synthetic output failure');
  const h = harness(dispatched(), noContent);
  await assert.rejects(run(config(), { ...h.deps, output: () => { throw failure; } }),
    error => error === failure);
  assert.deepEqual(h.routes(), [DISPATCH, CANCEL]);
});

// Identity precedence and error handling at the boundaries between phases.

test('a canonical id wins over a conflicting legacy workflow_run_id', async () => {
  const h = harness(json({ runs: [{ id: 42, workflow_run_id: 7 }] }), state('success'));
  assert.equal((await run(config(), h.deps)).id, 42);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS]);
});

test('an explicit zero id cannot be rescued by a valid legacy id', async () => {
  const h = harness(json({ runs: [{ id: 0, workflow_run_id: 42 }] }));
  await assert.rejects(run(config(), h.deps), /invalid run ID/);
  assert.deepEqual(h.routes(), [DISPATCH]);
  assert.deepEqual(h.summaries, []);
});

test('the largest safe id survives the round trip into both URLs', async () => {
  const id = Number.MAX_SAFE_INTEGER;
  const h = harness(dispatched(id), state('success', { id }));
  const result = await run(config(), h.deps);
  assert.equal(result.url, BASE + '/runs/9007199254740991');
  assert.equal(h.calls[1].url, result.url);
  assert.deepEqual(h.outputs[0], ['run-id', id]);
});

test('status id comparison does not coerce numeric strings', async () => {
  const h = harness(dispatched(), state('success', { id: '42' }), noContent);
  await assert.rejects(run(config(), h.deps), /different run ID/);
  assert.deepEqual(h.statuses(), []);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, CANCEL]);
});

test('a response decoding failure mid-poll retains the last confirmed status', async () => {
  const h = harness(dispatched(), state('blocked'), () => new Response('{'), noContent);
  await assert.rejects(run(config(), h.deps), /Invalid Cloud JSON/);
  assert.deepEqual(h.statuses(), ['blocked']);
  assert.match(h.summaries[0], /blocked\n$/);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, STATUS, CANCEL]);
});

test('a logger failure after dispatch cleans up even before the first poll', async () => {
  const h = harness(dispatched(), noContent);
  const failure = new Error('log stream closed');
  await assert.rejects(run(config(), { ...h.deps, log: throws(failure) }), err => err === failure);
  assert.deepEqual(h.routes(), [DISPATCH, CANCEL]);
  assert.equal(h.summaries.length, 1);
});

test('terminal status output failure never cancels a completed run', async () => {
  const h = harness(dispatched(), state('success'));
  const output = key => { if (key === 'status') throw new Error('output file full'); };
  await assert.rejects(run(config(), { ...h.deps, output }), /output file full/);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS]);
  assert.match(h.summaries[0], /success\n$/);
});

test('summary callback failure surfaces without repeating the dispatch', async () => {
  const h = harness(dispatched(), state('success'));
  const failure = new Error('summary file full');
  await assert.rejects(run(config(), { ...h.deps, summary: throws(failure) }), err => err === failure);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS]);
  assert.deepEqual(h.statuses(), ['success']);
});

test('a zero budget fails before creating any remote state', async () => {
  const h = harness();
  await assert.rejects(run(config({ timeoutMs: 0 }), h.deps), /Timed out/);
  assert.deepEqual(h.routes(), []);
  assert.deepEqual(h.outputs, []);
  assert.deepEqual(h.summaries, []);
});

test('a fractional remaining budget rounds up to a usable request timeout', async t => {
  const seen = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    seen.push(ms);
    return new AbortController().signal;
  });
  const h = harness(() => { h.clock = 9.75; return dispatched()(); }, state('success'));
  await run(config({ timeoutMs: 10 }), h.deps);
  assert.deepEqual(seen, [10, 1]);
});

test('cancellation while reading the response body preserves the reason and cancels once', async () => {
  const controller = new AbortController();
  const cancellation = new Error('job stopped during response');
  const h = harness(dispatched(), ({ signal }) => ({
    ok: true,
    status: 200,
    json() {
      const body = untilAborted(signal);
      controller.abort(cancellation);
      return body;
    },
  }), noContent);

  await assert.rejects(run(config(), { ...h.deps, signal: controller.signal }), err => err === cancellation);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, CANCEL]);
});

test('reporting failures cannot replace a status failure during cancellation', async () => {
  const primary = new Error('status unavailable');
  const h = harness(dispatched(), throws(primary), throws(new Error('cleanup failed')));
  const log = message => {
    if (/could not cancel/i.test(message)) throw new Error('logger closed');
  };
  const summary = throws(new Error('summary file full'));

  await assert.rejects(run(config(), { ...h.deps, log, summary }), err => err === primary);
  assert.deepEqual(h.routes(), [DISPATCH, STATUS, CANCEL]);
});
