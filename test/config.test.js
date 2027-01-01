'use strict';
// Public option behavior of configuration().
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configuration } = require('../dist/index.js');

const EVENT_SHA = 'a'.repeat(40);
const HEAD_SHA = 'b'.repeat(40);
const INPUT_SHA = 'c'.repeat(40);

const configure = (overrides = {}) => configuration({
  INPUT_TOKEN: 'fixture-token',
  GITHUB_REPOSITORY: 'team/repo',
  GITHUB_REF_NAME: 'trunk',
  GITHUB_SHA: EVENT_SHA,
  ...overrides,
});

const captureError = overrides => {
  try {
    configure(overrides);
  } catch (error) {
    return error;
  }
  return assert.fail('configuration() should have thrown');
};

const payload = (head = {}) => ({
  pull_request: { head: { repo: { full_name: 'team/repo' }, sha: HEAD_SHA, ...head } },
});

// Writes the event to a temporary file and returns the matching environment.
function pullRequest(t, event = payload()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'action-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'event.json');
  fs.writeFileSync(file, typeof event === 'string' ? event : JSON.stringify(event));
  return { GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: file };
}

// --- Token ---

test('token: surrounding whitespace from a stored secret is removed', () => {
  assert.equal(configure({ INPUT_TOKEN: '  fixture-token\n' }).token, 'fixture-token');
});

test('token: a rejected multiline token is not echoed in the error', () => {
  const { message } = captureError({ INPUT_TOKEN: 'first-part\nsecond-part' });
  assert.match(message, /token/);
  assert.doesNotMatch(message, /first-part|second-part/);
});

