# Plan — Issue #358: Test the repeated final-check failure decision without Git, and shorten its slow integration test

## Exact File List to be changed or deleted

### Changed
- `src/runLoop.ts`
  - Import `type CheckResult` from `./steps.js` (existing import block).
  - Export `FinalCheckCorrection`, `FinalCheckBaseline` (`RunVerificationResult | { status: "missing" }`), `FinalCheckDecisionInput`, `FinalCheckDecision`, and the pure, side-effect-free decision function `decideFinalizationCheck(input: FinalCheckDecisionInput): FinalCheckDecision` right alongside `unmatchedFailures`.
  - Refactor `CoordinatorRunLoop.verifyFinalizationChecks` to:
    1. Keep all existing preconditions (`status`/`stepId`/`productPin`, bound consensus pin check, `verifyFinalization`, `selectVerification`, `checkAmendments`, `effectiveCheckDigest`, and `finalRetry` binding mismatch check) unchanged.
    2. Run `this.runGateVerification` on the approved commit (`observation.productPin`).
    3. Only when `checked.status === "failed" && !checked.modified && checked.results.length <= selected.commands.length`, check `await this.mirror.commitExists(start.baselineSha)` and either run the baseline `this.runGateVerification` or construct `{ status: "missing" }`.
    4. Call `decideFinalizationCheck(...)` with the approved result, optional baseline result, `cursors.finalFailure`, and bound metadata (`issueSessionId`, `actionId`, `agent`, `submissionSha`, `consensusSha`, `finalSha`, `baselineSha`, `policyDigest`, `selectedCommandCount: selected.commands.length`).
    5. Map the returned `FinalCheckDecision` directly to `FinalCheckObservation`:
       - `outcome: "wait"` -> `waitingObservation(observation, decision.waitingFor)`
       - `outcome: "accept"` -> `{ ...observation, checkResults: decision.checkResults, policyDigest: decision.policyDigest }`
       - `outcome: "reject"` -> `this.log(\`[ACTION] ${decision.outstanding.join("\\n")}\`)` then `{ ...observation, status: "rejected", outstanding: decision.outstanding, correction: decision.correction }`
       - `outcome: "pause"` -> `{ ...observation, status: "retry", outstanding: decision.outstanding, finalRetry: decision.finalRetry }`
  - Preserve every existing message, log format, `finalRetry` shape, `finalFailure` shape, `unmatchedFailures` output, and short-circuiting behavior byte-for-byte.
- `test/runLoop.verification.test.ts`
  - Import `decideFinalizationCheck` (and `type FinalCheckDecisionInput` if helpful) from `../src/runLoop.js` and `effectiveCheckDigest` from `../src/checkAmendments.js`.
  - Add direct, Git-free unit tests for `decideFinalizationCheck` covering every decision branch and repeat rule.
  - Extend `finalGate`'s return object with `consensusSha` (1 field) so the seeded stale-resume test can build a valid `finalRetry` record without running preliminary rounds.
  - Shorten the existing slow integration test (`corrects extra failures once and resumes only on the paused submission or a newer cleanup`) to the single 3-round real-repository story (initial unmatched failure -> repeated failure on same commit pauses with both logs -> newer cleanup passes, clears saved failure/retry, and opens one pull request), passing `withOlderSignal = false` to `finalGate`, and remove its `30_000` timeout override.
  - Add a focused 2-round real-repository integration test (default 15-second timeout) using `finalGate(processRunner, true)` with pre-seeded resumed `finalRetry` / `finalFailure` cursor state (including `agents.codex.submissionSha = submissionSha` so `currentFinalRetry` preserves it) to verify that after resume, both an unknown commit ID (`"0".repeat(40)`) and an older signal (`gate.older!`) are ignored by `replacementFinalization` and the paused submission is checked again.

### Deleted
- None.

## Exact file list to be created

- None. All production changes belong directly in `src/runLoop.ts` beside `unmatchedFailures` and `verifyFinalizationChecks`, and all new and updated tests belong in the existing `test/runLoop.verification.test.ts` suite.

## Reuse and Scope

