# Issue 358 — Decide final check outcomes without Git

## Exact File List to be changed or deleted

- `src/runLoop.ts` — Extract the decision and the shared comparison eligibility rule from `verifyFinalizationChecks`. Keep execution, logging and persistence in the coordinator.
- `test/runLoop.verification.test.ts` — Add direct decision cases and stub verification results only in the three-tick publication test and two-tick stale-marker test. Keep both on real commit histories and remove the publication test's 30-second override.

No deletions.

## Exact file list to be created

None. Both the decision's supporting types and the relevant fixtures already have homes.

## Reuse and Scope

Export one synchronous `decideFinalizationChecks` function alongside the existing helpers in the run loop. Give it plain data only. Use the satisfied `EvidenceObservation` with its validated product pin, the issue session and baseline from `StartState`, the agent and action ID from `InternalOrder`, the consensus SHA, effective policy digest, count of originally selected commands, approved `RunVerificationResult`, optional baseline result and optional `CursorsState["finalFailure"]`. Pass only the fields needed. Return the existing `FinalCheckObservation` so `runTick` can continue consuming it unchanged. This function must have no logger, I/O, clock, state mutation or runner callbacks.

1. Leave the initial guards, consensus and cleanup validation, frozen range classification, amendments, policy calculation and full retry authorization in `verifyFinalizationChecks`. Keep the fresh execution on a pinned retry. Use a small private pure helper on `FailedCheck` and the original command count to identify a skipped comparison and give its current reason. Modified tracked inputs take precedence over an issue-added check, identified by more results than originally selected commands. Reuse that same helper for scheduling and for the decision's diagnostic.
2. Only for a comparable failure, query `mirror.commitExists` and, if present, run the baseline through `runGateVerification` with the same selection, effective digest, prefix through the failed command, approved environment and baseline execution mode. Absent baseline data for a comparable failure means the commit was unavailable. Keep the existing awaits, authority checks and error propagation. Pass the results to the decision.
3. A pass preserves the observation with check results and digest. Waiting on either run uses `waitingObservation` without a correction or owner pause. A failed, unmodified baseline with equal result count and matching nonempty signature yields the existing shared-failure `finalRetry` even if a previous correction exists. Preserve both excerpts and failed-command log paths.
4. For all other failures, keep the existing summary, optional note and baseline reason strings verbatim. A previous failure matches **only** on agent, action ID, final product SHA and effective policy digest. A match returns retry with the current submission, all authorization fields, command, current log and excerpt, available baseline log and excerpt, and `repeated` containing the previous log and baseline reason. A new signal SHA for the same product does not reset this comparison. Otherwise return rejected with `FinalCheckCorrection`, the saved failure identity and log, and `baselineFailed` true only for an actual failing baseline. Keep the baseline detail and call `unmatchedFailures` for a failed comparison, preserving duplicate counts, ordering and truncation.
5. Log the existing joined `[ACTION]` message in the caller only for a correction. Leave `reissue`, pause handling, `replacementFinalization`, cursor retirement, reports and publication unchanged. No changes to the check runner, messages, state schema, suite settings, parallelism or unrelated tests.

Reuse the file's `report`, `diff` and `failureDiagnostics` to build small typed results with distinct logs. For the two Git tests reuse `finalGate`, `gateFixture("local")`, `fixture`, `seedPendingPublication`, `BareMirror`, `submit`, `cleanup`, `tick`, `setOwnerPause` and the existing publication spies. Expose the fixture's consensus SHA for constructing the paused state.

In just those tests, use a scoped `vi.spyOn` on the verification runner module's `runVerification`, restored in cleanup even on failure. Choose the result by requested pin and record each pin and execution mode. Fail on unexpected pins. Keep `runGateVerification` real so the test observes which verification requests the coordinator actually makes. This removes the worktrees and tracked-file scans for the five synthetic checks in the publication test and four in the resume test. Adjacent diagnostic and missing-tool tests still exercise real runner worktrees. Keep the local history, evidence fetch, reachability, ancestry, cleanup checks, persisted cursors and coordinator transitions real. No new dependencies or production injection points.

## Tests

All cases belong in `test/runLoop.verification.test.ts`. Start with direct tests against the new export, which is absent at the baseline. The current routing is the expected behavior.

**In memory.** Use literals and `actionIdFor`, without calling a filesystem fixture or constructing a coordinator.

- Feed a common failure plus an extra test and an extra occurrence of a common test against the smaller baseline report. Assert the ordered unmatched titles, exact summary with note, baseline detail, warning flag and saved correction. Feed the saved record back with a different signal for the same final commit and a new log. Assert a pause with the previous, current and baseline logs and only the summary outstanding. Vary final SHA, action, policy and agent independently in a table and expect a fresh correction each time.
- Cover success with a saved failure, waiting on either side, and a shared failure on the first try and with a saved failure. Assert results and digest on success, no pause payload on waiting and no repeated marker on shared failure. Include the negative boundaries of a modified baseline, unequal result counts and absent signatures.
- Table-test a passing baseline, approved tracked modifications, an added check and a missing baseline. Assert the exact reasons and optional log fields, no failed-baseline warning, and the repeated pause path when the key matches. Include the modified-and-added precedence case.