test('token: a runner identity token cannot stand in for the workflow token', () => {
  assert.throws(() => configure({ INPUT_TOKEN: '', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fixture' }), /token input/);
});

// --- API URL ---

test('api-url: rejects an insecure origin', () => {
  assert.throws(() => configure({ 'INPUT_API-URL': 'http://api.example' }), /HTTPS/);
});

test('api-url: defaults to the documented Cloud origin', () => {
  assert.equal(configure().base, 'https://api.jjhub.tech/api/repos/team/repo');
});

test('api-url: a bare origin and an /api URL address the same endpoint', () => {
  for (const url of ['https://api.example', 'https://api.example/api', 'https://api.example/api/']) {
    assert.equal(configure({ 'INPUT_API-URL': url }).base, 'https://api.example/api/repos/team/repo');
  }
});

test('api-url: a custom HTTPS port is preserved', () => {
  assert.equal(configure({ 'INPUT_API-URL': 'https://api.example:8443' }).base,
    'https://api.example:8443/api/repos/team/repo');
});

test('api-url: embedded credentials are rejected without being echoed', () => {
  const { message } = captureError({ 'INPUT_API-URL': 'https://fixture-user:fixture-pass@api.example' });
  assert.match(message, /api-url/);
  assert.doesNotMatch(message, /fixture-user|fixture-pass/);
});

test('api-url: a query or fragment is rejected instead of being dropped', () => {
  for (const suffix of ['?tenant=one', '#section']) {
    assert.throws(() => configure({ 'INPUT_API-URL': `https://api.example/api${suffix}` }), /api-url/);
  }
});

test('api-url: an unsupported path is rejected instead of being dropped', () => {
  assert.throws(() => configure({ 'INPUT_API-URL': 'https://api.example/v2' }), /api-url/);
});

test('api-url: a host without a scheme is rejected', () => {
  assert.throws(() => configure({ 'INPUT_API-URL': 'api.example' }));
});

// --- Repository ---

test('repository: an explicit Cloud repository overrides GITHUB_REPOSITORY', () => {
  assert.equal(configure({ INPUT_REPOSITORY: 'cloud/project' }).base,
    'https://api.jjhub.tech/api/repos/cloud/project');
});

test('repository: an explicit repository suffices when GITHUB_REPOSITORY is absent', () => {
  assert.equal(configure({ GITHUB_REPOSITORY: undefined, INPUT_REPOSITORY: 'cloud/project' }).base,
    'https://api.jjhub.tech/api/repos/cloud/project');
});

test('repository: dots, underscores, and hyphens in names are preserved', () => {
  assert.equal(configure({ INPUT_REPOSITORY: 'my-team/.config_repo.js' }).base,
    'https://api.jjhub.tech/api/repos/my-team/.config_repo.js');
});

test('repository: is required when neither the input nor GitHub context supplies it', () => {
  assert.throws(() => configure({ GITHUB_REPOSITORY: undefined }), /repository/);
});

test('repository: values that would alter the API path or query are rejected', () => {
  for (const value of ['team/repo/extra', 'team/repo?x=1', 'team/repo#x', 'team/%2e%2e', '../repo', 'team/.', 'team/..']) {
    assert.throws(() => configure({ INPUT_REPOSITORY: value }), /owner\/name/, value);
  }
});

// --- Workflow ---

test('workflow: rejects relative path segments', () => {
  for (const value of ['.', '..']) {
    assert.throws(() => configure({ INPUT_WORKFLOW: value }), /Invalid workflow name/);
  }
});

test('workflow: defaults to CI', () => {
  assert.equal(configure().workflow, 'CI');
});

test('workflow: a custom name keeps its case and internal spaces, unencoded', () => {
  assert.equal(configure({ INPUT_WORKFLOW: 'Node CI / Release' }).workflow, 'Node CI / Release');
});

test('workflow: a blank name is rejected instead of dispatching the default', () => {
  assert.throws(() => configure({ INPUT_WORKFLOW: '   ' }), /workflow/);
});

// --- Ref ---

test('ref: an explicit ref overrides both GitHub branch variables', () => {
  assert.equal(configure({
    INPUT_REF: 'release', GITHUB_HEAD_REF: 'feature', GITHUB_REF_NAME: '12/merge',
  }).ref, 'release');
});

test('ref: the PR head branch is preferred over the synthetic merge ref', t => {
  assert.equal(configure({
    ...pullRequest(t), GITHUB_HEAD_REF: 'feature/login', GITHUB_REF_NAME: '12/merge',
  }).ref, 'feature/login');
});

test('ref: an empty GITHUB_HEAD_REF on push falls back to GITHUB_REF_NAME', () => {
  assert.equal(configure({ GITHUB_HEAD_REF: '', GITHUB_REF_NAME: 'topic' }).ref, 'topic');
});

test('ref: a PR event branch respects explicit overrides and runner defaults', t => {
  const event = pullRequest(t, payload({ ref: 'feature/from-event' }));
  assert.equal(configure({ ...event, INPUT_REF: 'release' }).ref, 'release');
  assert.equal(configure({ ...event, GITHUB_HEAD_REF: '' }).ref, 'feature/from-event');
  for (const ref of [undefined, ' ', 123]) {
    assert.equal(configure(pullRequest(t, payload({ ref }))).ref, 'trunk');
  }
});

test('Docs: Without a branch or an explicit ref, the action dispatches on `main`.', () => {
  assert.equal(configure({ INPUT_REF: '', GITHUB_HEAD_REF: '', GITHUB_REF_NAME: '' }).ref, 'main');
});

// --- Commit outside pull requests ---

test('sha: defaults to GITHUB_SHA for a push', () => {
  assert.equal(configure({ GITHUB_EVENT_NAME: 'push' }).sha, EVENT_SHA);
});

test('sha: an explicit commit overrides GITHUB_SHA', () => {
  assert.equal(configure({ INPUT_SHA }).sha, INPUT_SHA);
});

test('sha: uppercase object IDs are normalized to lowercase', () => {
  assert.equal(configure({ INPUT_SHA: 'ABCDEF0123'.repeat(4) }).sha, 'abcdef0123'.repeat(4));
});

test('sha: full SHA-256 object IDs are supported', () => {
  const sha256 = '0123456789abcdef'.repeat(4);
  assert.equal(configure({ INPUT_SHA: sha256 }).sha, sha256);
});

for (const value of ['abc1234', 'main', ' ', 'a'.repeat(39), 'a'.repeat(41), 'b'.repeat(63), 'b'.repeat(65)]) {
  test(`sha: rejects a non-commit value ${JSON.stringify(value)}`, () => {
    assert.throws(() => configure({ INPUT_SHA: value }), /full commit object ID/);
  });
}

test('sha: is required when neither the input nor GitHub context supplies it', () => {
  assert.throws(() => configure({ GITHUB_SHA: undefined }), /sha/);
});

test('sha: a push does not depend on a readable event payload', t => {
  const event = pullRequest(t, 'not JSON');
  assert.equal(configure({ ...event, GITHUB_EVENT_NAME: 'push' }).sha, EVENT_SHA);
});

test('empty action.yml defaults fall back to GitHub context', () => {
  const config = configure({ INPUT_REPOSITORY: '', INPUT_REF: '', INPUT_SHA: '' });
  assert.equal(config.base, 'https://api.jjhub.tech/api/repos/team/repo');
  assert.equal(config.ref, 'trunk');
  assert.equal(config.sha, EVENT_SHA);
});

// --- Pull requests ---

test('pull_request: a missing event file cannot establish trust', () => {
  assert.throws(() => configure({ GITHUB_EVENT_NAME: 'pull_request' }), /Missing PR event/);
});

test('pull_request: an explicit SHA cannot make a fork trusted', t => {
  const event = pullRequest(t, payload({ repo: { full_name: 'other/repo' } }));
  assert.throws(() => configure({ ...event, INPUT_SHA }), /Untrusted/);
});

test('pull_request: expects the PR head commit, not the GITHUB_SHA merge commit', t => {
  assert.equal(configure(pullRequest(t)).sha, HEAD_SHA);
});

test('pull_request: an explicit SHA overrides the head commit of a trusted PR', t => {
  assert.equal(configure({ ...pullRequest(t), INPUT_SHA }).sha, INPUT_SHA);
});

test('pull_request: a missing head SHA does not fall back to the merge commit', t => {
  assert.throws(() => configure(pullRequest(t, payload({ sha: undefined }))), /head SHA/);
});

test('pull_request: the payload head SHA must be a full object ID', t => {
  assert.throws(() => configure(pullRequest(t, payload({ sha: 'feature' }))), /full commit object ID/);
});

test('pull_request: a deleted head repository is untrusted', t => {
  assert.throws(() => configure(pullRequest(t, payload({ repo: null }))), /Untrusted/);
});

test('pull_request: a payload without pull request data is untrusted', t => {
  assert.throws(() => configure(pullRequest(t, {})), /Untrusted/);
});

test('pull_request: trust cannot be established without GITHUB_REPOSITORY', t => {
  const event = pullRequest(t, payload({ repo: {} }));
  assert.throws(() => configure({
    ...event, GITHUB_REPOSITORY: undefined, INPUT_REPOSITORY: 'team/repo',
  }), /Untrusted/);
});

test('pull_request: naming a fork in the repository input does not make it trusted', t => {
  const event = pullRequest(t, payload({ repo: { full_name: 'other/repo' } }));
  assert.throws(() => configure({ ...event, INPUT_REPOSITORY: 'other/repo' }), /Untrusted/);
});

test('pull_request: a trusted PR may target a differently named Cloud repository', t => {
  const config = configure({ ...pullRequest(t), INPUT_REPOSITORY: 'cloud/project' });
  assert.equal(config.base, 'https://api.jjhub.tech/api/repos/cloud/project');
  assert.equal(config.sha, HEAD_SHA);
});

test('pull_request: a corrupt event file fails even with an explicit SHA', t => {
  assert.throws(() => configure({ ...pullRequest(t, '{"pull_request":'), INPUT_SHA }));
});

test('pull_request_target: stays unsupported for a same-repository PR with an explicit SHA', t => {
  assert.throws(() => configure({
    ...pullRequest(t), GITHUB_EVENT_NAME: 'pull_request_target', INPUT_SHA,
  }), /unsupported/);
});

// --- Workflow inputs ---

test('inputs-json: defaults to an empty object', () => {
  assert.deepEqual(configure().inputs, {});
});

test('inputs-json: multiline JSON preserves nested values and their types', () => {
  const inputs = { target: 'prod', retries: 0, dryRun: false, note: null, matrix: { node: [24, 26] } };
  assert.deepEqual(configure({ 'INPUT_INPUTS-JSON': `${JSON.stringify(inputs, null, 2)}\n` }).inputs, inputs);
});

test('inputs-json: malformed JSON is reported without echoing its content', () => {
  const { message } = captureError({ 'INPUT_INPUTS-JSON': '{"key": private-fragment}' });
  assert.match(message, /inputs-json/);
  assert.doesNotMatch(message, /private-fragment/);
});

test('inputs-json: arrays, null and scalar JSON values are not accepted as objects', () => {
  for (const value of ['[]', 'null', '"text"', '1', 'true']) {
    assert.throws(() => configure({ 'INPUT_INPUTS-JSON': value }), /JSON object/, value);
  }
});

// --- Waiting, timeout, and polling ---

test('wait: defaults to true and "false" becomes a boolean', () => {
  assert.equal(configure().wait, true);
  assert.equal(configure({ INPUT_WAIT: 'false' }).wait, false);
});

test('wait: rejects non-boolean input', () => {
  assert.throws(() => configure({ INPUT_WAIT: 'yes' }), /true or false/);
});

test('timing: defaults to a 60 minute timeout and 15 second polling', () => {
  const { timeoutMs, pollMs } = configure();
  assert.deepEqual({ timeoutMs, pollMs }, { timeoutMs: 3_600_000, pollMs: 15_000 });
});

test('timing: minutes and seconds are converted independently, including fractions', () => {
  const { timeoutMs, pollMs } = configure({ 'INPUT_TIMEOUT-MINUTES': '1.5', 'INPUT_POLL-SECONDS': '0.5' });
  assert.deepEqual({ timeoutMs, pollMs }, { timeoutMs: 90_000, pollMs: 500 });
});

test('timing: the documented maximums are inclusive', () => {
  const { timeoutMs, pollMs } = configure({ 'INPUT_TIMEOUT-MINUTES': '350', 'INPUT_POLL-SECONDS': '300' });
  assert.deepEqual({ timeoutMs, pollMs }, { timeoutMs: 21_000_000, pollMs: 300_000 });
});

test('timeout-minutes: values outside the positive range up to 350 are rejected', () => {
  for (const value of ['0', '351']) {
    assert.throws(() => configure({ 'INPUT_TIMEOUT-MINUTES': value }), /timeout-minutes.*350/, value);
  }
});

test('poll-seconds: non-positive values and values above 300 are rejected', () => {
  for (const value of ['-1', '0', '301']) {
    assert.throws(() => configure({ 'INPUT_POLL-SECONDS': value }), /poll-seconds.*300/, value);
  }
});

test('timing: values with unit suffixes are rejected instead of partially parsed', () => {
  assert.throws(() => configure({ 'INPUT_TIMEOUT-MINUTES': '10m' }), /timeout-minutes/);
  assert.throws(() => configure({ 'INPUT_POLL-SECONDS': '15s' }), /poll-seconds/);
});
