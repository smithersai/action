import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkImpact } from '../impact.mjs';
import { pairs } from '../check.mjs';

const manifest = '.smithers/doc-tests.json';
const base = process.env.INPUT_BASE;
if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Provide the full base commit ID');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const root = process.cwd();
const current = JSON.parse(readFileSync(manifest, 'utf8'));
const pages = pairs(root);
const firstPush = /^0+$/.test(base);
if (!firstPush) {
  // Require the base object even on first adoption. A shallow checkout
  // must not be mistaken for a repository with no earlier map.
  const exists = git('ls-tree', '--name-only', base, '--', manifest).trim();
  const previous = exists ? JSON.parse(git('show', base + ':' + manifest)) : {};
  const changed = git('diff', '--no-renames', '--name-only', '-z', base, 'HEAD').split('\0').slice(0, -1);
  // Both directions matter. A removed association must not hide a changed
  // test, and a new association should be reflected in the affected guide.
  if (exists) await checkImpact(root, previous, changed);
  for (const { doc, tests } of pages) {
    const before = previous[doc.path];
    if ((!Array.isArray(before) || tests.some(t => !before.includes(t.path))) && !changed.includes(doc.path)) {
      throw new Error('Document the new test association in ' + doc.path);
    }
  }
  await checkImpact(root, current, changed);
}
console.log('Checked documentation dependencies for', pages.length, 'pages');
