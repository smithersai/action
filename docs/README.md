# Check documented behavior

Keep maintained examples in active Node tests. Put a sentence beginning with
`Docs: ` in the name of each example. Assert the result using the product code.
Use Node 24 or later. [The Action tests](../test/config.test.js) show a real
default-value check.

List the affected pages and test files in
[.smithers/doc-tests.json](../.smithers/doc-tests.json). Add a pair of HTML comments to each Markdown page. Use `smithers:examples` and `/smithers:examples` inside the comments, with one space on each side.

<!-- smithers:examples -->
- An assertion change makes the page stale. Refresh preserves surrounding prose. [Test](../test/docs.test.js#L26)
- Missing, failing, skipped and empty examples prevent a refresh. [Test](../test/docs.test.js#L44)
- Published guides can link to tests on GitHub without shipping test files. [Test](../test/docs.test.js#L71)
<!-- tests d4684c89ab4c650048812bbd4126563af9af1886c131f392fb599313d99a22e8 -->
<!-- /smithers:examples -->

From the project root, run `node docs/check.mjs --write` in this repository, or
use the absolute path to that file in a pinned Action checkout. Review the
surrounding prose against the changed assertions and commit the refreshed
page with the tests. Run the same command without `--write` to check the result.
A file change invalidates every page that lists it, including edits outside the
named cases. Refresh runs the real suite and writes titles, line links and a
digest into the marked section. Keep other prose outside those markers.
By default links are relative to the page. If your package omits the tests,
add `"$repository": "OWNER/REPO"` alongside the page entries in the map.
Generated links then point to the test source on the GitHub repository's
`main` branch. The checker still executes the local tests.

Only map trusted test code locally. In CI run this step on a runner without
secrets, after the project's test prerequisites.

```yaml
- uses: smithersai/action/docs@main # Replace main with a reviewed commit.
```

For native test suites, [check which guides need updates](impact.md) using the changed paths and a trusted page map.

## Check the prose with Smithers

The separate AI check reads each entire page with its mapped tests using
Smithers LlmLint. It reports unsupported promises and contradictions. It
accepts source files from other languages too. Run their native tests first.
Neither a digest nor an AI finding proves a test passed.

Use a trusted checkout of this action, install its review dependencies with
`cd docs && bun install --frozen-lockfile --ignore-scripts`, then return to the
project being reviewed. Set `SMITHERS_DOCS_MODEL` to the approved model ID. A
`claude-*` model needs `ANTHROPIC_API_KEY` and a `gpt-*` model needs
`OPENAI_API_KEY`, from the review runner's secret store. To use a CLI login
instead of a key, set `SMITHERS_DOCS_EXECUTABLE` to the absolute path of a
wrapper that selects it. Run
`node /path/to/action/docs/review.mjs`. The review sends mapped text to the
provider. Only enable it for material approved for that provider. Keep the
model credential out of the job that executes tests. Missing configuration,
empty evidence, oversized requests and review errors fail this command.
Split large pages and their test sets before retrying.

To check many repositories from one machine, [watch them](watch.md).

In this repository the CI review runs on main pushes once the repository
variable `SMITHERS_DOCS_MODEL` and secret `OPENAI_API_KEY` are configured.
Without the variable the AI job stays skipped. The example check still runs
on every push and pull request. Run `node --test docs/review.spec.mjs` after
installing the review dependencies to exercise the prompt and failure paths
with an offline fixture.
