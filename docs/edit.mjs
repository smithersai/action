import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Locate every quote on the original page so replacements cannot change later matches.
export function applyEdits(text, edits) {
  if (!Array.isArray(edits)) throw new Error('Expected an array of edits');
  const ranges = edits.map(edit => {
    const { find, replace } = edit ?? {};
    if (typeof find !== 'string' || !find || typeof replace !== 'string') throw new Error('Expected find and replace text');
    const start = text.indexOf(find);
    if (start < 0 || start !== text.lastIndexOf(find)) {
      throw new Error('Edit text must occur exactly once: ' + JSON.stringify(find.slice(0, 80)));
    }
    return { start, end: start + find.length, replace };
  }).sort((a, b) => a.start - b.start);

  let result = '', cursor = 0;
  for (const { start, end, replace } of ranges) {
    if (start < cursor) throw new Error('Edits overlap on the original page');
    result += text.slice(cursor, start) + replace;
    cursor = end;
  }
  result += text.slice(cursor);
  if (!result.trim()) throw new Error('The edits empty the page');
  return result;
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
