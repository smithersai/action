'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { configuration, run } = require('../dist');

const config = configuration({
  INPUT_TOKEN: 'fixture',
  GITHUB_SHA: 'a'.repeat(40),
  GITHUB_REPOSITORY: 'demo/app',
  'INPUT_API-URL': 'https://cloud.invalid',
});
const url = config.base + '/runs/73';
const dispatch = 'POST ' + config.base + '/workflows/CI/dispatch';
const poll = 'GET ' + url;
const cancel = 'POST ' + url + '/cancel';
const active = ['queued', 'waiting', 'running'];
const timeout = { error: 'Timed out waiting for Smithers Cloud.' };
const summary = status => `Smithers Cloud run [73](${url}) — ${status}\n`;

// Closed-form schedule from PollDeadline.schedule in verify/lean/Policy.lean.
// Compute every nominal request time up front, without advancing a clock or
// carrying a remaining budget between polls. A clipped sleep ends the run.
function expected({ timeoutMs, pollMs, dispatchCost, progress, finalCost }) {
  const costs = progress.map(step => step.decode + step.oversleep);
  const schedule = [...progress, { decode: finalCost }].map(({ decode }, i) => {
    const start = dispatchCost + i * pollMs + costs.slice(0, i).reduce((a, b) => a + b, 0);
    return { start, end: start + decode, status: i === progress.length ? 'success' : active[i] };
  });
  const requested = schedule.filter(p => p.start < timeoutMs);
  const published = schedule.filter(p => p.end < timeoutMs);
  const calls = [dispatch, ...requested.map(() => poll)];
  if (schedule.at(-1).start >= timeoutMs) calls.push(cancel);

  // A late decoded response invalidates the summary. Expiry between requests
  // leaves the preceding published status intact.
  const last = requested.at(-1);
  const reported = last && last.end < timeoutMs ? last.status : 'unknown';
  return {
    calls,
    pollStarts: requested.map(p => p.start),
    sleeps: published
      .filter(p => p.status !== 'success')
      .map(p => Math.min(p.end + pollMs, timeoutMs) - p.end),
    statuses: published.map(p => [p.status, p.end]),
    summaries: [summary(reported)],
    outcome: schedule.at(-1).end < timeoutMs ? { result: { id: 73, url, status: 'success' } } : timeout,
  };
}

async function observe({ timeoutMs, pollMs, dispatchCost, progress, finalCost }) {
  const trace = { calls: [], pollStarts: [], sleeps: [], statuses: [], summaries: [] };
  let elapsed = 0;
  let index = 0;
  const deps = {
    now: () => 100000 + elapsed,
    fetchImpl: async (target, { method }) => {
      const route = method + ' ' + target;
      trace.calls.push(route);
      if (route === dispatch) {
        elapsed += dispatchCost;
        return Response.json({ runs: [{ id: 73 }] });
      }
      if (route === cancel) return new Response(null, { status: 204 });
      assert.equal(route, poll);
      assert.ok(index <= progress.length, 'extra poll after success');
      trace.pollStarts.push(elapsed);
      const i = index++;
      const status = i < progress.length ? active[i] : 'success';
      // Charge the latency only when the response body is decoded.
      return {
        ok: true,
        status: 200,
        json: async () => {
          elapsed += progress[i]?.decode ?? finalCost;
          return { id: 73, trigger_commit_sha: config.sha, status };
        },
      };
    },
    sleep: async ms => {
      trace.sleeps.push(ms);
      elapsed += ms + progress[index - 1].oversleep;
    },
    output: (key, value) => {
      if (key === 'status') trace.statuses.push([value, elapsed]);
    },
    summary: line => trace.summaries.push(line),
  };
  trace.outcome = await run({ ...config, timeoutMs, pollMs }, deps).then(
    result => ({ result }),
    error => ({ error: error.message })
  );
  return trace;
}

function* histories(depth) {
  yield [];
  if (depth > 0) {
    for (const rest of histories(depth - 1)) {
      for (const decode of [0, 2]) {
        for (const oversleep of [0, 2]) yield [{ decode, oversleep }, ...rest];
      }
    }
  }
}

// The longest complete schedule takes 18 ms. Sweep through one millisecond beyond it.
test('one deadline covers dispatch, every progress poll and the final success', async () => {
  let checked = 0;
  for (const progress of histories(2)) {
    for (const dispatchCost of [0, 2]) {
      for (const finalCost of [0, 2]) {
        for (const pollMs of [1, 3]) {
          for (let timeoutMs = 1; timeoutMs <= 19; timeoutMs++) {
            const scenario = { progress, dispatchCost, finalCost, pollMs, timeoutMs };
            assert.deepEqual(await observe(scenario), expected(scenario), JSON.stringify(scenario));
            checked++;
          }
        }
      }
    }
  }
  assert.equal(checked, (1 + 4 + 16) * 2 * 2 * 2 * 19);
});

test('an early oversleep shortens a later sleep and prevents a poll after expiry', async () => {
  const progress = [
    { decode: 1, oversleep: 2 },
    { decode: 1, oversleep: 0 },
    { decode: 1, oversleep: 2 },
  ];
  // Wake at 9 and 15 ms. The third response at 16 leaves 1 ms before expiry.
  const scenario = { progress, dispatchCost: 1, finalCost: 0, pollMs: 5, timeoutMs: 17 };
  assert.deepEqual(await observe(scenario), {
    calls: [dispatch, poll, poll, poll, cancel],
    pollStarts: [1, 9, 15],
    sleeps: [5, 5, 1],
    statuses: [
      ['queued', 2],
      ['waiting', 10],
      ['running', 16],
    ],
    summaries: [summary('running')],
    outcome: timeout,
  });
});

test('poll timeouts switch from the request cap to the remaining budget before cleanup', async t => {
  const timer = t.mock.method(AbortSignal, 'timeout');
  const progress = [
    { decode: 1, oversleep: 0 },
    { decode: 29998, oversleep: 0 },
  ];
  // The two GETs begin with 30002 and 29999 ms left. The last sleep uses
  // the final millisecond, so cancellation needs its own timeout.
  const scenario = { progress, dispatchCost: 29999, finalCost: 0, pollMs: 2, timeoutMs: 60001 };
  assert.deepEqual(await observe(scenario), expected(scenario));
  assert.deepEqual(
    timer.mock.calls.map(call => call.arguments[0]),
    [30000, 30000, 29999, 10000]
  );
});