### Reused existing code, types, and fixtures
- `src/runLoop.ts`:
  - Reuses `unmatchedFailures`, `FailedCheck`, `FinalCheckCorrection`, `FinalCheckObservation`, `waitingObservation`, `CoordinatorRunLoop.verifyFinalizationChecks`, and `CoordinatorRunLoop.replacementFinalization`.
  - Reuses `RunVerificationResult` from `src/verificationRunner.ts`, `CursorsState` from `src/state.ts`, and `CheckResult` from `src/steps.ts`.
  - No changes to `replacementFinalization`, `runVerification`, `issueReport.ts`, `state.ts`, or any message strings.
- `test/runLoop.verification.test.ts`:
  - Reuses existing `finalGate`, `diff`, `report`, `renderIssueReport`, `setOwnerPause`, `readCursorsState`, `writeCursorsState`, `cursorsStateSchema`, `readJournal`, and `effectiveCheckDigest` (from `src/checkAmendments.ts`).
  - Reuses `failureDiagnostics` (already imported in `test/runLoop.verification.test.ts`) or lightweight synthetic `RunVerificationResult` fixtures with `failedTests` for the pure unit tests — zero Git processes and zero temp directories for the decision unit tests.

### Scope discipline
- Strictly limited to extracting the pure final-check decision from `verifyFinalizationChecks`, unit-testing every decision branch without Git, shortening the 5-round integration test to 3 rounds without a custom timeout, and moving the ancestry-dependent stale-resume check into a minimal 2-round real-repo test.
- Does not change suite concurrency, Vitest config, other tests, or any coordinator runtime behavior or messages.
- No new files, no new dependencies, no unrelated refactors.

## Tests

All tests live in `test/runLoop.verification.test.ts` (under `describe("coordinator verification gates", ...)`), using the default 15-second timeout from `vitest.config.ts`.

### 1. Pure unit tests on `decideFinalizationCheck` (no Git, no temp directories)
1. **Accept and wait outcomes**:
   - `approved.status === "passed"` returns `{ outcome: "accept", checkResults, policyDigest }`.
   - `approved.status === "waiting"` returns `{ outcome: "wait", waitingFor }`.
   - `approved.status === "failed"` with `baseline.status === "waiting"` returns `{ outcome: "wait", waitingFor }`.
2. **Unmatched failure sent back once with unmatched test names**:
   - Baseline passed -> `outcome: "reject"`, `correction: { failure: { agent, actionId, finalSha, policyDigest, log }, baselineFailed: false }`, `outstanding` names the candidate failure summary and `Frozen baseline <sha> passed.` (plus baseline log when present).
   - Baseline failed with a different signature (e.g., approved has shared failures plus an extra test and a duplicate shared test) -> `outcome: "reject"`, `correction.baselineFailed === true`, `outstanding` includes `Frozen baseline <sha> did not establish the same failure: ...` and `Unmatched failures on the approved commit:\nFAIL  extra\nFAIL  first`.
   - Also covers mismatch reasons when `baseline.modified === true`, `baseline.results.length !== approved.results.length`, or `approved.signature === null`.
3. **Repeated failure on the same final commit, action, agent, and policy pauses with logs from both attempts**:
   - Passing `previousFailure` matching `{ agent, actionId, finalSha, policyDigest, log: previousLog }` returns `{ outcome: "pause", outstanding: [summary], finalRetry }` with `finalRetry.candidateLog`, `finalRetry.baselineLog`, `finalRetry.baselineExcerpt`, and `finalRetry.repeated: { previousLog, baselineResult }`.
4. **Shared failure with starting commit pauses on the first attempt**:
   - `approved` and `baseline` both fail at the same command count with matching non-null `signature` and neither `modified`, with `previousFailure: undefined` -> `{ outcome: "pause", outstanding: [summary], finalRetry }` containing `candidateExcerpt`, `candidateLog`, `baselineExcerpt`, `baselineLog`, and `repeated: undefined`.
5. **Different final commit, action, policy, or agent does not count as a repeat**:
   - Parameterized test (`it.each`) varying `finalSha`, `actionId`, `policyDigest`, and `agent` on `previousFailure` -> each returns `outcome: "reject"` (not `"pause"`) with a fresh `correction.failure`.
