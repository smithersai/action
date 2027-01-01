# Watch documentation across repositories

`watch.mjs` checks many repositories from one trusted machine. When a mapped
test changes, it asks a model whether the page still tells the truth. It then
reports the page and drafts a correction. It reads Git objects only: it makes
no checkout, runs no repository code and pushes nothing.

<!-- smithers:examples -->
- Each page is reviewed once. Later commits review it again only when the page or a mapped test changes. [Test](../test/watch.test.js#L55)
- A changed test marks its page for an update, names the test and saves a proposed patch. [Test](../test/watch.test.js#L68)
- The page limit defers work instead of dropping it, and changed tests go first. [Test](../test/watch.test.js#L87)
- A failed review, a missing test or an unreachable repository is reported and stays due. [Test](../test/watch.test.js#L102)
- One model request never mixes repositories, and a file that matches a known credential format is never sent. [Test](../test/watch.test.js#L114)
- The report says why a contradicted page has no drafted correction. [Test](../test/watch.test.js#L128)
- A map in the config covers a repository that has none. A changed test goes first even if its page was never reviewed. [Test](../test/watch.test.js#L155)
- A failed refresh, changed inputs or a missing file cannot count a prior review or offer its old patch. [Test](../test/watch.test.js#L249)
- A project with no map or a malformed map is reported as unreviewed. [Test](../test/watch.test.js#L276)
- On the first pass, each project gets a turn before another gets a second page. [Test](../test/watch.test.js#L285)
- Turning off batch retries leaves a failed request due without making extra calls. [Test](../test/watch.test.js#L311)
- A suite exclusion removes the test from review. A page with no active tests loses its verdict and patch. [Test](../test/watch.test.js#L321)
- Unlinked guides and possible tests stay on the work list until mapped or removed. Their contents stay out of model requests. [Test](../test/watch.test.js#L377)
<!-- tests 81b1662820acc5dc73a09e6b8de54d35ab74c06d5e4583e6c90d88e7fe7884f5 -->
<!-- /smithers:examples -->

## Run it

Install the review dependencies in a trusted, pinned copy of this action:

```sh
cd docs && bun install --frozen-lockfile --ignore-scripts
```

List the repositories in a config file:

```json
{
  "model": "claude-opus-5-6",
  "executable": "/absolute/path/to/claude-login.sh",
  "limit": 30,
  "parallel": 3,
  "repositories": ["OWNER/REPO"]
}
```

| Field | Meaning | Default |
| --- | --- | --- |
| `repositories` | Repositories to watch. The watcher reads `.smithers/doc-tests.json` on `main`. Git fetches over SSH. | Required |
| `model` | `claude-*` uses Anthropic. `gpt-*` uses OpenAI. | Required |
| `executable` | A model CLI, or a wrapper that selects its login. Without it the review needs `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, and drafting a correction also needs `claude` or `codex` on `PATH`. | None |
| `maps` | Page maps for repositories that have no `.smithers/doc-tests.json`, by repository name. The repository's own file wins. | None |
| `exclusions` | Optional paths to JSON arrays of test files the suite skips, keyed by repository. The watcher reads these lists on `main`. A missing or invalid list blocks review for that repository. |
| `limit` | Most pages one run reviews, at least 1. Changed tests have priority. For new pages, the watcher gives projects without a review a turn first. The rest wait for the next run. A page that failed goes behind them until it changes. | 30 |
| `retryBatch` | Set to `false` to keep failed batches for the next run without sending individual follow-up requests. | `true` |
| `parallel` | Model requests at one time, at least 1. | 3 |

```sh
node docs/watch.mjs config.json /path/to/state
```

The executable starts with an empty home directory and none of your environment
except `PATH` and the provider's credential variables, such as
`ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN`. A wrapper that uses a stored
login must set `HOME`, `USER` and the CLI's config directory itself.

If a test runner skips files listed in `docs/stale-tests.json`, add
`"exclusions": {"OWNER/REPO": "docs/stale-tests.json"}` to the config.
List paths relative to the repository root. Changing the active tests
invalidates the previous review. A page with every test excluded stays
in the failure report until at least one mapped test is active.

## Read the result

| File in the state directory | Contents |
| --- | --- |
| `report.md` | Pages that need an update, with the line and the assertion |
| `patches/OWNER/REPO/` | Drafted corrections for pages a test contradicts. Review each one, then apply it with `git apply`. |
| `unlinked.json` | Paths of unmapped documents and possible tests, grouped by repository at the scanned revision |
| `status.json` | Counts for the last run |
| `repos/` | The last review of each page and the Git blobs it covered |
| `log.jsonl` | Every review |

The status counts configured projects under `repositories`. The `mapped`
count requires a successful fetch and a nonempty map. The
`reviewedRepositories` count requires at least one review matching the
current page and test contents. If a refresh fails, its old reviews stay on
disk for recovery and are excluded from that run’s totals.

Use `unlinked.json` to find gaps in the page maps. The first scan lists
unlinked files. Later scans mark new or edited files and files that lose
their links under `changed` until someone maps or removes them. The list
uses documentation extensions and common test names and skips dependency
and build directories. Inspect the files before linking them. These hints
do not trigger model requests or change the exit status.

An `error` means a test contradicts the page. A `warning` means no mapped test
checks the claim. Exit status 2 means some page was not reviewed, and
`report.md` says why. To stop scheduled runs, create a file named `pause` in
the state directory.

Each proposed correction must quote a passage that occurs exactly once on
the original page. If a quote is missing or ambiguous, or two edits overlap,
the watcher skips the entire patch and explains why in `report.md`. The
review findings remain available.

The model reads page and test text, including text from private repositories.
List only repositories you may send to that provider. A file that matches a
known credential format is not sent, and other text shaped like a credential is
masked. The watcher drafts no correction for a page with such text, because a
draft must quote the page exactly.
