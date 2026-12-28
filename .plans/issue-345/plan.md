# Implementation Plan — Issue #345: Recognize Shared Final Check Failures With Volatile Output and Prevent Unchanged Reissue Loops

## Exact File List to be changed or deleted

1. `src/verificationRunner.ts`
   - Extend `FailedTestGroup` from `{ titles: string[]; message: string }` to `{ titles: string[]; message: string; details: string[] }`, and collect the body lines of each failure entry while `failedTestGroups` is in `phase === "in-body"`.
   - Stop `phase === "in-body"` on Vitest summary footer lines (`Test Files`, `Tests`, `Errors`, `Start at`, `Duration`, `ELIFECYCLE`) in addition to `FAILED_REPORT_HEADING` and `FAILED_REPORT_RULER`, so trailing run statistics never enter a failure group when a report omits a final ruler.
   - Add a focused signature-normalization helper `normalizeSignatureText(text: string, tempRoots: readonly string[])` that normalizes only volatile run-to-run values while leaving assertion values, test names, and relative paths intact:
     - temporary directory prefixes: macOS `(?:\/private)?\/var\/folders\/[^/]+\/[^/]+\/T\/[^/\s'"`()\[\]{},;:]+`, `/tmp/<dir>/`, bare `mkdtemp`-style `/tmp/<prefix>-<6+ chars>`, and the host `os.tmpdir()` (and its canonical `realpathSync` when distinct) using the same `<root>/<dir>/` and bare `<root>/<prefix>-<6+ chars>` rules -> `{tmpdir}` (keeping any subpath inside the temp dir intact, and running *after* `{worktree}` replacement so `{worktree}/...` is unchanged);
     - log path references after `log:` (`(?<=\blog:\s*)\S+\.log\b`) -> `{log}`;
     - UUIDs (`\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`, covering `verification-logs/<uuid>.log` and `coord-install-<uuid>.log`) -> `{uuid}`;
     - ISO timestamps including hyphenated terminal log timestamps (`\b\d{4}-\d{2}-\d{2}[T ]\d{2}[:\-]\d{2}[:\-]\d{2}(?:[.\-]\d+)?Z?\b`, covering `run-<stamp>.log`) -> `{timestamp}`;
     - commit IDs: 40-char Git SHAs and 64-char hex digests (`\b[0-9a-f]{40}(?:[0-9a-f]{24})?\b`), `a..b` SHA ranges (`\b[0-9a-f]{7,40}\.\.[0-9a-f]{7,40}\b`), contextual short SHAs after `commit|baseline|approved|pin|sha|head|revision|ref`, and truncated short SHAs before `…` or `...` (`\b[0-9a-f]{7,12}(?=…|\.\.\.)`) -> `{sha}`;
     - durations (`\b\d+(?:\.\d+)?\s*ms\b`, `\b\d+\.\d+s\b`) -> `{duration}`.
   - Update `failureDiagnostics` (and export it for direct unit testing):
     - Keep `excerpt` human-readable with `{worktree}` replaced as today: when `reportStream !== null`, build `excerpt` strictly from `groups` (the last usable Vitest `Failed Suites` / `Failed Tests` report, preferring `stderr` over `stdout`), excluding passing tests' simulated error lines; when `reportStream === null`, keep the existing `specific` + `fallback` excerpt selection.
     - When `reportStream !== null`, compute `signature` exclusively from the Vitest failure report by expanding each group into per-title entries `JSON.stringify([normalizeSignatureText(title), normalizeSignatureText(group.message), ...group.details.map(normalizeSignatureText)])`, deduplicating and sorting them, and returning `JSON.stringify([result.exitCode, "vitest", identity])`. Expanding per title makes the signature independent of parallel test execution order and independent of whether Vitest merged identical failures into one multi-title group or printed them separately. Also return `failedGroups: Array<{ key: string; title: string; message: string }>` so callers can identify candidate failures absent from the baseline.
     - When `reportStream === null`, compute `signature` from `diagnostics` with `normalizeSignatureText` applied to each line (deduplicated and sorted, returning `null` when `diagnostics` is empty so generic non-specific failures remain unmatchable).
   - Add optional `failedGroups?: Array<{ key: string; title: string; message: string }>` to the `status: "failed"` variant of `RunVerificationResult`.

2. `src/state.ts`
   - Extend `cursorsStateSchema.shape.finalRetry` in a backward-compatible way:
     - add optional `reason: z.enum(["shared-baseline", "repeated-submission"]).optional()`;
     - widen `baselineLog` from `z.string()` to `z.string().nullable()` (all existing persisted `string` values remain valid, while allowing `null` if a repeated unchanged submission fails before baseline can run);
     - add optional `previousLog: z.string().optional()` so the owner still receives both logs when baseline could not run.
   - Add optional `lastFinalFailure` to `cursorsStateSchema`:
     ```ts
     lastFinalFailure: z.object({
       actionId: actionIdSchema,
       agent: agentIdSchema,
       submissionSha: gitShaSchema,
       finalSha: gitShaSchema,
       policyDigest: digestSchema,
       command: z.string(),
       candidateLog: z.string(),
       baselineLog: z.string().nullable().optional()
     }).strict().optional()
     ```
   - Export `currentLastFinalFailure(cursors: CursorsState)` right beside `currentFinalRetry(cursors)`, returning `cursors.lastFinalFailure` only while `!cursors.completed && !cursors.abandoned && cursors.issueCursor.stepId === "R7.finalize" && cursors.activeRoster.includes(last.agent) && cursor?.stepId === "R7.finalize" && cursor.actionId === last.actionId`. Wire `lastFinalFailure: currentLastFinalFailure(candidate)` into `mutateCursorsState` so it survives `reissue` (which clears `cursor.submissionSha`) and is automatically pruned on acceptance, step advancement, action rotation, agent drop, completion, or abandonment.

3. `src/steps.ts`
   - Add optional `baselineFailed?: boolean` to `EvidenceObservation`.
   - Add optional `baselineFailed?: boolean` to the `{ type: "reissue-action"; ... }` variant of `MachineDecision`.

4. `src/machine.ts`
   - In `decide`, propagate `...(observation.baselineFailed ? { baselineFailed: true } : {})` when emitting a `reissue-action` decision for a rejected observation.

5. `src/runLoop.ts`
   - Update `reissue(start, cursors, agent, outstanding, options?: { baselineFailed?: boolean })`:
     - When `options?.baselineFailed` is true, log `[WAIT] ${agent}: submission needs correction; preparing its correction instructions (starting commit also failed the check).` instead of saying `(no owner action needed)`.
     - Keep the existing `(no owner action needed)` log unchanged for all other reissues.
   - Pass `{ baselineFailed: decision.baselineFailed }` in `applyDecisions` when handling `decision.type === "reissue-action"`.
   - Update `verifyFinalizationChecks`:
     - Return `Promise<EvidenceObservation & { finalRetry?: CursorsState["finalRetry"]; failedAttempt?: CursorsState["lastFinalFailure"] }>`.
     - Check `const lastFailure = currentLastFinalFailure(cursors)` and compute `repeatedUnchanged` when either `retry?.reason === "repeated-submission"` or `lastFailure` matches `(order.actionId, order.agent, policyDigest)` and `(lastFailure.submissionSha === observation.submissionSha || lastFailure.finalSha === observation.productPin)`.
     - When `checked.status === "failed"`:
       - If baseline comparison applies and `baseline.status === "failed"` with a matching signature (`!baseline.modified && baseline.results.length === checked.results.length && checked.signature && baseline.signature === checked.signature`), return `status: "retry"` with `finalRetry` (`reason: "shared-baseline"`, `candidateLog`, `baselineLog`).
       - Otherwise, if `repeatedUnchanged` is true, do not reject/reissue again: return `status: "retry"` with `finalRetry` (`reason: "repeated-submission"`, `candidateExcerpt: checked.excerpt`, `candidateLog: checked.failed.logPath!`, `baselineExcerpt` describing the baseline result or why baseline did not run, `baselineLog` set to the baseline log path when baseline ran or `null` otherwise, and `previousLog: lastFailure?.candidateLog`).
       - Otherwise (first rejection for this commit), return `status: "rejected"` with `failedAttempt` populated and `baselineFailed: baseline.status === "failed"` when baseline ran and failed. When `baseline.status === "failed"` and `checked.failedGroups` contains entries whose normalized `key` is absent from `baseline.failedGroups`, append `Additional failure(s) not on frozen baseline: ...` naming those failed tests and messages so the additional failing test is always named even if the candidate report exceeds the 8-line excerpt cap.
   - In `runTick`, right after `verifyFinalizationChecks`:
     - Keep the existing `if (final.finalRetry)` pause-and-log branch unchanged.
     - Otherwise, if `final.failedAttempt` is present, persist `lastFinalFailure: final.failedAttempt` via `this.mutate(cursors, (current) => ({ ...current, lastFinalFailure: final.failedAttempt }))` before pushing `final` to `observations` so the failed commit is durably recorded before `reissue` runs.

6. `src/issueReport.ts`
   - Update `finalRetryMessage(start, retry, manualPaused)` to render a tailored message when `retry.reason === "repeated-submission"`, stating that `retry.command` failed again on unchanged commit `retry.finalSha` and coord paused instead of reissuing to `retry.agent`, printing both `Approved ${retry.finalSha}: ... (log: ${retry.candidateLog})` and either `Baseline ${retry.baselineSha}: ... (log: ${retry.baselineLog})` (when `retry.baselineLog` is non-null) or `Previous attempt: ... (log: ${retry.previousLog})` (when baseline could not run), plus the `coord resume` command when `manualPaused` is true.
   - Preserve the exact existing message text when `retry.reason` is `undefined` or `"shared-baseline"`.

7. `test/verificationRunner.test.ts`
   - Add pure unit tests for `failureDiagnostics` (no Git repositories or subprocesses) covering Vitest report signature matching with volatile values (temp dirs, log names/UUIDs, commit SHAs, durations, passing-test simulated failures, merged vs split Vitest groups, missing trailing ruler before Vitest footer), assertion value changes (both message values and `- Expected / + Received` diff lines), excerpt selection for multi-test failures like #325, and non-Vitest compiler / missing-executable diagnostics.

8. `test/runLoop.verification.test.ts`
   - Extend the existing `coordinator verification gates` suite (reusing `gateFixture`) with focused tests for every acceptance criterion and Requirement 5.

## Exact file list to be created

None. Every change extends existing modules (`src/verificationRunner.ts`, `src/state.ts`, `src/steps.ts`, `src/machine.ts`, `src/runLoop.ts`, `src/issueReport.ts`) and existing test files (`test/verificationRunner.test.ts`, `test/runLoop.verification.test.ts`).

## Reuse and Scope

- Reuses `failedTestGroups` and `failureDiagnostics` in `src/verificationRunner.ts` (rather than introducing a second parser or separate diagnostics module), extending `FailedTestGroup` to retain body/diff lines and feeding the same parsed groups into both `excerpt` and `signature`.
- Reuses the existing `finalRetry` pause, journal (`paused`), `coord resume` re-verification, `currentFinalRetry`, and `finalRetryMessage` machinery in `src/state.ts`, `src/runLoop.ts`, and `src/issueReport.ts` for repeated unchanged finalization failures, avoiding a parallel pause state or recovery command.
- Reuses `mutateCursorsState` pruning (the same pattern as `currentFinalRetry`) via `currentLastFinalFailure` in `src/state.ts` so `lastFinalFailure` never leaks across steps, action rotations, or completed runs.
- Reuses `EvidenceObservation` (`src/steps.ts`), `decide` (`src/machine.ts`), and `CoordinatorRunLoop.reissue` (`src/runLoop.ts`) with a single optional `baselineFailed` boolean so non-baseline reissues and existing `test/runLoop.workflow.test.ts` assertions remain untouched.
- Reuses `gateFixture` and `renderIssueReport` in `test/runLoop.verification.test.ts`, and tests pure `failureDiagnostics` directly in `test/verificationRunner.test.ts` without creating Git repositories.
- Candidate check verification (`verifyCandidateChecks`) and `test/vendor.test.ts` / `test/tmux.test.ts` product bugs are explicitly out of scope and untouched.
- Every file intended for edit is listed in `## Exact File List to be changed or deleted` above.

