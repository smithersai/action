import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { pairs } from './check.mjs';

// Use a dependency map from before the change. Removing a mapping in the
// proposed revision must not hide a test deletion or a test-only edit.
export function impact(map, changed) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('Expected a page map');
  if (!Array.isArray(changed) || changed.some(file => typeof file !== 'string' || !file)) {
    throw new Error('Expected changed paths relative to the project');
  }
  const edits = new Set(changed);
  const affected = [];
  const stale = [];
  for (const [page, tests] of Object.entries(map)) {
    if (page === '$repository') continue;
    if (!page || !Array.isArray(tests) || !tests.length ||
        tests.some(test => typeof test !== 'string' || !test || test === page)) {
      throw new Error('Invalid test mapping for ' + page);
    }
    const touched = tests.filter(file => edits.has(file));
    if (touched.length || edits.has(page)) affected.push(page);
    if (touched.length && !edits.has(page)) stale.push({ page, tests: touched });
  }
  return { affected, stale };
}

export async function checkImpact(root, map, changed, review) {
  const { affected, stale } = impact(map, changed);
  if (!Object.keys(map).some(key => key !== '$repository')) throw new Error('No documentation mapped');
  if (stale.length) throw new Error('Update the linked pages: ' + JSON.stringify(stale));
  if (!affected.length) return { affected };
  // Only open current, affected text files. This rejects deleted tests and
  // deleted pages even when both paths appeared in the diff.
  const selected = Object.fromEntries(affected.map(page => [page, map[page]]));
  for (const pair of pairs(root, selected)) {
    if (!pair.doc.contents.trim()) throw new Error('Empty page: ' + pair.doc.path);
    if (review) await review(root, pair);
  }
  return { affected };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mapPath, option, ...extra] = process.argv.slice(2);
  if (!mapPath || (option !== undefined && option !== '--review') || extra.length) {
    throw new Error('Usage: node impact.mjs TRUSTED_MAP.json [--review] < changed-paths.nul');
  }
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));
  const input = readFileSync(0, 'utf8');
  if (input && !input.endsWith('\0')) throw new Error('Use NUL-terminated paths');
  const changed = input ? input.slice(0, -1).split('\0') : [];
  let review;
  if (option === '--review') {
    const { reviewPage } = await import('./review.mjs');
    review = (root, pair) => reviewPage(root, pair, process.env.SMITHERS_DOCS_MODEL);
  }
  console.log(JSON.stringify(await checkImpact(process.cwd(), map, changed, review)));
}
