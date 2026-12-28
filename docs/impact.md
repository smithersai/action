# Check which guides need updates

Use this check after a native test suite passes. It also works for tests
written in Python, Rust and other languages. It reads files as text and
does not run tests or change files.

Use the [page map format](README.md) to list the tests for each page. Keep a
trusted copy from the base revision. A mapping removed in the new revision
would otherwise hide a deleted test. The change check accepts Markdown,
MDX, AsciiDoc, reStructuredText and plain text without generated sections.

<!-- smithers:examples -->
- Editing a shared test requires updating every linked page. [Test](../test/impact.test.js#L26)
- A guide edit selects its current test sources for review. Unrelated edits select no pages. [Test](../test/impact.test.js#L40)
- A missing base commit or removing an association cannot hide a test-only edit. [Test](../test/impact.test.js#L57)
- A workspace review reports unlinked tests and guides, even when other pages are covered. [Test](../test/impact.test.js#L94)
- Replacing a linked test requires editing the guide and reviewing its new assertions. [Test](../test/impact.test.js#L109)
<!-- tests 015d63e8be1a8075a6cee0e906ca701cd97f432ce65146bb1c8222554ad3d18e -->
<!-- /smithers:examples -->

## Run from the project root

Use a checkout containing the base and proposed revisions. Set `BASE` to
the base commit and `ACTION` to a trusted, pinned copy of this action.
The commands below check committed changes against a clean HEAD checkout.

```sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git show "$BASE:.smithers/doc-tests.json" > "$tmp/map.json"
git diff --name-only --no-renames -z "$BASE" HEAD > "$tmp/paths"
node "$ACTION/docs/impact.mjs" "$tmp/map.json" < "$tmp/paths"
```

For a Smithers review, run the last command with `--review` after the map
argument in the [separate trusted review environment](README.md#check-the-prose-with-smithers).
That also checks whether a page edited alongside a test reflects its assertions.
The check uses all tests mapped to each affected page for context.

A change to a linked test requires an edit to every dependent page.
Deleted files fail the check. Review a rename or removal explicitly and
update the trusted mapping for the next run. Newly added pages and tests
need new mappings. A successful run says nothing about unlisted paths.

## Review changes across repositories

Call `planReview` separately for each repository. Supply its old and current
maps, the changed paths and an inventory of guide and test paths from both
revisions. Include deletions and both sides of renames. Use paths relative
to that repository’s root.

```js
import { planReview } from './docs/impact.mjs'
import { pairs } from './docs/check.mjs'
import { reviewPage } from './docs/review.mjs'

const plan = planReview(previous, current, changed, { guides, tests })
if (plan.needsUpdate) {
  console.error(plan)
  process.exitCode = 1
}
if (Object.keys(plan.pages).length) {
  for (const page of pairs(root, plan.pages)) {
    await reviewPage(root, page, process.env.SMITHERS_DOCS_MODEL)
  }
}
```

`stale` identifies unchanged guides for modified tests. `mapEdits` lists
pages whose associations changed without a guide edit. `unlinkedGuides`
and `unlinkedTests` flag changed paths missing from the current map.
Any of those findings sets `needsUpdate`. Use the current tests in `pages`
for the AI review even when a guide needs correction. Run the tests
separately and keep failures from either step visible.

## Add the check to GitHub Actions

On pushes to an existing branch and pull requests, check out the full
history with `fetch-depth: 0`. Run the native test suite before this step.
Pin the Action to a reviewed commit.

```yaml
- uses: smithersai/action/docs/native@main
  with:
    base: ${{ github.event.pull_request.base.sha || github.event.before }}
```

When adding a test association, edit the linked guide in the same change.
The action reads both the original and current maps. On the first push of
a new branch GitHub supplies a zero base. The action then checks only that
the current map and files exist. Keep AI review in a separate trusted job.