## Tests

1. `test/verificationRunner.test.ts` — pure unit tests on `failureDiagnostics` (fail before the change, pass after):
   - Two Vitest outputs modeled on #325 with the same two failing tests (`test/vendor.test.ts > ...` and `test/tmux.test.ts > ...`) and same assertions, but different passing-test simulated error lines (`Frozen baseline 52e4516d…`, `Missing executable: /tmp/coord-loop-ygkNg7/.../project-tool (ENOENT)`), different temp paths (Linux `/tmp/...` and macOS `/var/folders/.../T/...`), different UUID/timestamp log names, different commit SHAs, different durations, and reversed test order produce identical `signature`s, while `excerpt` names both failed tests and omits passing-test decoys.
   - Changing only an assertion value—either inline in the error message (`expected 1 to be 0` vs `expected 2 to be 0`) or only inside the `- Expected / + Received` diff block under an identical `AssertionError: expected text to match` line—produces different `signature`s.
   - Non-Vitest failures (compiler errors with differing details, generic errors yielding `signature: null`, missing executables under differing temp paths) preserve existing behavior while normalizing volatile temp paths/SHAs/UUIDs.

2. `test/runLoop.verification.test.ts` — focused coordinator integration tests reusing `gateFixture` (fail before the change, pass after):
   - **Shared Vitest failure with changing values (AC1 & AC5)**: `runTick()` with a #325-like fixture (same two failing Vitest tests + differing temp paths, log names, commit IDs, durations, and passing-test error output) pauses for the owner (`paused: true`, `finalRetry.reason === "shared-baseline"`), does not reissue the action or clear `complete`, and both `finalRetry.candidateExcerpt` and `renderIssueReport` name both failed tests and include both logs.
   - **Additional failing test on approved commit & baseline-failed log wording (AC2 & Req 5)**: `runTick()` where the approved commit fails one more Vitest test than the starting commit rejects and reissues to the agent, names that additional test in `outstanding` and the reissued `action.md` (including when total failing tests exceed the 8-line excerpt cap), and the coordinator log does **not** contain `"no owner action needed"`.
   - **Changed assertion value only (AC3)**: `verifyFinalizationChecks` where the same Vitest test fails with a different assertion value (both inline and diff-only) returns `status: "rejected"` instead of pausing as a shared failure.
   - **Resubmitting an unchanged commit after failure (AC4)**: `runTick()` where Attempt 1 fails finalization (not matching baseline) and reissues once, and Attempt 2 resubmits the unchanged commit (`submissionSha` unchanged, and also a separate check with a new signal commit referencing the unchanged `finalSha`) pauses for the owner (`paused: true`, `finalRetry.reason === "repeated-submission"`), does not reissue a second time, logs and renders both logs in `renderIssueReport`, and after repair + `setOwnerPause(paths, false)` passes and publishes on the next tick.
   - **Existing cases (AC6)**: all existing tests in `test/runLoop.verification.test.ts` (`pass`, `different`, `generic`, `details`, `shared`, `runner`, `pauses on a shared missing tool`) and `test/verificationRunner.test.ts` continue to pass unchanged.