6. **Tracked-file modification, check added by the issue, and missing starting commit keep their current results** (both first-time rejection and repeat pause):
   - `approved.modified === true`: first time -> `outcome: "reject"`, `outstanding[1]` is `"The command or its probes modified tracked inputs."`, `correction.baselineFailed === false`; with matching `previousFailure` -> `outcome: "pause"` with `repeated.baselineResult === "The command or its probes modified tracked inputs."`, `baselineLog: undefined`, `baselineExcerpt: undefined`.
   - `approved.results.length > selectedCommandCount`: first time -> `outcome: "reject"`, `outstanding[1]` is `` `Check ${name} was added by this issue and does not apply to the frozen baseline.` ``, `correction.baselineFailed === false`; with matching `previousFailure` -> `outcome: "pause"` with that same `repeated.baselineResult`.
   - `baseline: { status: "missing" }` (and omitted `baseline`): first time -> `outcome: "reject"`, `outstanding[1]` is `` `Frozen baseline ${baselineSha} is unavailable for comparison.` ``, `correction.baselineFailed === false`; with matching `previousFailure` -> `outcome: "pause"` with that same `repeated.baselineResult`.

### 2. Real-repository integration tests (minimal rounds, default 15-second timeout)
1. **Shortened existing test (3 rounds instead of 5, no `30_000` timeout)**:
   - Uses `finalGate(processRunner)` (with `withOlderSignal = false`).
   - Round 1: initial submission fails with extra failures -> reissues action with unmatched tests, saves `finalFailure`, leaves `paused: false`, logs `"starting commit also failed"` and not `"no owner action needed"`.
   - Round 2: resubmits same `finalSha` -> fails again -> pauses with `finalRetry.repeated` containing `previousLog`; `renderIssueReport(start, paused)` includes `"failed again"`, `"coord resume"`, `previousLog`, `candidateLog`, and `baselineLog`; `verify-result` journal count remains 1; `action.md` is unchanged; `publish` and `open` are not called.
   - Round 3: creates newer cleanup commit (`repaired = gate.cleanup(); replacement = gate.submit(repaired)`), clears pause via `setOwnerPause(paths, false)`, ticks -> passes -> clears `finalRetry` and `finalFailure`, accepts `R7.finalize` at `{ submissionSha: replacement, productPin: repaired }`, calls `publish` once with `(repaired, "issue-1/codex-final")`, and calls `open` once.
2. **Stale resume markers test (2 rounds, default 15-second timeout)**:
   - Uses `finalGate(processRunner, true)` so the repo has real ancestry `older` -> `finalSha` -> `submissionSha`.
   - Seeds `cursors` directly into the resumed repeated-failure state (`paused: false`, `agents.codex.submissionSha = submissionSha`, matching `finalFailure` and `finalRetry` using `effectiveCheckDigest(start, start.checks)`).
   - Tick 1 (`marker = "0".repeat(40)`): `replacementFinalization` ignores the unknown commit ID and rechecks `[finalSha, start.baselineSha]`; stays paused with `finalRetry.submissionSha === submissionSha` and unchanged `finalFailure`; no `publish` or `open`.
   - Tick 2 (`marker = gate.older!`, after `setOwnerPause(paths, false)`): `replacementFinalization` rejects the older signal via commit ancestry and rechecks `[finalSha, start.baselineSha]`; stays paused with `finalRetry.submissionSha === submissionSha` and unchanged `finalFailure`; no `publish` or `open`.

### Validation commands during implementation
- Run the changed test file in full:
  - `pnpm vitest run --config vitest.config.ts test/runLoop.verification.test.ts`
- Run typecheck and lint on the edited files:
  - `pnpm typecheck`
  - `pnpm lint`
- Measure the exact count of Git processes started by the shortened test (e.g., with a one-off non-committed wrapper/counter around `git` for that single `-t` test run) and record the measured count compared against 286 in the implementation commit message / PR notes so acceptance criterion #3 is satisfied.
- Do not run the full `pnpm check` suite manually during implementation (the coordinator runs configured final checks, including `pnpm check`, at the approved pin, which verifies `< 10s` under full-suite load).

