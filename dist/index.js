'use strict';

// Deliberately dependency-free: this file is the reviewed, executable artifact.
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

function configuration(env) {
  const input = (key, fallback = '') => (env[`INPUT_${key.toUpperCase()}`] || fallback).trim();
  const token = input('token');
  if (!token || /[\r\n]/.test(token)) throw new Error('Set the token input to a Smithers Cloud workflow-write token.');
  const api = new URL(input('api-url', 'https://api.jjhub.tech'));
  if (api.protocol !== 'https:' || api.username || api.password || api.search || api.hash || !['/', '/api', '/api/'].includes(api.pathname)) {
    throw new Error('api-url must be an HTTPS origin, optionally ending in /api, without credentials or a query.');
  }
  const repository = input('repository', env.GITHUB_REPOSITORY);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || repository.split('/').some(x => x === '.' || x === '..')) {
    throw new Error('repository must be the connected Smithers Cloud owner/name.');
  }
  const workflow = input('workflow', 'CI');
  if (!workflow || workflow === '.' || workflow === '..') throw new Error('Invalid workflow name.');
  let eventRef;
  let sha = input('sha', env.GITHUB_SHA);
  if (env.GITHUB_EVENT_NAME === 'pull_request_target') throw new Error('Privileged PR events are unsupported.');
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    if (!env.GITHUB_EVENT_PATH) throw new Error('Missing PR event.');
    const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    const head = event.pull_request?.head;
    if (!env.GITHUB_REPOSITORY || head?.repo?.full_name !== env.GITHUB_REPOSITORY) throw new Error('Untrusted PR repository.');
    if (typeof head.ref === 'string') eventRef = head.ref.trim();
    sha = input('sha') || head.sha;
    if (!sha) throw new Error('The pull_request event has no head SHA.');
  }
  const ref = input('ref', env.GITHUB_HEAD_REF || eventRef || env.GITHUB_REF_NAME || 'main');
  if (typeof sha !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)) throw new Error('sha must be a full commit object ID.');
  let inputs;
  try { inputs = JSON.parse(input('inputs-json', '{}')); }
  catch { throw new Error('Invalid inputs-json.'); }
  if (!inputs || Array.isArray(inputs) || typeof inputs !== 'object') throw new Error('inputs-json must be a JSON object.');
  const wait = input('wait', 'true');
  if (!['true', 'false'].includes(wait)) throw new Error('wait must be true or false.');
  const number = (key, fallback, max) => {
    const value = Number(input(key, fallback));
    if (!Number.isFinite(value) || value <= 0 || value > max) throw new Error(`${key} must be positive and at most ${max}.`);
    return value;
  };
  return { token, base: `${api.origin}/api/repos/${repository}`, workflow, ref, sha: sha.toLowerCase(), inputs,
    wait: wait === 'true', timeoutMs: number('timeout-minutes', '60', 350) * 60000,
    pollMs: number('poll-seconds', '15', 300) * 1000 };
}

