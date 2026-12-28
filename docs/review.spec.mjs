import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviewPage, reviewBatch } from './review.mjs';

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
  const result = await reviewPage(process.cwd(), page, 'fixture', fixture(t, []));
  assert.deepEqual(result.findings, []);
});

test('a contradiction fails the Smithers review', async t => {
  const runtime = fixture(t, [{ file: 'README.md', line: 2, message: 'missing assertion', severity: 'error' }]);
  await assert.rejects(reviewPage(process.cwd(), page, 'fixture', runtime), /finding|missing assertion/i);
});

test('missing model, missing context and absent engine cannot pass', async () => {
  await assert.rejects(reviewPage(process.cwd(), page, ''), /SMITHERS_DOCS_MODEL/);
  await assert.rejects(reviewPage(process.cwd(), { ...page, tests: [{path:'gone.js',contents:''}] }, 'fixture', { executable: '/nonexistent/model' }));
  await assert.rejects(reviewPage(process.cwd(), page, 'fixture', { executable: '/nonexistent/model' }));
});

test('Smithers returns separate verdicts for the same path in different snapshots', async t => {
  const runtime = fixture(t, [
    { file: 'page-1/README.md', line: 2, message: 'asserts three', severity: 'info' },
    { file: 'page-2/README.md', line: 2, message: 'expects four', severity: 'error' }
  ]);
  const other = { ...page, doc: { ...page.doc, contents: '# Example\nThe sum is four.' } };
  const results = await reviewBatch(process.cwd(), [page, other], 'fixture', runtime);
  assert.deepEqual(results.map(r => r.needsUpdate), [false, true]);
  assert.equal(results[1].findings[0].file, 'README.md');
});

test('an empty provider response cannot certify an entire batch', async t => {
  await assert.rejects(reviewBatch(process.cwd(), [page], 'fixture', fixture(t, [])), /Missing review/);
});
