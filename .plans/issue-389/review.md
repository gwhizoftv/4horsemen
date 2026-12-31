# Plan Review — Issue #389

Reviewed bound plans:
- Codex: `f26611ef0d97868647103c912f681e36b63af69b` (`.plans/issue-389/plan.md`)
- Claude: `35888f18a5e07fac60e28adf2a63f82c3f3381b0` (`.plans/issue-389/plan.md`)
- Antigravity: `a6ebf3fb9bdbb4b730c6c1167add3a0747b28581` (`.plans/issue-389/plan.md`)

## Findings

### Codex (`f26611ef0d97868647103c912f681e36b63af69b`)

1. **Plan claim (`Exact File List`, `Reuse and Scope` #1, #3, #5)**: Enforces the new `R6.ballot` full-verification gate unconditionally across all consensus runs ("Scope the gate to consensus reviews in either hook mode. Treat absent or mismatched evidence as pending for a new decision") while listing only `test/runLoop.verification.test.ts` and `test/machine.test.ts` in the file map.
   - **Rule**: Either a new workflow barrier must be frozen in `start.json` for new issues (preserving pre-upgrade runs and existing fixtures, matching `finalReviewer` and `verification`), or every existing test that enters `R6.ballot` with configured `checks` must be in the approved file map and updated.
   - **Failure**: Following the plan as written breaks `test/runLoop.decisions.test.ts` (`agreedFixture` seeds `R6.ballot` round 1 with `start.checks` non-empty and a stub mirror that cannot materialize worktrees), `test/runLoop.workflow.test.ts` (seeds `R6.ballot` round 1 with fake `revisionPin` `"e".repeat(40)` and an active `ownerQuestion`), and `test/integration.test.ts` (asserts `checkArgv` ran once at `R7.finalize`), none of which are in the file map. It also stalls upgraded in-flight issues mid-`R6.ballot`.
   - **Smallest correction**: Freeze a start-state flag in `src/cli.ts` (no read-time default), or add the three affected test files to the file map and skip verification while `ownerQuestion` is active.

2. **Plan claim (`Reuse and Scope` #3)**: Runs `runGateVerification` synchronously inside `runTick()` "Before processing their completions... Persist terminal results under the cursor revision check."
   - **Rule**: Full verification running concurrently with code review must not block pending reviewer deliveries or discard a completed multi-minute check run when a benign concurrent update (such as `/steer` or a ready receipt) advances `stateRevision`.
   - **Failure**: Right after `R6.revise` advances to `R6.ballot`, `maybeLifecycleNudge` frequently defers delivery for agents still finishing their prior turn. Running `runGateVerification` synchronously before the agent loop on the next tick blocks delivering `R6.ballot` to those reviewers for the entire duration of `pnpm check`, eliminating concurrency. Additionally, `runGateVerification` checkpoints via `this.authority(cursors)` (which fails on any `stateRevision` increment), so any `/steer` or concurrent cursor write during `pnpm check` throws `StateConflictError` and discards an uncached run.
   - **Smallest correction**: Do not block the agent delivery loop before verification (either wait for all `nudge`/`both` deliveries to complete or run verification non-blockingly), fence only on semantic authority (abandoned/completed/paused/pin-change), and commit results with `mutateCursorsState`.

3. **Plan claim (`Reuse and Scope` #3)**: "Use candidate-phase measurement with a distinct selected-review journal event and the final policy digest."
   - **Rule**: Missing executables (`ENOENT`) during full review verification must record a structured failure rather than throwing out of `runTick()`, and analytics must not attribute full-suite review verification runs to `byTrigger.candidate`.
   - **Failure**: `src/verificationRunner.ts:535` only converts `ENOENT` into exit code `127` when `input.phase === "finalization"`, rethrowing on `"candidate"` and aborting the tick; and `src/analytics.ts:547` classifies `phase === "candidate"` under `byTrigger.candidate` instead of `byTrigger.final`.
   - **Smallest correction**: Add `"review"` to `RunVerificationInput["phase"]` and `verificationMeasurementSchema`'s `phase` enum, handle `ENOENT` for `"review"` as in `"finalization"`, and reject hook-forged `"review"` records in `createVerificationIngestor`.

4. **Plan claim (`Reuse and Scope` #4 vs #5)**: "Reissue premature approvals on failure with the details before the cap" alongside "Failure forces the existing next R6.revise round even if votes approve."
   - **Rule**: Once `acceptResponse` accepts a `R6.ballot` response, it clears `cursor.actionId = null` and retires the order; `reissue` (`src/runLoop.ts:3204`) is a no-op when `actionId === null`, and a state machine cannot both reissue accepted approvals and advance directly to `R6.revise` round `r + 1`.
   - **Failure**: Attempting to reissue already-accepted approvals either silently no-ops or mutates sealed `acceptedResponses` / published ballot batches, contradicting step 5's direct transition to `R6.revise` round `r + 1`.
   - **Smallest correction**: Leave accepted ballots immutable; on verification failure below the cap, advance directly to `R6.revise` round `r + 1` carrying the structured failure evidence, while voters who have not yet submitted read the terminal result from the deterministic runtime JSON path.

5. **Plan claim (`Reuse and Scope` #2)**: Factors final-gate selection using "authorized amendments via `amendedChecks` and `effectiveCheckDigest`."
   - **Rule**: Review verification and `verifyFinalizationChecks` must compute the same `commands` and `policyDigest` for receipts to match at `R7.finalize`.
   - **Failure**: `cursors.checkAmendments` is only populated by `prepareCheckAmendment` at `R7.finalize` (`src/runLoop.ts:3685`), so reading `cursors.checkAmendments` during `R6.ballot` finds nothing even when `R4.implement` or `R6.revise` included a `checkProposal`. Review verification then skips the proposed check and writes receipts under a different `policyDigest` than `R7.finalize`, missing the cache.
   - **Smallest correction**: Extract read-only pending `checkProposal` resolution from `prepareCheckAmendment` so both phases share identical `additions`, `commands`, and `policyDigest`, or explicitly scope proposed checks out of review reuse.

### Claude (`35888f18a5e07fac60e28adf2a63f82c3f3381b0`)

1. **Plan claim (`What changes in each source file` #2 and #4)**: Delivers `R6.ballot` orders before `verifyFullChecks` runs, publishes no structured verification evidence JSON file alongside review inputs (rendering only inline lines in `candidateResultsSection`), and never updates the current `R6.ballot` round's review inputs after verification settles.
   - **Rule**: Issue #389 Section 4 requires coord to publish structured verification evidence JSON (`issue`, `productPin`, `command`, `status`, `exitCode`, `receiptId`, `logPath`) alongside the review inputs and supply failure details to both the reviewer and the implementation agent so the reviewer can evaluate reported failures and request corrections.
   - **Failure**: During `R6.ballot` round 1, reviewers receive neither a structured verification JSON artifact nor any failure details from coord even when `pnpm check` fails while they are reviewing; only `R6.revise` round 2 and `R6.ballot` round 2 see round 1's failure text.
   - **Smallest correction**: Write a deterministic structured JSON evidence file under `paths.issueInputsRoot` (pending/running at delivery, atomically updated on settlement) and cite its path in `action.md` before delivery so reviewers can read it without changing `actionDigest`.

2. **Plan claim (`What changes in each source file` #2, `Risks and Mitigations`)**: Runs `verifyFullChecks` synchronously inside `runTick()` after the decision loop and saves the result with `this.mutate(cursors, ...)`.
   - **Rule**: A multi-minute verification run overlapping with code review must not discard its completed result on an unrelated `stateRevision` increment (such as `/steer` or a lifecycle update) and must not starve reviewer watchdogs/reminders for the duration of the suite.
   - **Failure**: `runGateVerification` checkpoints with `this.authority(cursors)` and `this.mutate` requires `current.stateRevision === cursors.stateRevision`. Any concurrent owner command (`/steer`, pause/resume) during `pnpm check` triggers `StateConflictError` and throws away the completed verification run; meanwhile, blocking `runTick()` suspends `watchOwedWork`, `observeResources`, and owner reminders for all reviewers until `pnpm check` exits.
   - **Smallest correction**: Execute review verification non-blockingly (or at minimum fence on semantic authority rather than `stateRevision` and persist via `mutateCursorsState`).

3. **Plan claim (`What changes in each source file` #1 and #2)**: Overloads `acceptedSubmission.checkResults`, `policyDigest`, and a new `checkFailure` field to represent pending, passed, failed, and shared-baseline-failed full checks.
   - **Rule**: Persisted verification state must separate candidate-subset results from full-suite review results, and recovery from a shared baseline failure must clear `checkFailure` when a retry passes.
   - **Failure**: In `coordinator` mode, `verifyCandidateChecks` already writes candidate-subset results into `accepted.checkResults` on `R6.revise`, which this plan overwrites in place. Worse, after a shared baseline failure records `checkFailure` without `policyDigest`, a subsequent passing run after `coord resume` that patches `policyDigest` and `checkResults` without explicitly deleting `checkFailure` causes `decide()` to see both `policyDigest` and `checkFailure` and reject a passing revision to `R6.revise` round `r + 1`.
   - **Smallest correction**: Keep review verification in its own typed record (or explicitly clear `checkFailure: undefined` on pass and preserve candidate results separately).

4. **Plan claim (`Summary`, `What changes in each source file` #2)**: Runs `verifyFullChecks` synchronously before accepting `R6.final-fix`, and skips `R6.ballot` full checks at `maxRevisionRounds` and during `R6.final-review`.
   - **Rule**: Subsequent revisions and `R6.final-review` targets must verify the product before advancing to `R7.finalize`, and overlap review with verification where a subsequent revision/fix round exists.
   - **Failure**: Because `R6.final-fix` runs `pnpm check` before acceptance, `R6.final-review` rounds 2-3 cannot overlap with testing. Furthermore, an upgraded issue already in `R6.ballot` round 3 (after `R6.revise` round 3 was accepted) or in `R6.final-review` round 1 bypasses the `round < maxRevisionRounds` check and reaches `R7.finalize` without review-phase verification.
   - **Smallest correction**: Also verify `R6.final-review` targets concurrently when no matching pass exists (reusing `R6.ballot`'s pass on unchanged `consensusPin`) while keeping pre-acceptance verification for terminal rounds (`R6.revise` round 3 and `R6.final-fix` round 3).

### Antigravity (`a6ebf3fb9bdbb4b730c6c1167add3a0747b28581`)

1. **Plan claim (`Exact File List` — `src/machine.ts`, `src/runLoop.ts`)**: Handles `R6.ballot` round 3 (`maxRevisionRounds`) verification failure via `owner-action-required` (`kind: "verification-failed"`, `allowedAnswers: ["retry", "abandon"]`), and only runs concurrent verification during `R6.final-review` (not before accepting `R6.final-fix` round 3).
   - **Rule**: A genuine product/test failure on the final allowed revision (`R6.revise` round 3) or final allowed fix (`R6.final-fix` round 3, which has no `R6.final-review` round 4) must still give the author an in-workflow path to repair product code before `R7.finalize`.
   - **Failure**: At `R6.ballot` round 3, `retry` only re-runs checks on the same broken commit, leaving no way to fix a real bug except abandoning; similarly, a bug introduced in `R6.final-fix` round 3 skips review verification and fails at `R7.finalize`, where product edits are prohibited.
   - **Smallest correction**: Run full verification before accepting terminal product submissions that have no subsequent revision round (`R6.revise` round 3 and `R6.final-fix` round 3 or when final review is skipped) so failures reissue that action in place while keeping rounds `< max` concurrent with review.

2. **Plan claim (`Exact File List` — `src/runLoop.ts`)**: Runs review verification without comparing failures against `start.baselineSha`.
   - **Rule**: A failure that reproduces identically on `start.baselineSha` (such as a broken environment or pre-existing baseline failure, as handled by `decideFinalizationChecks`) must pause for owner repair rather than burning an agent's revision rounds.
   - **Failure**: If a tool is missing or the frozen baseline already fails identically, `a6ebf3fb` records `status: "failed"` on `R6.ballot` round 1 and consumes revision rounds 2 and 3 asking the author to fix a problem that is not caused by their diff.
   - **Smallest correction**: Reuse `runVerification`'s `execution: "baseline"` comparison and `skippedBaselineReason` / signature matching from `decideFinalizationChecks` on review-verification failure, pausing for owner repair on a matched baseline failure without advancing a revision round.

3. **Plan claim (`Exact File List` — `src/verificationRunner.ts`)**: Extends `RunVerificationInput["phase"]` to include `"review"` without updating the `ENOENT` launch-error guard in `src/verificationRunner.ts:535`.
   - **Rule**: Missing executables (`ENOENT`) during review verification must produce a structured exit-127 `RunVerificationResult` (enabling diagnostics and baseline comparison) rather than throwing an unhandled launch error.
   - **Failure**: `src/verificationRunner.ts:535` checks `input.phase === "finalization" && launch?.code === "ENOENT"`; with `phase: "review"`, a missing executable throws out of `runVerification` into the catch block, losing normal failure diagnostics and baseline matching.
   - **Smallest correction**: Update `src/verificationRunner.ts:535` to `if ((input.phase === "finalization" || input.phase === "review") && launch?.code === "ENOENT" ...)`.

## Conclusion

All three plans stay within issue #389's scope, create no new repository files, and reuse the existing `verificationRunner.ts`, `verificationReceipts.ts`, and `changeClassification.ts` machinery rather than replacing it.

- **Antigravity (`a6ebf3fb9bdbb4b730c6c1167add3a0747b28581`)** best satisfies true concurrency (non-blocking execution with semantic authority checkpointing), structured JSON evidence publication under `paths.issueInputsRoot` without mutating `actionDigest`, check-proposal digest parity with `R7.finalize`, upgrade safety via frozen `start.json`, and `R6.final-review` isolation; it needs three targeted corrections before implementation (pre-acceptance verification on terminal round-3 `R6.revise` / `R6.final-fix`, baseline-failure comparison to avoid burning revision rounds on shared baseline failures, and `phase === "review"` `ENOENT` handling in `src/verificationRunner.ts:535`).
- **Claude (`35888f18a5e07fac60e28adf2a63f82c3f3381b0`)** cleanly solves terminal-round reissuing and shared-baseline pausing with minimal schema additions, but omits the structured JSON evidence artifact required by Section 4, leaves `R6.ballot` round-1 reviewers without verification evidence, and blocks `runTick()` with revision-pinned `this.mutate` that discards completed runs on concurrent state changes.
- **Codex (`f26611ef0d97868647103c912f681e36b63af69b`)** is compact and includes a runtime JSON evidence snapshot, but omits three affected test files without a frozen start flag, blocks deferred review deliveries by running synchronously before the agent loop, misuses `phase: "candidate"`, and contradicts itself on reissuing accepted approvals.