Verification commands during implementation (per protocol):
- `pnpm vitest run --config vitest.config.ts test/verificationRunner.test.ts test/runLoop.verification.test.ts`

## Alternatives Rejected

1. **Normalizing every line of stdout/stderr without using the Vitest failure report for `signature`**: Rejected because passing tests in this repository emit arbitrary simulated error lines (`Missing executable`, `Frozen baseline ...`, `TypeError`, etc.) whose presence, count, or order can differ between the baseline commit and an approved commit that adds or modifies tests. Using the structured Vitest failure report as the authoritative source of both `signature` and `excerpt` eliminates passing-test noise completely.
2. **Comparing only Vitest test titles (or titles + first message line) without body/diff lines**: Rejected because many Vitest assertions share an identical first message line (e.g. `AssertionError: expected text to match` or `AssertionError: expected { ... } to deeply equal { ... }`) with the differing expected/received values printed only in the `- Expected / + Received` diff block. Omitting body lines would violate AC3 ("Changing only the assertion's values counts as a different failure").
3. **Aggressively stripping all integers or arbitrary short hex tokens in `normalizeSignatureText`**: Rejected because assertions frequently compare integers (`expected 1 to be 0` vs `expected 2 to be 0`) or short hex/string identifiers; replacing only explicit volatile formats (temp dirs, `log:` paths, UUIDs, ISO timestamps, 40/64-char SHAs, contextual/truncated SHAs, and `ms`/decimal-`s` durations) prevents false matches under AC3.
4. **Creating a brand-new pause/resume state machine separate from `finalRetry` for repeated unchanged submissions**: Rejected because `finalRetry` already provides durable pause persistence, `coord status` reporting, `coord resume` re-verification of the exact authorized pin without re-prompting the agent, and automatic pruning via `currentFinalRetry`. Adding an optional `reason` discriminator and `lastFinalFailure` record is smaller, keeps `coord resume` unified, and remains backward-compatible with existing `cursors.json` files.
5. **Tracking repeated submissions only in memory on `CoordinatorRunLoop`**: Rejected because a coordinator restart between Attempt 1 and Attempt 2 would forget the prior failed commit and reissue the action a second time. Persisting `lastFinalFailure` in `cursors.json` makes the guard durable across restarts.

