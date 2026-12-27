# Action trust boundaries

Review each changed boundary before replacing its digest. [FV] covers abstract
models only. [FUZZ] checks executable behavior, [TEST] checks regressions,
and [ARG] records assumptions. Whole-file pins cover intervening code too.

- [TEST] configuration reads runner inputs and event JSON. Require an explicit token, ignore ambient OIDC variables, reject privileged PR targets and missing or foreign head repositories even with a SHA override.
- [ARG] Callers control API origin, repository, workflow and input JSON. Only trusted maintainers may set these. HTTPS and redirect refusal cannot protect a token sent to an attacker-selected origin. Keep fork jobs secret-free.
- [FV] escapeCommand maps each UTF-16 unit to a line-safe fragment (output.smt2). Only percent and line breaks expand.
- [TEST] request sends bearer authorization to the configured base. Redirects fail, HTTP bodies and JSON parser excerpts stay out of diagnostics. Successful JSON is buffered in memory, so the Cloud service must bound response sizes.
- [FUZZ] run checks a single positive safe ID, matching revision and enumerated status. Only a response decoded before the deadline can publish status. Lean models one poll, with pending wait treated as incomplete.
- [FV] Result and dispatch SMT models exclude late results, mismatched required checks and unauthorized dispatch under the modeled predicates. They assume correct parsing and trusted runner metadata.
- [TEST] Cancellation uses an independent deadline after timeout or interruption. Dispatch is never retried and a lost dispatch response may orphan a run.
- [ARG] main installs and removes signal handlers in try/finally, masks the credential and appends only normalized URLs, IDs and known statuses to runner-owned paths. Runner filesystem and environment integrity are prerequisites.
