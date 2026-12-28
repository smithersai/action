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

export function pageResults(guides, findings) {
  const byFile = new Map(guides.map(file => [file, []]));
  for (const finding of findings) {
    const group = byFile.get(finding.file);
    if (!group || !['error', 'warning', 'info'].includes(finding.severity)) {
      throw new Error('Unexpected review finding');
    }
    group.push({ ...finding, file: finding.file.slice(finding.file.indexOf('/') + 1) });
  }
  return [...byFile.entries()].map(([file, items]) => {
    if (!items.length) throw new Error('Missing review for ' + file);
    return { needsUpdate: items.some(f => f.severity !== 'info'), findings: items };
  });
}