function escapeCommand(value) {
  return String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

async function run(config, { fetchImpl = fetch, sleep = delay, now = Date.now, signal,
  output = () => {}, summary = () => {}, log = () => {} } = {}) {
  const deadline = now() + config.timeoutMs;
  const request = async (path, method = 'GET', body, cleanup = false) => {
    const remaining = deadline - now();
    if (!cleanup && remaining <= 0) throw new Error('Timed out waiting for Smithers Cloud.');
    const timeout = AbortSignal.timeout(cleanup ? 10000 : Math.max(1, Math.min(30000, Math.ceil(remaining))));
    const requestSignal = signal && !cleanup ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetchImpl(config.base + path, {
      method, redirect: 'error',
      headers: { authorization: `Bearer ${config.token}`, accept: 'application/json', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: requestSignal,
    });
    if (!response.ok) {
      // Do not print response bodies: servers/proxies can echo request secrets.
      const hint = response.status === 404 ? ' Verify the Cloud repository connection and workflow name.' :
        response.status === 401 || response.status === 403 ? ' Verify the Cloud token and repository write access.' : '';
      throw new Error(`Smithers Cloud ${method} returned HTTP ${response.status}.${hint}`);
    }
    if (response.status === 204) return null;
    try { return await response.json(); }
    catch {
      requestSignal.throwIfAborted();
      throw new Error('Invalid Cloud JSON response.');
    }
  };

  // A secondary reporting failure must never replace the original run error.
  const warn = message => {
    try { log(message); } catch { /* The log stream itself may have closed. */ }
  };
  let failed = false;
  let id;
  let terminal = false;
  let status = 'unknown';
  try {
    const dispatched = await request(`/workflows/${encodeURIComponent(config.workflow)}/dispatch`, 'POST', { ref: config.ref, inputs: config.inputs });
    if (!Array.isArray(dispatched?.runs) || dispatched.runs.length !== 1 || !dispatched.runs[0]) {
      throw new Error('Dispatch must return exactly one run. Ensure the workflow declares on.manualDispatch().');
    }
    id = dispatched.runs[0].id ?? dispatched.runs[0].workflow_run_id;
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Dispatch returned an invalid run ID.');
    const url = `${config.base}/runs/${id}`;
    output('run-id', id);
    output('run-url', url);
    log(`Smithers Cloud run ${id}: ${url}`);
    for (;;) {
      const current = await request(`/runs/${id}`);
      if (current == null) throw new Error('Missing run status in the Smithers Cloud response.');
      if (current.id !== id) throw new Error('Run status response has a different run ID.');
      status = 'unknown';
      const nextStatus = current.status;
      terminal = ['success', 'failure', 'cancelled', 'error'].includes(nextStatus);
      if (!config.sha || typeof current.trigger_commit_sha !== 'string' || current.trigger_commit_sha.toLowerCase() !== config.sha) {
        throw new Error('Cloud run does not match the expected GitHub commit. Synchronize that revision before dispatching.');
      }
      if (!terminal && !['queued', 'pending', 'running', 'waiting', 'blocked'].includes(nextStatus)) {
        throw new Error('Cloud returned an unrecognized run status.');
      }
      // A response can finish decoding after its request timer expires.
      if (now() >= deadline) throw new Error('Timed out waiting for Smithers Cloud.');
      status = nextStatus;
      output('status', status);
      if (terminal || !config.wait) break;
      await sleep(Math.min(config.pollMs, deadline - now()), undefined, { signal });
    }
    if (terminal && status !== 'success') throw new Error(`Smithers Cloud run ${id} finished with status ${status}.`);
    return { id, status, url };
  } catch (error) {
    failed = true;
    if (Number.isSafeInteger(id) && id > 0 && !terminal) {
      try { await request(`/runs/${id}/cancel`, 'POST', undefined, true); }
      catch { warn(`Could not cancel Cloud run ${id}; check its status in Smithers Cloud.`); }
    }
    throw error;
  } finally {
    if (Number.isSafeInteger(id) && id > 0) {
      try {
        summary(`Smithers Cloud run [${id}](${config.base}/runs/${id}) — ${status}\n`);
      } catch (error) {
        if (!failed) throw error;
        warn(`Could not write the summary for Cloud run ${id}.`);
      }
    }
  }
}

async function main() {
  const config = configuration(process.env);
  console.log(`::add-mask::${escapeCommand(config.token)}`);
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error('GitHub job cancelled.'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    await run(config, {
      signal: controller.signal,
      output: (key, value) => { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`); },
      summary: text => { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text); },
      log: console.log,
    });
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

if (require.main === module) {
  main().catch(error => {
    const token = process.env.INPUT_TOKEN?.trim();
    const message = token ? String(error.message).split(token).join('[REDACTED]') : String(error.message);
    console.error(`::error::${escapeCommand(message)}`);
    process.exitCode = 1;
  });
}
module.exports = { configuration, run, escapeCommand };
