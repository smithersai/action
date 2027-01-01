# Smithers Cloud GitHub Action

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Run builds on Smithers Cloud and report the result to GitHub.</strong></p>

<p align="center">
  <a href="#usage">Usage</a> ·
  <a href="#inputs">Inputs</a> ·
  <a href="#outputs">Outputs</a> ·
  <a href="#failure-and-cancellation-behavior">Failure and cancellation behavior</a>
</p>

## Overview

`smithersai/action` dispatches a repository workflow on Smithers Cloud (the Plue service at `api.jjhub.tech`), follows its durable run, and fails the GitHub job if Cloud CI fails. Build and test commands execute on Cloud runners. GitHub must still be able to start the Actions job. Its runner only dispatches the workflow and monitors the result.

## How `smithersai/action` fits in the Smithers ecosystem

`smithersai/action` is the GitHub Actions bridge into the [Smithers ecosystem](https://smithers.sh):

- **Smithers ([smithers.sh](https://smithers.sh), `smithersai/smithers`):** Runs durable TypeScript and VibeLang workflows, build-system caching (`smthrs`), approvals, and Cloud MCP on Smithers Cloud. `smithersai/action` triggers those Cloud workflows from GitHub events and mirrors their terminal verdict back into GitHub status checks.
- **Smithers CI ([ci.smithers.sh](https://ci.smithers.sh), `smithersai/smithers-ci`):** Provides kernel-recorded incremental CI, replay parity, generated cached workflows, and Lighthouse backpressure audits that can execute inside those Cloud runs.
- **VibeLang ([vibelang.sh](https://vibelang.sh), `smithersai/vibelang`) & Hub (`smithersai/hub`):** Power the language layer for `.vibe` workflows and the Layer 1 content-addressed VCS/sandbox substrate underneath Smithers Cloud.

## Usage

Connect and synchronize your source repository in Smithers Cloud first. The Cloud repository slug may differ from its GitHub slug. Give a dedicated automation token workflow write access and save it as the GitHub repository secret `SMITHERS_CI_TOKEN`.

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  ci:
    runs-on: ubuntu-24.04
    timeout-minutes: 65
    steps:
      - uses: smithersai/action@main # Pin a published tag or commit SHA for reproducible CI.
        with:
          token: ${{ secrets.SMITHERS_CI_TOKEN }}
          repository: ${{ vars.SMITHERS_CI_REPOSITORY }}
          workflow: CI
```

Declare `on.manualDispatch()` on the Cloud workflow. The action calls `POST /api/repos/{owner}/{repo}/workflows/{name}/dispatch` with `{ref, inputs}`, then polls `GET /api/repos/{owner}/{repo}/runs/{id}`. It does not upload code, configure mirrors, create repositories, or deploy your service.

The action verifies `trigger_commit_sha` against the GitHub event commit. For `pull_request`, it expects `pull_request.head.sha` from the event file. Unless you set `ref`, the action uses `GITHUB_HEAD_REF` or, if that is empty, `pull_request.head.ref` from the same event. Synchronize that branch to Cloud before dispatch. The action rejects fork PRs and `pull_request_target` events, even with an explicit SHA. Keep credentials out of untrusted jobs.

## Inputs

| Input | Default | Purpose |
| --- | --- | --- |
| `token` | required | Cloud API automation token with workflow write access |
| `api-url` | `https://api.jjhub.tech` | HTTPS API origin (`/api` or `/api/` suffix accepted; no credentials, query, or hash) |
| `repository` | `GITHUB_REPOSITORY` | Connected Cloud `owner/name` |
| `workflow` | `CI` | Workflow name to dispatch |
| `ref` | PR head branch, `GITHUB_REF_NAME`, or `main` | Cloud bookmark or branch to execute |
| `sha` | GitHub event commit (PR head SHA for `pull_request`) | Expected immutable commit ID (40-char SHA-1 or 64-char SHA-256) |
| `inputs-json` | `{}` | JSON object of `workflow_dispatch` inputs |
| `wait` | `true` | Wait for completion and fail the job unless status is `success` (`true` or `false`) |
| `timeout-minutes` | `60` | Overall dispatch and monitoring deadline (`> 0` and `<= 350`) |
| `poll-seconds` | `15` | Poll interval while waiting (`> 0` and `<= 300`) |

## Outputs

| Output | Value |
| --- | --- |
| `run-id` | Smithers Cloud workflow run ID |
| `run-url` | Authenticated Cloud run API URL (`<api-url>/api/repos/<repository>/runs/<run-id>`) |
| `status` | Run status (`queued`, `pending`, `running`, `waiting`, `blocked`, `success`, `failure`, `cancelled`, or `error`) |

The action also appends the run link and status to `GITHUB_STEP_SUMMARY`. `wait: false` verifies `trigger_commit_sha` and returns the current status; a queued run is **not** proof that CI passed. Use the default `wait: true` mode for required checks.

## Failure and cancellation behavior

The deadline includes dispatch and the first status check, even with `wait: false`. A response received at or after the deadline fails the action. If Cloud reports a finished run in that response, the action leaves it alone. Otherwise it attempts to cancel the active run.

If a run fails, the action preserves the original error even when writing the job summary or logging a cancellation warning also fails. A summary write failure on an otherwise successful run still fails the action.

Set the GitHub job `timeout-minutes` a few minutes above the action's `timeout-minutes` so cancellation cleanup can complete:

- **Automatic cancellation:** On timeout, `SIGINT`/`SIGTERM`, commit SHA mismatch, API errors, or unrecognized run statuses while a run is still non-terminal, the action posts `POST /api/repos/{owner}/{repo}/runs/{id}/cancel` with an independent 10-second cleanup timeout before failing the job.
- **No blind dispatch retries:** `POST .../dispatch` is never retried automatically because the API does not expose an idempotency key.
- **Actionable diagnostics without secret leaks:** The token is masked via `::add-mask::` and redacted from error messages, HTTP redirects are rejected (`redirect: "error"`), and HTTP error response bodies are never printed. HTTP `401`/`403` points to token/permission checks, HTTP `404` points to repository/workflow name checks, and a dispatch returning zero or multiple runs fails immediately with a reminder to declare `on.manualDispatch()`.

## Tested examples

<!-- smithers:examples -->
- Without a branch or an explicit ref, the action dispatches on `main`. [Test](test/config.test.js#L175)
- With `wait: false`, the first status check still verifies the revision. [Test](test/action.test.js#L59)
- A dispatch that returns multiple runs fails before polling. [Test](test/polling.test.js#L106)
- Pull requests use the head revision and preserve typed workflow inputs. [Test](test/entrypoint.test.js#L64)
- Without `GITHUB_HEAD_REF`, a pull request uses its event branch instead of the merge ref. [Test](test/entrypoint.test.js#L75)
<!-- tests 74b6ab9ba1dfd657eee961fa24cc9b1f17d0747e72b871ea0674c7c7c23a0a1b -->
<!-- /smithers:examples -->

See [how to refresh these examples and check the prose with Smithers](docs/README.md).

## Development

Requires Node.js `>=24` (`runs.using: node24`). No dependency install or bundling step is needed: [`dist/index.js`](dist/index.js) is the reviewed source and runtime artifact.

```sh
npm test
npm run check
```

## Verification, testing, safety audit and benchmarks

Run `python3 scripts/check-safety-audit.py` before the full suite. It reports eight entries and zero drift on the reviewed revision. If it lists changed files, review those differences against [SAFETY.md](SAFETY.md) before updating any pins.

Run `bash scripts/all.sh` with Node 24, Python 3, Z3 and elan.
Benchmark timings below are from a single Node 24.22.2 run on Cloudflare.
Timing varies by host. Any result mismatch fails the benchmark.

| Gate | Observed |
| --- | --- |
| Lean 4.35.0 | 2 modules, 10 theorems on acceptance and cancellation |
| Z3 | 3 satisfiable models with unsatisfiable counterexamples, 2 production files pinned |
| [Safety audit](SAFETY.md) | 8 entries, zero drift |
| Differential fuzz | 20,000 Lean verdict, polling and cancellation comparisons, 20,000 malformed SHA checks |
| Configuration, ns (median / p95 / p99 / IQR) | 2824 / 6740 / 20170 / 1312 |
| Command escaping, ns (median / p95 / p99 / IQR) | 4897 / 10556 / 109273 / 2393 |

The benchmark isolates first calls and alternates the warm sample order.
The proofs model policy decisions. Review the JavaScript correspondence
when updating pins. The fuzzer interrupts the first requested sleep and checks the
requested delay and exact cancellation route. It covers responses decoded before, at and after the
deadline. Run `node scripts/fuzz-controls.js` after the fuzzer to check that it
detects six deliberate mistakes in temporary copies of the action.

On Linux and macOS, the runner tests also interrupt real connections with
`SIGINT` and `SIGTERM`. A loopback socket holds the dispatch open until the
test delivers the signal. No Cloud credentials are needed.
