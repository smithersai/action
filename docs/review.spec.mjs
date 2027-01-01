import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { engineFor, proposeEdit, reviewPage, reviewBatch } from './review.mjs';

const page = {
  doc: { path: 'README.md', contents: '# Example\nThe sum is three.' },
  tests: [{ path: 'test/sum.test.js', contents: 'assert.equal(sum(1, 2), 3)' }]
};

// Smithers' executable test seam captures the real review prompt with no provider access.
function fixture(t, findings) {
  const dir = mkdtempSync(join(tmpdir(), 'docs-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const executable = join(dir, 'review');
  const event = { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(findings) } };
  writeFileSync(executable, [
    '#!/bin/sh',
    'input=$(cat)',
    'case "$input" in *"The sum is three."*"assert.equal(sum(1, 2), 3)"*) ;; *) exit 17 ;; esac',
    'printf "%s\\n" ' + "'" + JSON.stringify(event) + "'",
    'echo \'{"type":"turn.completed"}\''
  ].join('\n'), { mode: 0o700 });
  return { executable };
}

test('a page and the current test body reach the same Smithers prompt', async t => {
  const result = await reviewPage(process.cwd(), page, 'gpt-fixture', fixture(t, []));
  assert.deepEqual(result.findings, []);
});

test('a contradiction fails the Smithers review', async t => {
  const runtime = fixture(t, [{ file: 'README.md', line: 2, message: 'missing assertion', severity: 'error' }]);
  await assert.rejects(reviewPage(process.cwd(), page, 'gpt-fixture', runtime), /finding|missing assertion/i);
});

test('missing model, missing context and absent engine cannot pass', async () => {
  await assert.rejects(reviewPage(process.cwd(), page, ''), /SMITHERS_DOCS_MODEL/);
  await assert.rejects(reviewPage(process.cwd(), { ...page, tests: [{path:'gone.js',contents:''}] }, 'gpt-fixture', { executable: '/nonexistent/model' }));
  await assert.rejects(reviewPage(process.cwd(), page, 'gpt-fixture', { executable: '/nonexistent/model' }));
});

test('Smithers returns separate verdicts for the same path in different snapshots', async t => {
  const runtime = fixture(t, [
    { file: 'page-1/README.md', line: 2, message: 'asserts three', severity: 'info' },
    { file: 'page-2/README.md', line: 2, message: 'expects four', severity: 'error' }
  ]);
  const other = { ...page, doc: { ...page.doc, contents: '# Example\nThe sum is four.' } };
  const results = await reviewBatch(process.cwd(), [page, other], 'gpt-fixture', runtime);
  assert.deepEqual(results.map(r => r.needsUpdate), [false, true]);
  assert.equal(results[1].findings[0].file, 'README.md');
});

test('an empty provider response cannot certify an entire batch', async t => {
  await assert.rejects(reviewBatch(process.cwd(), [page], 'gpt-fixture', fixture(t, [])), /Missing review/);
});

// The Claude CLI prints one JSON result. The fixture also checks the model flag.
function claude(t, answer, expected = 'The sum is three.') {
  const dir = mkdtempSync(join(tmpdir(), 'docs-claude-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const executable = join(dir, 'claude');
  const result = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(answer) });
  writeFileSync(join(dir, 'answer.json'), result);
  writeFileSync(executable, [
    '#!/bin/sh',
    'case "$*" in *"--model claude-fixture"*) ;; *) exit 18 ;; esac',
    'input=$(cat)',
    'case "$input" in *"' + expected + '"*) ;; *) exit 17 ;; esac',
    'cat ' + JSON.stringify(join(dir, 'answer.json'))
  ].join('\n'), { mode: 0o700 });
  return { executable };
}

test('the model name selects the provider, and an unknown name stops the review', async t => {
  assert.equal(engineFor('claude-opus-5-6'), 'claude');
  assert.equal(engineFor('gpt-6-astra'), 'codex');
  for (const model of ['', ' ', 'gemini-3-pro', undefined]) assert.throws(() => engineFor(model));
  const [result] = await reviewBatch(process.cwd(), [page], 'claude-fixture',
    claude(t, [{ file: 'page-1/README.md', line: 2, message: 'asserts three', severity: 'info' }]));
  assert.equal(result.needsUpdate, false);
  // A Codex envelope is not a Claude answer, so a mismatched CLI cannot pass.
  const codex = fixture(t, [{ file: 'page-1/README.md', line: 2, message: 'asserts three', severity: 'info' }]);
  assert.equal((await reviewBatch(process.cwd(), [page], 'gpt-fixture', codex))[0].needsUpdate, false);
  await assert.rejects(reviewBatch(process.cwd(), [page], 'claude-fixture', codex), error => error._tag === 'smithers-build/LlmReviewError' && error.phase === 'parse');
});

test('a proposed correction is a patch against the page and leaves other text alone', async t => {
  const wrong = { ...page, doc: { path: 'docs/sum.md', contents: '# Example\nThe sum is four.\nKeep this.\n' } };
  const findings = [{ file: 'docs/sum.md', line: 2, message: 'asserts three', severity: 'error' }];
  const patch = await proposeEdit(process.cwd(), wrong, findings, 'claude-fixture',
    claude(t, [{ find: 'The sum is four.', replace: 'The sum is three.' }], 'The sum is four.'));
  assert.match(patch, /^--- a\/docs\/sum\.md$/m);
  assert.match(patch, /^-The sum is four\.\n\+The sum is three\.$/m);
  assert.doesNotMatch(patch, /^[-+]Keep this/m);
  assert.equal(await proposeEdit(process.cwd(), wrong, findings, 'claude-fixture', claude(t, [], 'The sum is four.')), '');
  await assert.rejects(proposeEdit(process.cwd(), wrong, findings, 'claude-fixture',
    claude(t, [{ find: 'not on the page', replace: 'x' }], 'The sum is four.')), /exactly once/);
});

test('a draft can swap two values that each occur once in the original page', async t => {
  const wrong = { ...page, doc: { ...page.doc, contents: 'The sum is four. The next value is three.\n' } };
  const findings = [{ file: 'README.md', line: 1, message: 'values are reversed', severity: 'error' }];
  const runtime = claude(t, [{ find: 'three', replace: 'four' }, { find: 'four', replace: 'three' }], 'The sum is four.');
  const patch = await proposeEdit(process.cwd(), wrong, findings, 'claude-fixture', runtime);
  assert.match(patch, /^\+The sum is three\. The next value is four\.$/m);
});

test('a draft rejects overlapping or ambiguous matches and text introduced by an earlier edit', async t => {
  const wrong = { ...page, doc: { ...page.doc, contents: 'The sum is 111.\n' } };
  const findings = [{ file: 'README.md', line: 1, message: 'asserts three', severity: 'error' }];
  const draft = edits => proposeEdit(process.cwd(), wrong, findings, 'claude-fixture', claude(t, edits, 'The sum is 111.'));
  await assert.rejects(draft([{ find: '11', replace: '3' }]), /exactly once/);
  await assert.rejects(draft([{ find: '111', replace: '3' }, { find: '3', replace: '4' }]), /exactly once/);
  await assert.rejects(draft([{ find: '111', replace: '3' }, { find: 'is 111', replace: 'is 4' }]), /overlap/);
});

test('a finding on a mapped test counts against its page, and one outside every page is refused', async t => {
  const on = file => [{ file, line: 1, message: 'asserts three', severity: 'error' }];
  const [result] = await reviewBatch(process.cwd(), [page], 'gpt-fixture', fixture(t, on('page-1/test/sum.test.js')));
  assert.deepEqual(result, { needsUpdate: true, findings: [{ file: 'README.md', message: 'test/sum.test.js:1: asserts three', severity: 'error' }] });
  await assert.rejects(reviewBatch(process.cwd(), [page], 'gpt-fixture', fixture(t, on('page-2/README.md'))));
});

test('text shaped like a credential is a warning, never a contradiction', async t => {
  const doc = { path: 'README.md', contents: '# Example\nThe sum is three.\n.api_key = "mock",\n' };
  const [result] = await reviewBatch(process.cwd(), [{ ...page, doc }], 'gpt-fixture',
    fixture(t, [{ file: 'page-1/README.md', line: 2, message: 'asserts three', severity: 'info' }]));
  assert.deepEqual(result.findings.map(f => f.severity).sort(), ['info', 'warning']);
  assert.match(result.findings.find(f => f.severity === 'warning').message, /credential/);
  // Smithers' own warning is not a review of the page.
  await assert.rejects(reviewBatch(process.cwd(), [{ ...page, doc }], 'gpt-fixture', fixture(t, [])), /Missing review/);
});

test('a correction request masks tests and findings, and refuses a page that needs masking', async t => {
  const wrong = [{ file: 'README.md', line: 2, message: 'asserts three', severity: 'error' }];
  const fake = claude(t, [], 'The sum is four.');
  const sent = join(dirname(fake.executable), 'sent');
  writeFileSync(fake.executable, readFileSync(fake.executable, 'utf8').replace('input=$(cat)', 'input=$(cat); printf %s "$input" > ' + sent));
  const ask = async (contents, test = '', message = 'asserts three') => {
    const answer = await proposeEdit(process.cwd(), { doc: { path: 'README.md', contents: 'The sum is four.\n' + contents },
      tests: [{ path: 'test/sum.test.js', contents: test }] }, [{ ...wrong[0], message }], 'claude-fixture', fake);
    return [answer, readFileSync(sent, 'utf8')];
  };
  // Smithers masks the second value without reporting it, because it looks like a sample.
  for (const value of ['k9Xw2LmQ8rTz4VbN', 'test-k9Xw2LmQ8rTz']) {
    const secret = 'api_key = "' + value + '"';
    await assert.rejects(ask(secret), /the page holds text shaped like a credential/);
    for (const [answer, prompt] of [await ask('', secret), await ask('', '', secret)]) {
      assert.equal(answer, '');
      assert.match(prompt, /The sum is four/);
      assert.doesNotMatch(prompt, new RegExp(value));
    }
  }
  assert.equal((await ask('', 'const token = await login();'))[0], '');
});
