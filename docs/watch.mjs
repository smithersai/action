// Watch many repositories from one trusted machine. Reads Git objects only: no
// checkout is made and no repository code runs.
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { impact } from './impact.mjs';
import { isMain } from './main.mjs';

const exec = promisify(execFile);
const manifest = '.smithers/doc-tests.json';
const safePath = path => /^[a-zA-Z0-9_./-]+$/.test(path) && !path.split('/').some(s => !s || s === '.' || s === '..');
const secret = /BEGIN (?:[A-Z]+ )?PRIVATE KEY|gh[pousr]_[a-zA-Z0-9]{28}|github_pat_[a-zA-Z0-9_]{22}|sk-[a-zA-Z0-9_-]{32}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[abeprs]-[a-zA-Z0-9-]{20}/;

// Compare a page's Git blobs with its last review. A page is due when its own
// text or a mapped test changed. The same bytes are never reviewed twice, so a
// new commit that touches neither costs nothing.
// `seen` holds the blobs of pages still waiting for their first review.
export function due(map, blobs, reviewed = {}, seen = {}) {
  const jobs = [];
  for (const [page, tests] of Object.entries(map)) {
    if (page === '$repository') continue;
    const paths = [page, ...tests];
    const missing = paths.filter(path => !blobs[path]);
    if (missing.length) {
      jobs.push({ page, tests, reason: 'missing', missing });
      continue;
    }
    const now = Object.fromEntries(paths.map(path => [path, blobs[path]]));
    const done = reviewed[page]?.blobs;
    const before = done ?? seen[page];
    const changed = before ? paths.filter(path => before[path] !== now[path]) : [];
    const removed = before ? Object.keys(before).filter(path => !(path in now)) : [];
    if (done && !changed.length && !removed.length) continue;
    const testChanges = [...changed.filter(path => path !== page), ...removed];
    jobs.push({
      page, tests, blobs: now,
      reason: testChanges.length ? 'tests changed' : done || changed.includes(page) ? 'page changed' : 'new',
      ...(testChanges.length ? { testChanges, stale: !changed.includes(page) } : {})
    });
  }
  const order = ['missing', 'tests changed', 'page changed', 'new'];
  return jobs.sort((a, b) => order.indexOf(a.reason) - order.indexOf(b.reason));
}

// Text from two repositories never shares one model request.
export function batches(items, pages = 3, bytes = 80000) {
  const groups = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last && last.length < pages && last[0].repository === item.repository &&
        last.reduce((sum, i) => sum + i.bytes, item.bytes) <= bytes) last.push(item);
    else groups.push([item]);
  }
  return groups;
}

const git = async (dir, ...args) => (await exec('git', ['-C', dir, ...args], {
  maxBuffer: 256 * 1024 * 1024, timeout: 300000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
})).stdout;

// One bare repository per project, trees only. Blobs arrive when they are read.
async function refresh(state, repository, remote) {
  const dir = join(state, 'git', repository + '.git');
  // The partial clone filter is written last, so a run stopped during setup
  // leaves a repository the next run finishes instead of one that never fetches.
  const ready = existsSync(join(dir, 'config')) &&
    await git(dir, 'config', '--file', join(dir, 'config'), '--get', 'remote.origin.partialclonefilter').then(Boolean, () => false);
  if (!ready) {
    mkdirSync(dir, { recursive: true });
    await git(dir, 'init', '-q', '--bare');
    await git(dir, 'config', 'remote.origin.url', remote(repository));
    await git(dir, 'config', 'remote.origin.promisor', 'true');
    await git(dir, 'config', 'remote.origin.partialclonefilter', 'blob:none');
  }
  await git(dir, 'fetch', '-q', '--depth', '1', '--no-tags', '--filter=blob:none', 'origin', '+main:refs/heads/main');
  const head = (await git(dir, 'rev-parse', 'refs/heads/main')).trim();
  const blobs = Object.create(null);
  for (const row of (await git(dir, 'ls-tree', '-r', '-z', head)).split('\0')) {
    const match = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/s.exec(row);
    if (match) blobs[match[2]] = match[1];
  }
  const show = async path => {
    if (!safePath(path)) throw new Error('Invalid input path');
    const text = await git(dir, 'cat-file', 'blob', blobs[path]);
    if (!text.trim() || secret.test(text)) throw new Error('Check ' + path + ' before review');
    return { path, contents: text };
  };
  return { head, blobs, show };
}