## Risks and Mitigations

- **Over-normalization hiding a real assertion value difference (AC3)**: Mitigated by restricting normalization to unambiguous volatile patterns (temp roots with directory/random-suffix boundaries, UUIDs, ISO timestamps, `log:` paths, 40/64-char or explicitly SHA-contextualized hex strings, and `ms`/decimal-`s` durations), leaving plain numbers, strings, relative paths inside `{tmpdir}/...`, and diff values intact, and covering both inline and diff-only assertion value changes in tests.
- **Vitest report without a trailing ruler leaking summary durations into the last group's `details`**: Mitigated by stopping `in-body` collection on specific Vitest footer lines (`Test Files`, `Tests`, `Errors`, `Start at`, `Duration`, `ELIFECYCLE`).
- **Stale `lastFinalFailure` blocking a later unrelated action or round**: Mitigated by scoping `lastFinalFailure` to `(actionId, agent, policyDigest)` and pruning it inside `mutateCursorsState` via `currentLastFinalFailure`, matching `currentFinalRetry`.
- **Backward compatibility with persisted `cursors.json` files**: Mitigated by keeping all new schema fields (`finalRetry.reason`, `finalRetry.previousLog`, `lastFinalFailure`) optional and defaulting missing `finalRetry.reason` to `"shared-baseline"` behavior in `finalRetryMessage`.
- **Regressing existing `no owner action needed` workflow expectations**: Mitigated by suppressing `(no owner action needed)` strictly when `baselineFailed === true` (finalization baseline also failed), preserving the exact existing log line for malformed completions and all other reissues tested in `test/runLoop.workflow.test.ts`.

## Conclusion

Extending `failedTestGroups` and `failureDiagnostics` in `src/verificationRunner.ts` to derive Vitest failure signatures directly from normalized per-test failure entries (titles, message, and assertion diff/body) and normalizing volatile values in non-Vitest diagnostics resolves false signature mismatches while preserving sensitivity to differing tests and assertion values. Recording `lastFinalFailure` in `src/state.ts`, reusing `finalRetry` with a `"repeated-submission"` reason in `src/runLoop.ts` and `src/issueReport.ts`, and threading `baselineFailed` through `src/steps.ts`, `src/machine.ts`, and `src/runLoop.ts` ensures unchanged failing resubmissions pause for the owner with both logs and suppresses `"no owner action needed"` whenever the starting commit also fails the check.
