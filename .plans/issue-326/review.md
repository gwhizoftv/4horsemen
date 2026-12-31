# Plan Review — Issue 326

Reviewed bound plans:
- codex (`3d65ba1dcfc35e8c36524e5ecf780fc2d2d799d6`)
- antigravity (`e8563b4aeba8be58a58db7fb2bb742c5844c9606`)
- claude (`02f8af9eeb8465b1965b6d970f7cd3353b56ef23`)

## Findings

### Codex (`3d65ba1dcfc35e8c36524e5ecf780fc2d2d799d6`)

1. **Retiring cached guard entries during `startIssue` on a start miss (`Reuse and Scope` → `Guard verification` #3)**
   - **Rule:** Issue #326 specifies saving verified guard results when an active probe runs and probing again on unknown version, missing/changed fingerprint, >7-day age, or a failed probe; `startIssue` rolls back its runtime writes if `startEffects` fails, and `updateAgentVersions` returns `null` on a transient 5-second `--version` timeout.
   - **Concrete failure:** Mutating the workspace-level `containment-cache.json` inside `startIssue` to delete entries on start misses permanently destroys valid cached verifications across the workspace when (a) `startEffects` fails and rolls back `paths.issueRoot` (leaving the cache mutated after an aborted start), or (b) `<cli> --version` transiently times out once (`null`), even though no probe failed. Leaving an unmatching entry untouched cannot cause false reuse on a changed version or expired date because start-time matching already rejects it.
   - **Smallest correction:** Keep `startIssue` read-only with respect to the cache and evict an agent's entry only when `ingestContainmentProbe` records a non-active probe (or when initial-step acceptance observes non-active coverage).

2. **Requiring an exact single-line JSON HTML comment on line 1 of `plan.md` (`Reuse and Scope` → `One submission` #3; `Exact File List`: `src/steps.ts`, `src/evidence.ts`)**
   - **Rule:** Folding join into planning must reduce startup turns and latency with the smallest change while preserving existing working mechanisms. `prepareAgentIssueBranches` already checks out each agent's branch at `baselineSha` before launch and `evaluateEvidence` already verifies branch reachability; the retired `participation-ready` JSON only echoed strings already printed in `action.md`.
   - **Concrete failure:** Enforcing byte-for-byte line-1 equality against a compact JSON HTML comment in `.plans/issue-<n>/plan.md` introduces a brittle formatting failure mode (e.g., an agent placing `# Title` on line 1, pretty-printing the JSON, or dropping the comment) that causes avoidable `R2.plan` reissues — adding an extra full agent turn that works against issue #326's latency goal — while also expanding production changes into `src/evidence.ts`, `src/steps.ts`, and every plan-submitting test fixture for no real integrity gain.
   - **Smallest correction:** Fold join by starting new issues directly at `R2.plan` without adding a mandatory HTML comment line to `plan.md` or changing `InternalOrder` and `src/evidence.ts`.

3. **Dedicated unit test files omitted for modified modules (`Exact File List` and `Tests` omit `test/issueReport.test.ts` and `test/state.test.ts`)**
   - **Rule:** Changes to `src/issueReport.ts` and `src/state.ts` should add focused tests in their existing fast-tier unit test files (using the least expensive in-memory fixtures), and every test file to be edited must appear in the approved file map.
   - **Concrete failure:** `test/issueReport.test.ts` (which already owns unit tests for `renderIssueReport` containment reporting, active drift, and completed-issue preservation) receives no tests for reused containment, leaving status-cue suppression and completed-run drift untested at the unit level, and `test/state.test.ts` receives no direct schema/initial-cursor/started-event unit coverage.
   - **Smallest correction:** Add `test/issueReport.test.ts` and `test/state.test.ts` to the file list with focused unit cases instead of relying solely on system-tier `test/cli.test.ts`.

- *Scope/reuse/test assessment:* Reuses `containmentPolicy`, `updateAgentVersions`, `acquireExclusiveLock`, `atomicWriteJson`, and existing fixtures well, adds no new repository files, and properly updates `docs/coord-driver.md` and `docs/analytics.md`. The HTML-comment binding requirement and start-time cache deletion exceed what the issue asks for and add concrete failure modes.

### Claude (`02f8af9eeb8465b1965b6d970f7cd3353b56ef23`)

1. **Contradiction between requiring a reported session for reuse and printing `[OK] ... reused` at startup (`Design` #5; `Tests` → `test/runLoop.runner.test.ts`)**
   - **Rule:** In `startIssue` (`src/cli.ts`), `initializeAgentLifecycle` writes `sessionId: null`, `startEffects` launches tmux panes asynchronously before CLIs emit `SessionStart` or `status-line`, and `initialLoop.reportStartup()` executes synchronously immediately afterward (and sets `this.startupReported = true` so it runs only once). Likewise `safetyFixture` starts with `sessionId: null`, and Antigravity does not emit a conversation ID until after its first prompt.
   - **Concrete failure:** Because `Design` #5 requires `entry.sessionId !== null` for `containmentCoverage` to return active reuse, `containmentCoverage` returns `hook: "unverified"` whenever `reportStartup()` runs at `coord start` (and in `coord status` during `--pause` or before `SessionStart`). `reportStartup()` therefore logs `[WARN] <agent>: runtime hook trust/activity not yet verified` instead of the planned `"[OK] claude: Git guard active, reused from issue 313..."`, contradicting `Design` #5 and failing its own `test/runLoop.runner.test.ts` assertion unless `reportStartup()` bypasses `containmentCoverage` and diverges from `coord status`.
   - **Smallest correction:** Permit reused coverage in `containmentCoverage` whenever `(entry?.retiredSessionIds.length ?? 0) === 0` (no replacement session has occurred), regardless of whether `entry.sessionId` has arrived yet, while keeping `entry.health` and session-identity notices independent.

2. **Unspecified handling of missing/unknown coord-read version inside `ingestContainmentProbe` (`Design` #2)**
   - **Rule:** Issue #326 requires probing again when version is unknown and never trusting the agent-reported version. Inside `src/shellGuard.ts`, `ingestContainmentProbe` executes under a single outer `try/catch` and appends the `containment-coverage` journal event after updating lifecycle state. When `start.agentVersions?.[agent]` is `undefined`, `null`, blank, or `"unknown"`, coord must neither write an invalid/unknown cache record nor abort `appendJournal`.
   - **Concrete failure:** Following `Design` #2 literally ("A probe that shows the hook active replaces the agent's record. The version is the one coord read at issue start") when `start.agentVersions?.[agent]` is `null` or `"unknown"` causes either a Zod schema error inside `ingestContainmentProbe` that gets swallowed by the outer `catch` (dropping the `containment-coverage` journal event if placed before `appendJournal`) or persistence of an `"unknown"` version string.
   - **Smallest correction:** Normalize `start.agentVersions?.[agent]` through a shared `knownAgentVersion` helper (rejecting missing/`null`/blank/`"unknown"`), skip writing the cache when unknown, and wrap cache updates in their own best-effort `try/catch` after `appendJournal`.

3. **Missing fast-tier unit tests for `src/shellGuard.ts` cache invariants and `src/state.ts` schema/cursor changes (`Exact File List` and `Tests` omit `test/shellGuard.test.ts` and `test/state.test.ts`)**
   - **Rule:** Exercise filesystem safety, clock boundaries, multi-agent lock preservation, and schema validation with the least expensive existing unit test files (`test/shellGuard.test.ts` and `test/state.test.ts`) rather than placing all cache checks exclusively inside the system-tier CLI suite (`test/cli.test.ts`).
   - **Concrete failure:** Because `test/shellGuard.test.ts` is omitted, symlinked/oversized/corrupt `verified-guards.json` fail-closed handling and concurrent multi-agent updates preserving sibling entries have no planned test coverage, and `test/state.test.ts` has no direct validation of `verifiedGuardSchema`/`guardReuse`, `initialCursors`, or the `started` event's initial step.
   - **Smallest correction:** Include `test/shellGuard.test.ts` and `test/state.test.ts` in the file list and test the cache safety/clock/multi-agent invariants and state schema directly there.

- *Scope/reuse/test assessment:* Tightly scoped, avoids unnecessary edits to `src/steps.ts` and `src/evidence.ts`, adds no new files, preserves working mechanisms (including `R1.join` legacy compatibility), reuses existing fixtures, and covers `docs/coord-driver.md` and `docs/analytics.md`. The `sessionId !== null` startup contradiction is the main functional defect to fix before implementation.

### Antigravity (`e8563b4aeba8be58a58db7fb2bb742c5844c9606`)

1. **Mid-issue session replacement does not invalidate reused containment (`Exact File List` → `src/agentLifecycle.ts`)**
   - **Rule:** Coord reads agent CLI versions only once at issue start (`updateAgentVersions` in `src/cli.ts`), does not re-read versions after a mid-issue harness restart (including final-review restarts), and `templates/product/AGENTS.protocol.md` requires a fresh probe after a restart.
   - **Concrete failure:** Because `containmentCoverage` checks only `entry?.containmentReuseInvalidated !== true` (set solely on an ingested failed probe) rather than `(entry?.retiredSessionIds.length ?? 0) === 0`, an agent that starts with reused containment and later restarts or upgrades its CLI mid-issue (populating `retiredSessionIds` and clearing `entry.containment`) continues reporting `"active, reused from issue <n>"` for the unverified replacement session. Checking `retiredSessionIds.length === 0` also makes the new `containmentReuseInvalidated` field on `agentLifecycleEntrySchema` unnecessary because `applyLifecycleObservation` clears `entry.containment` only when `sessionChanged` populates `retiredSessionIds`.
   - **Smallest correction:** Require `(entry?.retiredSessionIds.length ?? 0) === 0` for reused coverage in `containmentCoverage` and omit `containmentReuseInvalidated` from `agentLifecycleEntrySchema` and `recordContainmentEvidence`.

2. **Stale `shim` status carried forward across sessions (`Exact File List` → `src/state.ts`, `src/shellGuard.ts`, `src/agentLifecycle.ts`)**
   - **Rule:** Reused containment reports only what was re-verified (hook active from a prior issue for matching version and policy binding) and must not claim current-session `PATH`/shim behavior that was not measured in the new process.
   - **Concrete failure:** Persisting and replaying `shim` (`"bypassed"` or `"unverified"`) from issue 313 into issue 314 can report a stale `"bypassed"` shim state from a prior environment even if the launcher `PATH` was subsequently fixed, while adding an unnecessary field to both the cache and `startStateSchema`.
   - **Smallest correction:** Drop `shim` from `reusedContainmentSchema` and report `shim: "unverified"` whenever coverage is satisfied via reuse.

3. **Operator documentation omitted from the approved file map (`Exact File List` omits `docs/coord-driver.md` and `docs/analytics.md`)**
   - **Rule:** Operator docs describing the opening phase, startup/status containment reporting, and analytics intervals must remain accurate after folding `R1.join` into `R2.plan` and introducing containment reuse, and any file to be edited must be in the approved file map.
   - **Concrete failure:** `docs/coord-driver.md` (phase examples, consensus profile, startup/status containment trust description) and `docs/analytics.md` (active `R1.join` interval before first `gate-advanced`) remain factually outdated after implementation, and the locked file map prevents updating them without a plan amendment.
   - **Smallest correction:** Add `docs/coord-driver.md` and `docs/analytics.md` to the file list (and optionally drop the unnecessary `src/steps.ts` edit since legacy `R1.join` issues never carry `reusedContainment`).

- *Scope/reuse/test assessment:* Stays within issue #326, adds no new files, covers fast/system/e2e unit tests across all modified modules (including `test/shellGuard.test.ts`, `test/agentLifecycle.test.ts`, `test/issueReport.test.ts`, `test/state.test.ts`, and `test/cli.test.ts`), and cleanly avoids mutating the cache during `startIssue` or adding brittle Markdown comment syntax to `plan.md`. Adding the `retiredSessionIds.length === 0` check, dropping `containmentReuseInvalidated`/`shim`, and adding the two doc files will make it tighter.

## Conclusion

All three plans converge on the core architecture: start new issues at `R2.plan` while preserving `R1.join` for legacy recovery and analytics, persist good active guard results in a coordinator-owned locked cache under `coord-runtime` keyed by coord's own `agentVersions` and `containmentPolicy(...).binding` with a 7-day expiry, freeze matches in `start.json` to keep action digests stable, omit `CONTAINMENT_PROBE_NOTE` on hits, and report `"active, reused from issue <n>"` honestly without false warnings.

Each plan needs small, concrete refinements before implementation:
- **Claude (`02f8af9eeb8465b1965b6d970f7cd3353b56ef23`)** is the cleanest and smallest design overall, but must fix the `sessionId !== null` contradiction that breaks warm `reportStartup()` / pre-session status reporting, guard `knownAgentVersion` explicitly in `ingestContainmentProbe`, and add `test/shellGuard.test.ts` and `test/state.test.ts` to cover fail-closed cache invariants and schema validation in fast unit tests.
- **Antigravity (`e8563b4aeba8be58a58db7fb2bb742c5844c9606`)** has complete unit test coverage and avoids the startup `sessionId` bug, but should replace `containmentReuseInvalidated` with `(entry?.retiredSessionIds.length ?? 0) === 0`, report `shim: "unverified"` on reuse instead of persisting `shim`, and include `docs/coord-driver.md` and `docs/analytics.md`.
- **Codex (`3d65ba1dcfc35e8c36524e5ecf780fc2d2d799d6`)** handles `retiredSessionIds` and docs well, but should drop the brittle line-1 HTML-comment binding requirement on `plan.md`, stop deleting workspace cache entries during `startIssue` before startup succeeds, and add `test/issueReport.test.ts` and `test/state.test.ts`.
