// Give every page its own namespace even if two projects share a filename.
// Consume only the text read by the caller. No path is opened or evaluated.
export function batchSnapshot(pages) {
  if (!Array.isArray(pages) || !pages.length || pages.length > 6) {
    throw new Error('Supply one to six pages');
  }
  const snapshot = [], guides = [], context = [];
  for (const [i, { doc, tests }] of pages.entries()) {
    if (!Array.isArray(tests) || !tests.length) throw new Error('Missing test sources');
    const seen = new Set();
    for (const file of [doc, ...tests]) {
      const { path, contents } = file;
      if (typeof path !== 'string' || !/^[a-zA-Z0-9_./-]+$/.test(path)
          || path.split('/').some(s => !s || s === '.' || s === '..')
          || seen.has(path) || typeof contents !== 'string' || !contents.trim()) {
        throw new Error('Invalid or duplicate review input');
      }
      seen.add(path);
      const name = 'page-' + (i + 1) + '/' + path;
      (file === doc ? guides : context).push(name);
      snapshot.push({ path: name, contents, changed: file === doc });
    }
  }
  if (Buffer.byteLength(JSON.stringify(snapshot)) > 435000) throw new Error('Split the review batch');
  return { snapshot, guides, context };
}

// The page-N/ directory says which page a finding is about. A finding placed on
// a test file is about the page that test is mapped to.
export function pageResults(guides, findings) {
  const byDirectory = new Map(guides.map(file => [file.split('/', 1)[0], { file, items: [], masked: [] }]));
  for (const finding of findings) {
    const group = byDirectory.get(finding.file.split('/', 1)[0]);
    if (!group || !['error', 'warning', 'info'].includes(finding.severity)) {
      throw new Error('Unexpected review finding on ' + finding.file);
    }
    const file = group.file.slice(group.file.indexOf('/') + 1);
    // Smithers masks text shaped like a credential and reports it as an error.
    // It says nothing about whether the page is true.
    const credential = /^Rotate (\S+) privately\.$/.exec(finding.message);
    if (credential) {
      group.masked.push({ ...finding, file, severity: 'warning', message: 'Text shaped like a credential (' + credential[1] + '). Rotate it if it is real.' });
      continue;
    }
    if (finding.file === group.file) group.items.push({ ...finding, file });
    else {
      const { line, ...rest } = finding;
      const test = finding.file.slice(finding.file.indexOf('/') + 1);
      group.items.push({ ...rest, file, message: test + (line ? ':' + line : '') + ': ' + finding.message });
    }
  }
  return [...byDirectory.values()].map(({ file, items, masked }) => {
    // Only the model's own findings count as a review of the page.
    if (!items.length) throw new Error('Missing review for ' + file);
    const findings = [...items, ...masked];
    return { needsUpdate: findings.some(f => f.severity !== 'info'), findings };
  });
}
