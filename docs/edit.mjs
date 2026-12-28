import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every edit must name text that occurs once, so a wrong guess fails instead of landing elsewhere.
export function applyEdits(text, edits) {
  if (!Array.isArray(edits)) throw new Error('Expected an array of edits');
  for (const edit of edits) {
    const { find, replace } = edit ?? {};
    if (typeof find !== 'string' || !find || typeof replace !== 'string') throw new Error('Expected find and replace text');
    if (text.split(find).length !== 2) throw new Error('Edit text must occur exactly once: ' + JSON.stringify(find.slice(0, 80)));
    text = text.replace(find, () => replace);
  }
  if (!text.trim()) throw new Error('The edits empty the page');
  return text;
}

export function unifiedDiff(path, before, after) {
  const dir = mkdtempSync(join(tmpdir(), 'docs-edit-'));
  try {
    writeFileSync(join(dir, 'a'), before);
    writeFileSync(join(dir, 'b'), after);
    // The reader's Git settings can rename the prefixes or start another program.
    const args = ['diff', '--no-index', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', 'a', 'b'];
    const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    try { execFileSync('git', args, { cwd: dir, encoding: 'utf8', env }); return ''; }
    catch (error) {
      if (error.status !== 1) throw error;
      return error.stdout.split('\n').map(line => line
        .replace(/^diff --git a\/a b\/b$/, `diff --git a/${path} b/${path}`)
        .replace(/^--- a\/a$/, `--- a/${path}`).replace(/^\+\+\+ b\/b$/, `+++ b/${path}`)).join('\n');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
