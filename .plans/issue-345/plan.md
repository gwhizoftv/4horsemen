# Issue 345 — Compare the failing tests and stop repeated final corrections

## Exact File List to be changed or deleted

- `src/verificationRunner.ts` — derive the signature and excerpt from the same Vitest report. Retain the structured failures in memory for comparison.
- `src/runLoop.ts` — highlight the approved commit's additional failures, distinguish a first correction from a repeat and save the rejection when reissuing.
- `src/state.ts` — persist one optional final check rejection and distinguish repeated submissions from shared failures in the pending retry.
- `src/steps.ts` — carry optional final check rejection data on `EvidenceObservation` and the reissue variant of `MachineDecision`.
- `src/machine.ts` — forward that data only when present on a rejected observation.
- `src/issueReport.ts` — describe the pause, logs and recovery accurately in both progress and status.
- `test/runLoop.verification.test.ts` — extend the existing final verification fixtures.

No deletions.

## Exact file list to be created

None. The runner, final gate, state transition, report and tests already exist. No new dependency or runtime file is needed.

## Reuse and Scope

### Compare the selected report

Today `failureDiagnostics` already uses `failedTestGroups` to choose display lines, while its signature includes unrelated diagnostics from both streams. Extend `FailedTestGroup` and the same parser. Keep ANSI and worktree cleanup, the last usable report on stderr with stdout fallback, adjacent failed suites and tests, grouped titles, numbered dividers and the existing protection against incomplete trailing reports and quoted FAIL lines.

Collect the full message and assertion details for each group, including multiline expected, received, actual and diff values. Preserve significant whitespace and blank diff lines before display trimming. Stop at a real stack frame, report boundary, runner footer or end of stream. Exclude stack paths, source line numbers, timing summaries, wrapper output and unrelated diagnostics outside the selected report. Keep test names and asserted values literal, including numbers and hash-like strings. Ignore changing fixture IDs, log names and temporary paths by excluding their surrounding noise, without scrubbing arbitrary tokens from assertions. Normalize elapsed time only in recognizable runner timing text.

Build a tagged signature from the exit code and sorted, untruncated tuples of report kind, full file and test title, message and ordered assertion details. Associate a shared error with every title and preserve multiplicity. This tolerates reordered groups and distinguishes identical messages attached to different tests. Use the existing generic signature and fallback excerpt when there is no usable Vitest report, including null for insufficient evidence. Keep the raw logs and first-attempt outcome intact.

Factor the existing bounded excerpt selection into a helper in the runner. Keep stream labels, grouped messages, timeout priority and the eight-line and per-line limits. For differing reports at the same check, subtract matching tuples with counts and show unmatched approved titles first, even within a grouped error or beyond the usual cutoff. Use this excerpt in the logged summary and correction task. Keep full comparison data local to the failed `RunVerificationResult`.

### Route the failure once

Keep `verifyFinalizationChecks`, `verifyFinalization`, `effectiveCheckDigest` and the existing baseline command prefix and environment. A clean comparison at the same command position with equal non-null signatures still goes directly to the owner. A different, inconclusive or passing baseline gets the ordinary first correction. Preserve the existing reasons for skipping comparison on modified inputs, issue-added checks and unavailable baselines. Use neutral correction wording for finalization so a failing baseline never elicits “no owner action needed”. Leave other steps' messages alone.

Reuse the binding fields of `finalRetry` for a strict optional last rejection in `cursorsStateSchema`. Key it by issue session, agent, action ID, submission SHA, final SHA, consensus SHA, baseline SHA and effective policy digest. Keep the previous approved command and log. Only a failed final gate that actually goes back for correction supplies this record. Pass it through `decide` and `applyDecisions` to `reissue` so the same revision-checked mutation that calls `replaceCursor` and clears the submitted SHA saves it.

Keep this history separate from `finalRetry`, which triggers automatic verification without a new marker. In `mutateCursorsState` retain the history while the same agent and finalization action remain active, including the null submission SHA between attempts. Prune it on retirement or acceptance. At comparison time require the complete binding to match. A new rejection replaces the prior one.

Verify a resubmission normally. On another actual gate failure for that binding, pause even if the diagnostic or failing command changed. Route every would-be second correction through the existing `runTick` pause branch, including when comparison was skipped. A shared match can still use the shared pause. Waiting, invalid evidence, launch exceptions and diagnostic retries never count as a correction. Keep candidate gates unchanged.

Extend the existing retry schema with a distinct repeated-failure variant, retaining the old shared record shape. Save the current approved excerpt and log, previous approved log, actual baseline outcome, and baseline command, excerpt and log when available. Use `finalRetryMessage` in the live log and `renderIssueReport` to identify the repeated submission, show the labeled logs, explain a passed or skipped baseline truthfully and give the existing resume command. Reuse `setPaused`, the pause journal entry, bound submission replay and fresh verification on resume. A continuing failure stays paused. Only successful verification allows acceptance and publication.

## Tests

Extend `test/runLoop.verification.test.ts` only. Share the existing `gateFixture("local")`, `BareMirror`, `seedPendingPublication`, signal and marker setup from the shared missing-tool test for the two lifecycle cases. Real pins exercise reachability, reissue and publication. Inject `processRunner` output and reuse the banner, title, ruler and decoy builders from the diagnostic table. No live tmux, GitHub, vendor installation or nested suite.

1. Replay the human-clone commit and seven-window drag failures from #325 in opposite orders with matching assertions, changing temporary paths, fixture SHAs, log filenames, timings and passing-test stderr. Assert a first-tick manual pause, both real titles and logs in owner output, no decoys, correction, publication or PR.
2. Put an additional approved-only test with an otherwise identical assertion beyond the normal excerpt limit. Check one reissued action naming it, both logs and no misleading reassurance. Resubmit the same signal SHA to a new loop instance. Assert another check ran, a repeated-failure pause with accurate logs, unchanged attempt count and no second rewrite or publication. Resume after repair and verify fresh checks and one publication at the original pin.
3. Extend the diagnostic table with a values-only mismatch. Swap multiline received values between two otherwise identical assertions so the global diagnostic set stays constant. Expect rejection with the same titles and exit code. Reuse this setup to check a prior rejection for a different submission does not suppress the first correction.

Run `pnpm exec vitest run --config vitest.config.ts test/runLoop.verification.test.ts` in full during implementation. Retain the compiler, generic, missing executable, noisy report, timeout, raw log and adopted-check cases. Run `pnpm typecheck` for the changed result and state types.

## Alternatives Rejected

Global regex replacements can erase real assertion changes. Comparing excerpts loses failures after truncation. Attempt counts include malformed markers and other corrections, and an in-memory counter loses the first rejection on restart. Passing typed data through the existing decision avoids parsing prose or creating a parallel reissue path.

## Risks and Mitigations

An incomplete group must never prove equality from a title alone. Keep display recovery separate from signature confidence and return no match for ambiguous partial evidence. Preserve old cursor reads through optional fields and the existing shared retry shape. Keep all present authority checks, locks, receipt rules and publication guards. A pause grants no permission to skip verification.

## Conclusion

The owner sees both failing tests immediately for a shared failure. A distinct failure gets one actionable correction, then owner review if the same submission fails again. Fixing the vendor and tmux tests is outside this issue.
