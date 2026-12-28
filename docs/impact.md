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
<!-- tests 2097f982951af261397093de2ebf7662d8b24895f339a3bfc0c0350d02724049 -->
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