**Real commits.** Keep one repository fixture per independent story and the default 15-second limit throughout.

- In the existing “corrects extra failures once” test, omit the older signal setup. Run one tick for the correction, resubmit the same final pin under a distinct signal and run one tick for the pause. Keep the action text, owner warning, single correction journal entry, unchanged action, `renderIssueReport` log and resume assertions, and no early publication. Submit a passing cleanup that descends from the paused signal, resume and run the third tick. Expect two requests for the original product, each immediately followed by a baseline comparison in baseline mode, then one for the new cleanup alone. Assert both saved records cleared, replacement signal and product accepted, one branch publication of that product and exactly one PR open.
- Move the stale-marker loop to one focused test using `finalGate(undefined, true)`. Seed the paused repeat once using the actual session, consensus, baseline, action, final and submission SHAs and `effectiveCheckDigest(start, start.checks)` for this unamended product gate. Use the decision's correction and repeated retry payloads with `replaceCursor` (verifying with the paused submission), `setPaused` and `writeCursorsState`. No setup ticks. For the unknown 40-zero ID and then the reachable older signal for a distinct earlier cleanup, write the marker, resume and take one tick each. Verify the respective unreachable and non-descendant diagnostics, the paused product checked fresh followed by its baseline, the same paused submission and saved failure retained, and no reissue, push or PR. This exercises both fallback paths through the real coordinator even if a faulty implementation merely leaves the cursor unchanged.

**Verification and reporting.** During implementation run `pnpm exec vitest run --config vitest.config.ts test/runLoop.verification.test.ts` in full and `pnpm typecheck`. For an isolated count, retain the unique story title prefix and run `pnpm exec env GIT_TRACE2_EVENT="$trace" vitest run --config vitest.config.ts test/runLoop.verification.test.ts -t 'corrects extra failures once'` with a fresh absolute temporary trace path. Confirm one matching test ran. Count distinct Git session IDs with a start event, including child processes and fixture setup. Measure the separate resume test independently to make the total cost visible. Keep traces out of Git.

Supply the publisher with the measured Git process count for the three-tick test alongside the original 286. At publication, verify that both counts appear in the issue PR body. The generated description does not include implementation commit messages.

Use the coordinator's normal untraced full `pnpm check` results to check that each affected test finishes in under 10 seconds under normal parallel load. Report missing timings as unverified. Isolated timings alone cannot establish that target. Do not add a timing assertion or change the generated PR template for one issue.

## Alternatives Rejected

Raising the timeout or reducing concurrency leaves the repeated Git work in place. Splitting the five rounds while still creating a worktree for every synthetic check shifts that cost between tests. Mocking ancestry or asserting only the replacement helper's return value would miss a coordinator that ignores the stale marker but never rechecks the paused commit.

## Risks and Mitigations

The retry status serves both transient waits and owner pauses. Assert the presence or absence of the retry payload and correction separately. Deriving saved state from the real fixture and checking the fresh runner calls prevents a stale authorization rejection from masquerading as a successful replay. Keep the mock local and fail on unexpected pins. If loaded timings miss the target, use the trace to identify remaining fixture work and reduce it within these tests while retaining real commit checks.

## Conclusion

The coordinator keeps its existing verification order and user-visible outcomes. The decision becomes testable without Git, and the real histories cover the three publication transitions and the two distinct resume attempts without repeating setup rounds.

## Review Dispositions

Both ballots at `b284d20af579d4ed35ca6dc83cc7df80dc11ad2f` selected the Codex plan at `62a00fd7921a77c7a3a58bba8e0f32dce35bed2c`. Both lists of required changes were empty. No change IDs were supplied.

- **Antigravity review `02a3e205f2e774ed0b76b173b99f3184ad1a99d2`** approved this plan without findings. The design retains the pure decision and shared skip rule. The tests retain direct coverage plus the real ancestry and publication checks.
- **Codex review `cf0f85501fca2b93e79c9fe3f22b4efddf01138c`** requested no changes to the selected plan. Its three findings concerned the alternate plan. This revision incorporates all three safeguards.
  1. The file lists authorize only the run loop and its existing verification test. Validate the extracted paths against those two entries.
  2. The scoped runner spy in Reuse and Scope lets the tests check the request sequence and fresh retries. The verification steps require individual full-run timings for the 10-second target.
  3. The reporting step calls for checking the measured comparison in the published PR body. The generic PR formatter stays unchanged.
