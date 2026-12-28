import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { run } from 'node:test';
import { pathToFileURL } from 'node:url';

const begin = '<!-- smithers:examples -->';
const end = '<!-- /smithers:examples -->';
const prefix = 'Docs: ';

// Treat the checkout as data in the model job. Never import its code there.
export function pairs(root, suppliedMap) {
  const base = realpathSync(root);
  const read = (path, pattern) => {
    if (typeof path !== 'string' || !pattern.test(path) ||
        path.split('/').some(s => !s || s === '.' || s === '..')) {
      throw new Error('Invalid documentation or test path');
    }
    const absolute = resolve(base, path);
    if (absolute !== realpathSync(absolute) || !statSync(absolute).isFile()) {
      throw new Error('Documentation and tests must be regular files inside the checkout');
    }
    return { path, contents: readFileSync(absolute, 'utf8') };
  };
  const map = suppliedMap === undefined
    ? JSON.parse(read('.smithers/doc-tests.json', /^\.smithers\/doc-tests\.json$/).contents)
    : suppliedMap;
  if (!map || Array.isArray(map) || typeof map !== 'object' || !Object.keys(map).length) {
    throw new Error('Expected a nonempty documentation map');
  }
  const { $repository: repository, ...pages } = map;
  if (repository !== undefined &&
      (typeof repository !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(repository))) {
    throw new Error('Expected a GitHub repository in OWNER/REPO form');
  }
  if (!Object.keys(pages).length) throw new Error('Expected at least one documentation page');
  return Object.entries(pages).map(([page, paths]) => {
    const doc = read(page, /^[a-zA-Z0-9_./-]+\.(?:mdx?|mdoc|markdown|rst|adoc|txt)$/i);
    if (!Array.isArray(paths) || !paths.length || new Set(paths).size !== paths.length) {
      throw new Error(page + ' needs distinct test paths');
    }
    const tests = paths.map(path => read(path, /^[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+$/));
    if (tests.some(t => t.path === page || !t.contents.trim() || !/(?:^|[./_-])(?:tests?|specs?|e2e|checks?)(?:[./_-]|$)/i.test(t.path))) throw new Error('Missing test content');
    return { doc, tests, repository };
  });
}

export function render({ doc, tests, repository }, passes) {
  const [before, rest, extra] = doc.contents.split(begin);
  const parts = rest?.split(end);
  if (extra !== undefined || before.includes(end) || parts?.length !== 2) {
    throw new Error(doc.path + ' needs exactly one Smithers example block');
  }
  const digest = createHash('sha256');
  const lines = [];
  for (const file of tests) {
    const cases = passes.get(file.path);
    if (!cases?.length) throw new Error('No passing Docs: tests in ' + file.path);
    digest.update(JSON.stringify([file.path, file.contents]));
    const link = repository
      ? 'https://github.com/' + repository + '/blob/main/' + file.path
      : relative(resolve(doc.path, '..'), resolve(file.path)).split(sep).join('/');
    for (const { name, line } of cases) {
      const title = name.slice(prefix.length).trim();
      if (!title || /[\r\n<>]/.test(title)) throw new Error('Invalid example title in ' + file.path);
      lines.push('- ' + title + ' [Test](' + link + '#L' + line + ')');
    }
  }
  return [before + begin, ...lines, '<!-- tests ' + digest.digest('hex') + ' -->', end + parts[1]].join('\n');
}

export async function check(root, write = false) {
  const base = realpathSync(root);
  const pages = pairs(base);
  const files = [...new Set(pages.flatMap(p => p.tests.map(t => t.path)))];
  if (files.some(f => !/\.test\.[cm]?js$/.test(f))) throw new Error('Expected Node .test.js, .test.cjs or .test.mjs files');
  const passes = new Map();
  const errors = [];
  for await (const { type, data } of run({ cwd: base, files: files.map(f => resolve(base, f)) })) {
    if (type === 'test:fail') errors.push(data.name + ': ' + data.details.error.message);
    if (type !== 'test:pass' || !data.name.startsWith(prefix)) continue;
    const file = relative(base, data.file).split(sep).join('/');
    if (data.skip || data.todo || data.details.type !== 'test' || !data.line) {
      errors.push('Incomplete example in ' + file);
      continue;
    }
    if (!passes.has(file)) passes.set(file, []);
    passes.get(file).push(data);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  const changed = pages.map(page => [page.doc, render(page, passes)])
    .filter(([doc, next]) => doc.contents !== next);
  if (!write && changed.length) {
    throw new Error('Review the changed assertions and update ' + changed.map(([d]) => d.path).join(', ') +
      ' with node docs/check.mjs --write');
  }
  for (const [doc, next] of changed) writeFileSync(resolve(base, doc.path), next);
  return { pages: pages.length, files: files.length, updated: changed.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await check(process.cwd(), process.argv[2] === '--write'));
}