## Alternatives Rejected

1. **Creating a new module (e.g., `src/finalCheckDecision.ts`) and a new test file**:
   - Rejected because `unmatchedFailures`, `FinalCheckCorrection`, `FinalCheckObservation`, and `verifyFinalizationChecks` already live together in `src/runLoop.ts`, and all finalization-gate tests live in `test/runLoop.verification.test.ts`. Adding new files adds indirection without architectural benefit.
2. **Having `decideFinalizationCheck` take and return `EvidenceObservation` / `FinalCheckObservation` directly**:
   - Rejected because binding the pure function to `EvidenceObservation` drags unrelated evidence fields into every unit test and conflates coordinator observation mutation with the check decision itself. Returning a focused discriminated union (`accept` | `wait` | `reject` | `pause`) directly matches the issue specification and keeps `this.log` strictly outside the pure function.
3. **Testing unknown commit ID / older signal without Git by mocking `BareMirror.isAncestor`**:
   - Rejected because Issue #358 explicitly requires keeping the stale-marker ancestry check on a real repository (`replacementFinalization` uses real Git commit ancestry and evidence evaluation). Seeding the already-paused state on `finalGate(..., true)` satisfies that requirement in only 2 rounds instead of running 2 extra failing setup rounds first.
4. **Keeping all 5 rounds in a single test and trying to optimize `BareMirror` or `runVerification`**:
   - Rejected because the issue explicitly asks to split the pure decision out, test it without Git, and shorten the integration test to the single 3-round story rather than changing mirror/worktree architecture.

## Risks and Mitigations

- **Risk: Accidental drift in message strings, `finalRetry` optional fields, or `[ACTION]` logging behavior.**
  - *Mitigation*: Move the exact logic from `verifyFinalizationChecks` lines 3622–3664 verbatim into `decideFinalizationCheck`, preserving the exact order of checks (`approved.modified` -> `approved.results.length > selectedCommandCount` -> missing baseline -> baseline waiting -> baseline passed -> baseline mismatch -> shared pause), keeping `this.log("[ACTION] ...")` strictly on `outcome === "reject"`, and verifying existing `test/runLoop.verification.test.ts` cases alongside the new unit tests.
- **Risk: Baseline checks or `mirror.commitExists` running when they previously did not (e.g., when `approved.modified` or check was added by the issue).**
  - *Mitigation*: Keep the guard `if (checked.status === "failed" && !checked.modified && checked.results.length <= selected.commands.length)` in `verifyFinalizationChecks` before calling `this.mirror.commitExists` or baseline `runGateVerification`. Existing test `"adopts checks and retries saving before publication"` also asserts `baseline-check` count is 0 for added checks.
- **Risk: Seeded `finalRetry` in the 2-round stale-resume test gets stripped by `mutateCursorsState` (`currentFinalRetry`).**
  - *Mitigation*: In the test setup, set `cursors.agents.codex.submissionSha = submissionSha` (matching `finalRetry.submissionSha`), `issueCursor.stepId = "R7.finalize"`, and compute `policyDigest` via `effectiveCheckDigest(start, start.checks)` so `currentFinalRetry` and `verifyFinalizationChecks` accept the seeded retry state identically to a naturally paused run.
- **Risk: Either real-repository test still exceeds 10 seconds under full `pnpm check` parallel load.**
  - *Mitigation*: Splitting the 5-round (9 worktrees) test into a 3-round (5 worktrees) story and a 2-round (4 worktrees) stale-resume test cuts per-test Git process count roughly in half (well below 10s under load, with margin below the 15s default timeout). Measuring the Git process count of the shortened test verifies the reduction concretely.

## Conclusion

Extracting `decideFinalizationCheck` as a pure, exported function in `src/runLoop.ts` separates the final-check decision from Git worktree and logging side effects while preserving coordinator behavior and messages unchanged. Direct unit tests in `test/runLoop.verification.test.ts` cover every decision branch without Git, while shortening the existing integration test to 3 rounds (without its 30-second timeout) and testing stale resume markers in a seeded 2-round real-repository test retains full ancestry and publication coverage at a fraction of the Git process cost.