const readJson = (path, fallback) => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
const save = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path + '.tmp', text, { mode: 0o600 }); renameSync(path + '.tmp', path); };
const saveJson = (path, value) => save(path, JSON.stringify(value, null, 2) + '\n');

async function pool(items, size, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}

// Filename hints identify work to investigate, never evidence. Only paths and
// object IDs are needed. A new gap stays visible even on later, quiet runs.
function gaps(state, repository, { blobs, head }, map) {
  const file = join(state, 'inventory', repository + '.json');
  const before = readJson(file, null);
  const pending = new Set(before?.changed);
  const linked = new Set(Object.values(map).flat());
  const guides = [], tests = [], changed = [], ids = Object.create(null);
  for (const [path, id] of Object.entries(blobs)) {
    if (Object.hasOwn(map, path) || linked.has(path) ||
        /(^|\/)(node_modules|vendor|third[_-]party|\.git|\.jj|\.yarn|\.pnpm|dist|coverage|target)\//i.test(path)) continue;
    if (/\.(mdx?|markdown|mdoc|rst|adoc|mdown|txt)$/i.test(path)) guides.push(path);
    else if (/\.(?:[cm]?[jt]sx?|py|rb|sh|bash|zig|rs|go|vibe|cpp|c|cc|cs|java|kt|swift|lua|lean|exs?|sol|scala|php|dart|jl|hs|bats)$/i.test(path) &&
        /(^|\/)(__tests__|tests?|specs?|e2e|integration-tests|unit-tests|smoke|conformance)\/|(^|[\/._-])(tests?|specs?|e2e|doctest|smoke)[._-]|Tests?\.(java|kt|swift|scala|cs)$/i.test(path)) tests.push(path);
    else continue;
    ids[path] = id;
    if (before && (pending.has(path) || before.ids[path] !== id)) changed.push(path);
  }
  saveJson(file, { ids, changed });
  return { head, guides, tests, changed };
}

export function report({ repositories, deferred, failures, inventory }) {
  const lines = ['# Documentation review', ''];
  const pages = repositories.flatMap(r => Object.entries(r.pages ?? {}).map(([page, v]) => ({ repository: r.repository, head: r.head, page, ...v })));
  const open = pages.filter(p => p.needsUpdate);
  const wrong = open.filter(p => p.findings.some(f => f.severity === 'error'));
  const covered = repositories.filter(r => Object.keys(r.pages ?? {}).length).length;
  lines.push(`${pages.length} pages reviewed in ${covered} of ${repositories.length} repositories. ${wrong.length} contradict a test, ` +
    `${open.length - wrong.length} make a promise no mapped test checks, ${deferred} wait for the next run.`, '');
  if (inventory) lines.push(`See unlinked.json for ${inventory.unlinkedGuides} unmapped documents and ${inventory.unlinkedTests} possible tests. ${inventory.changedUnlinked} are new, edited or no longer linked since monitoring began.`, '');
  for (const [title, group] of [['Pages a test contradicts', wrong], ['Pages with an unchecked promise', open.filter(p => !wrong.includes(p))]]) {
    if (!group.length) continue;
    lines.push('## ' + title, '');
    for (const p of group) {
      lines.push(`### ${p.repository} ${p.page}`, '', `Revision ${p.head.slice(0, 12)}` +
        (p.testChanges ? `. Changed tests: ${p.testChanges.join(', ')}` : '') + (p.patch ? `. Proposed correction: ${p.patch}` : p.proposal ? `. No correction drafted: ${p.proposal}` : ''), '');
      for (const f of p.findings) if (f.severity !== 'info') lines.push(`- ${f.severity}, line ${f.line ?? '?'}: ${f.message.replace(/\s+/g, ' ')}`);
      lines.push('');
    }
  }
  if (failures.length) lines.push('## Not reviewed', '', ...failures.map(f => `- ${f.repository} ${f.page ?? ''}: ${f.message}`), '');
  return lines.join('\n');
}

// Take the lock, or return false when a run that is still alive holds it. The
// lock appears with its process ID already inside, so one without a live ID was
// left behind: by a killed run, or by a write that failed on a full disk.
export function acquire(lock) {
  const running = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
  const holder = existsSync(lock) ? readFileSync(lock, 'utf8') : undefined;
  if (holder !== undefined && !(/^[1-9]\d*$/.test(holder) && running(Number(holder)))) rmSync(lock);
  const claim = `${lock}.${process.pid}`;
  try {
    writeFileSync(claim, String(process.pid));
    linkSync(claim, lock);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally { rmSync(claim, { force: true }); }
}

// `review` and `propose` are injected so the scan can be tested without a model.
export async function watch(config, state, { review, propose, remote = r => `git@github.com:${r}.git`, log = console.log }) {
  const { repositories, maps = {}, exclusions = {}, limit = 30, parallel = 3 } = config;
  if (!Array.isArray(repositories) || !repositories.length || new Set(repositories).size !== repositories.length ||
      repositories.some(r => !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(r))) {
    throw new Error('Expected distinct repositories in OWNER/REPO form');
  }
  for (const [name, value] of Object.entries({ limit, parallel })) {
    // Zero workers would review nothing and still report success.
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(name + ' must be a positive integer');
  }
  if (config.retryBatch !== undefined && typeof config.retryBatch !== 'boolean') throw new Error('retryBatch must be a boolean');
  for (const name of Object.keys(maps)) if (!repositories.includes(name)) throw new Error('The map for ' + name + ' is not in repositories');
  if (!exclusions || typeof exclusions !== 'object' || Array.isArray(exclusions) ||
      Object.entries(exclusions).some(([name, file]) => !repositories.includes(name) || typeof file !== 'string' || !safePath(file))) {
    throw new Error('Expected exclusion lists by repository and path');
  }
  const failures = [], scanned = new Map(), queue = [];
  const unlinked = {};
  let mapped = 0;
  const recordPath = r => join(state, 'repos', r + '.json');
  const patchPath = (r, page) => join('patches', r, page + '.patch');
  let reviewed = 0;
  await pool(repositories, 6, async repository => {
    const record = readJson(recordPath(repository), { repository, pages: {} });
    let available = false;
    try {
      const source = await refresh(state, repository, remote);
      const map = source.blobs[manifest] ? JSON.parse((await source.show(manifest)).contents) : maps[repository] ?? {};
      impact(map, []); // Reject malformed dependencies before altering any receipts.
      const names = Object.keys(map).filter(key => key !== '$repository');
      if (names.some(page => !safePath(page) || map[page].some(test => !safePath(test)) ||
          new Set(map[page]).size !== map[page].length)) throw new Error('Invalid page or test paths');
      // Filter before comparing blobs so disabling a test invalidates its
      // verdict and re-enabling the same bytes schedules a fresh review.
      const active = { ...map };
      const file = exclusions[repository];
      if (file) {
        if (!source.blobs[file]) throw new Error('Missing exclusion list: ' + file);
        const list = JSON.parse((await source.show(file)).contents);
        if (!Array.isArray(list) || list.some(path => typeof path !== 'string' || !safePath(path))) {
          throw new Error('Invalid exclusion list: ' + file);
        }
        const skipped = new Set(list);
        for (const page of names) active[page] = map[page].filter(path => !skipped.has(path));
      }
      unlinked[repository] = gaps(state, repository, source, map);
      record.head = source.head;
      for (const page of Object.keys(record.pages)) {
        if (Object.hasOwn(map, page)) continue;
        delete record.pages[page];
        rmSync(join(state, patchPath(repository, page)), { force: true });
      }
      for (const pages of [record.seen ?? {}, record.failed ?? {}]) for (const page of Object.keys(pages)) if (!Object.hasOwn(map, page)) delete pages[page];
      if (!names.length) throw new Error('No documentation map or mapped pages');
      const pending = due(active, source.blobs, record.pages, record.seen);
      // Preserve the old blobs for priority and change detection, never the
      // finding or patch. The old verdict is only valid for those input bytes.
      for (const { page } of pending) {
        if (!record.pages[page]) continue;
        record.seen ??= {};
        record.seen[page] = record.pages[page].blobs;
        delete record.pages[page];
        rmSync(join(state, patchPath(repository, page)), { force: true });
      }
      available = true;
      mapped++;
      const first = Object.keys(record.pages).length === 0;
      let priority = first;
      for (const job of pending) {
        if (!job.tests.length) failures.push({ repository, page: job.page, message: 'No active mapped test after exclusions in ' + file });
        else if (job.reason === 'missing') failures.push({ repository, page: job.page, message: 'missing or unsupported path: ' + job.missing.join(', ') });
        else {
          record.seen ??= {};
          record.seen[job.page] ??= job.blobs;
          const retry = record.failed?.[job.page] === JSON.stringify(job.blobs);
          queue.push({ repository, source, ...job, priority: priority && !retry, retry });
          if (!retry) priority = false;
        }
      }
    } catch (error) {
      // A patch is only useful against known current inputs. If an old
      // patch is dropped, re-review that page once the source is reachable.
      for (const [page, value] of Object.entries(record.pages)) {
        if (!value.patch) continue;
        rmSync(join(state, patchPath(repository, page)), { force: true });
        record.seen ??= {};
        record.seen[page] = value.blobs;
        delete record.pages[page];
      }
      failures.push({ repository, message: String(error.stderr || error.message).trim().split('\n').at(-1) });
    }
    // Keep a failed fetch recoverable on disk. Exclude it from this report.
    scanned.set(repository, available ? record : { repository, pages: {} });
    saveJson(recordPath(repository), record);
  });
  // Changed tests anywhere come before the first review of an unchanged page. A
  // page that failed with these same bytes goes last, so it cannot hold up others.
  const order = ['tests changed', 'page changed', 'new'];
  queue.sort((a, b) => a.retry - b.retry || order.indexOf(a.reason) - order.indexOf(b.reason) || b.priority - a.priority || a.repository.localeCompare(b.repository));
  const taken = queue.slice(0, limit), ready = [];
  const fail = (job, message) => {
    failures.push({ repository: job.repository, page: job.page, message });
    const record = scanned.get(job.repository);
    record.failed = { ...record.failed, [job.page]: JSON.stringify(job.blobs) };
    saveJson(recordPath(job.repository), record);
  };
  await pool(taken, 6, async job => {
    try {
      job.pair = { doc: await job.source.show(job.page), tests: await Promise.all(job.tests.map(job.source.show)) };
      job.bytes = Buffer.byteLength(JSON.stringify(job.pair));
      ready.push(job);
    } catch (error) {
      fail(job, error.message);
    }
  });
  ready.sort((a, b) => taken.indexOf(a) - taken.indexOf(b));
  await pool(batches(ready), parallel, async group => {
    let results;
    try { results = await review(group.map(job => job.pair)); }
    catch (error) {
      // Isolate a rejected batch without retrying single requests. Respect
      // the configured worker limit even when an entire batch fails.
      results = [];
      for (const job of group) {
        if (group.length === 1 || config.retryBatch === false) results.push({ error });
        else {
          try { results.push((await review([job.pair]))[0]); }
          catch (cause) { results.push({ error: cause }); }
        }
      }
    }
    if (!Array.isArray(results) || results.length !== group.length) {
      for (const job of group) fail(job, 'Incomplete review batch');
      return;
    }
    results = results.map(value => value?.error || (typeof value?.needsUpdate === 'boolean' &&
      Array.isArray(value.findings) && value.findings.length &&
      value.findings.every(f => f && ['error', 'warning', 'info'].includes(f.severity) && typeof f.message === 'string'))
      ? value : { error: new Error('Invalid review result') });
    for (const [i, { error, needsUpdate, findings }] of results.entries()) {
      const job = group[i];
      if (error) {
        // A failed request certifies nothing. The page stays due.
        fail(job, 'review stopped: ' + String(error.message).slice(0, 200));
        continue;
      }
      const { repository, page, blobs, testChanges, stale, reason } = job, head = job.source.head;
      const entry = { blobs, reason, needsUpdate, findings, observed: new Date().toISOString(), ...(testChanges ? { testChanges, stale } : {}) };
      const patchFile = patchPath(repository, page);
      rmSync(join(state, patchFile), { force: true });
      if (propose && findings.some(f => f.severity === 'error')) {
        try {
          const patch = await propose(job.pair, findings);
          if (patch) save(join(state, entry.patch = patchFile), patch);
        } catch (error) { entry.proposal = String(error.message).slice(0, 200); }
      }
      reviewed++;
      const record = scanned.get(repository);
      record.pages[page] = entry;
      if (record.failed) delete record.failed[page];
      if (record.seen) delete record.seen[page];
      saveJson(recordPath(repository), record);
      appendFileSync(join(state, 'log.jsonl'), JSON.stringify({ repository, head, page, ...entry }) + '\n', { mode: 0o600 });
      log(findings.some(f => f.severity === 'error') ? 'contradicted' : needsUpdate ? 'unchecked' : 'ok', repository, page, reason);
    }
  });
  saveJson(join(state, 'unlinked.json'), unlinked);
  const count = key => Object.values(unlinked).reduce((n, row) => n + row[key].length, 0);
  const inventory = { unlinkedGuides: count('guides'), unlinkedTests: count('tests'), changedUnlinked: count('changed') };
  const summary = { repositories: [...scanned.values()], deferred: queue.length - taken.length, failures, inventory };
  save(join(state, 'report.md'), report(summary));
  const pages = summary.repositories.flatMap(r => Object.values(r.pages));
  const contradicted = pages.filter(p => p.findings.some(f => f.severity === 'error')).length;
  const status = {
    finished: new Date().toISOString(), repositories: repositories.length,
    mapped, ...inventory, reviewedRepositories: summary.repositories.filter(r => Object.keys(r.pages).length).length,
    pages: pages.length, contradicted, unchecked: pages.filter(p => p.needsUpdate).length - contradicted,
    reviewed, deferred: summary.deferred, failures: failures.length
  };
  saveJson(join(state, 'status.json'), status);
  return { ...status, details: failures };
}

if (isMain(import.meta.url)) {
  const [configPath, statePath, ...extra] = process.argv.slice(2);
  if (!configPath || !statePath || extra.length) throw new Error('Usage: node watch.mjs CONFIG.json STATE_DIRECTORY');
  const config = readJson(configPath), state = resolve(statePath);
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const pause = join(state, 'pause'), lock = join(state, 'lock');
  if (existsSync(pause)) { console.log('Paused by', pause); process.exit(0); }
  if (!acquire(lock)) { console.error('Another run holds', lock); process.exit(75); }
  try {
    const { proposeEdit, reviewBatch } = await import('./review.mjs');
    const runtime = { timeoutMs: 600000, ...(config.executable ? { executable: config.executable } : {}) };
    const result = await watch(config, state, {
      review: pages => reviewBatch(state, pages, config.model, runtime),
      propose: (page, findings) => proposeEdit(state, page, findings, config.model, runtime)
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.failures) process.exitCode = 2;
  } finally { rmSync(lock, { force: true }); }
}
