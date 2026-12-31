# Plan: run the full checks while the selected implementation is reviewed (issue 389)

## Summary

**Baseline gap.** The full `checks` list first runs in `verifyFinalizationChecks`, after consensus. At that
point the author may only delete coordination files, so a product failure cannot be fixed inside the
workflow. Candidate checks do not close the gap: they run only in `coordinator` mode and are normally a subset.

**Where the gate goes.** The issue title says "first round final review", but its body requires success
"before consensus" and sends failures through "the existing revision workflow". R6.final-review starts
only after consensus, so the review that satisfies the body is the R6.ballot review of the selected
implementation's revision. The final reviewer then receives the recorded results with its order.

| Product pin | When the full checks run | On failure |
| --- | --- | --- |
| R6.revise, before the last allowed round | During R6.ballot, once its orders are out | Advance to the next R6.revise round, even if every vote approves |
| R6.revise, last allowed round | Before acceptance | Reissue the same revision action; no fourth round is needed |
| R6.final-fix | Before acceptance | Reissue the same fix action |
| R7.finalize cleanup | As today | As today; matching receipts are reused |

The last two product rows cannot overlap with a review: once that review ends, no ordinary revision is left
to repair a failure. Competing R4.implement pins never get the full run from this change.

## Exact File List to be changed or deleted

- `src/runLoop.ts`
- `src/machine.ts`
- `src/state.ts`
- `src/steps.ts`
- `src/action.ts`
- `src/issueReport.ts`
- `src/verificationRunner.ts`
- `src/verificationLog.ts`
- `docs/coord-driver.md`
- `docs/analytics.md`
- `test/machine.test.ts`
- `test/runLoop.verification.test.ts`
- `test/runLoop.decisions.test.ts`
- `test/runLoop.workflow.test.ts`
- `test/action.test.ts`
- `test/integration.test.ts`

No file is deleted.

### What changes in each source file

1. **`src/state.ts`**: add one optional field, `checkFailure` (nonempty string), to `acceptedSubmissionSchema`.
   On an R6.revise or R6.final-fix record, the existing `checkResults` and `policyDigest` hold the full run:
   - `policyDigest` without `checkFailure`: passed under that policy.
   - `policyDigest` with `checkFailure`: failed; a revision is required.
   - `checkFailure` without `policyDigest`: the baseline fails the same way; the owner must act, then it reruns.

   Keeping the result on the submission binds it to its pin. It survives restarts and disappears if a drop
   withdraws the revision.

2. **`src/runLoop.ts`**
   - Add `verifyFullChecks(start, cursors, source, pin)`. It selects commands exactly as finalization does:
     `selectVerification(range, start, "finalization", start.checks)`, then `amendedChecks` and
     `effectiveCheckDigest` with no additions. It calls `runGateVerification` with phase `review`. The same
     argv and policy digest are what make the receipt reusable at finalization.
   - On failure, run the frozen baseline as `verifyFinalizationChecks` does. Extract that baseline call and the
     same-signature comparison from `decideFinalizationChecks` into small helpers used by both callers.
   - In `runTick`, after the existing decision loop, run it when all of these hold: the step is R6.ballot; the
     round is below `maxRevisionRounds`; no consensus is recorded; checks are configured; and the revision has
     no `policyDigest`. Save the result with `mutate`. The next tick acts on it.
   - Before starting, wait until every agent that still owes a ballot and uses `nudge` or `both` delivery has
     been sent its order (`action.delivery !== "ordered"`). Otherwise the suite would delay the review it is
     meant to overlap. Pull-only agents and runs without a terminal need no wait.
   - Before accepting R6.final-fix, or R6.revise in the last round, call the same method after
     `verifyCandidateChecks`. Pass returns `checkResults` and `policyDigest`, which `accept` already stores.
     Failure returns the usual rejected observation. Skip the run if that exact pin already has a recorded pass.
   - If the baseline fails the same way, pause with `setPaused` and log the command, both logs and
     `coord resume`. For a ballot, save `checkFailure` without a digest. For an unaccepted submission, keep its
     completion marker and put the reason in the cursor's `outstanding`. Resuming runs the checks again.
   - If another coordinator holds the receipt lock (`waiting`), record nothing and try again on a later tick.
   - `candidateResultsFor` carries `checkFailure`. A ballot after round 1 also gets the previous round's failure,
     so voters can judge whether it was fixed.

3. **`src/machine.ts`**: in the R6.ballot branch, after the batch is published and below the last round:
   - No `policyDigest` on the reviser's revision: wait, whatever the votes say, so one revision receives both
     the votes and the check result.
   - An `escalate` vote still asks the owner first.
   - `checkFailure`: advance to R6.revise for the next round, exactly as a `revise` vote does.
   - Passed: today's rules, unchanged.

   The gate applies only when the configured final checks or the documentation profile's `checks` is nonempty. It is skipped
   when a consensus already exists, so republishing ballots after a late drop does not reopen it.

4. **`src/steps.ts` and `src/action.ts`**: add optional `failure` to `CandidateResults`. Extend the existing
   "Coordinator check results for the bound pins" lines with passed or failed status and the receipt ID; they
   already give the pin, command, exit code and log. Show the failure text when present. Ballot orders say that
   coord runs the full checks during the review, that voters must not run them, and that a missing result is
   not a pass.

5. **`src/verificationRunner.ts` and `src/verificationLog.ts`**: add phase `review`. A missing executable then
   becomes a recorded failure, as at finalization, instead of an exception that stops the coordinator. The phase
   also keeps these runs out of `final-check` history. As with other coordinator phases, records from agent
   hooks may not claim it.

6. **`src/issueReport.ts`**: show whether the current revision's full checks are pending, passed, failed or
   waiting for the owner, with the log path.

7. **Documentation**: describe the timing, failure routes and reuse conditions. Include a cache example for a
   single `pnpm run check` command.

## Exact file list to be created

None. Every change extends an existing module, test file or document.

## Reuse and Scope

**Reused code:** `runVerification`, `runGateVerification`, `selectVerification`, `amendedChecks`,
`effectiveCheckDigest`, `skippedBaselineReason`, `setPaused`, `accept`, `reissue`, `candidateResultsFor`,
`candidateResultsSection`, and the receipt and lock functions in `src/verificationReceipts.ts`.

**Reused tests:** `gateFixture` and `plainHistory`, `consensusResponses`, `consensusBatch` and
`implementationDerived`.

**Receipt rules stay as they are.** They already cover the issue's reuse table:

| Condition at finalization | Result |
| --- | --- |
| Product unchanged, or only coordination files removed | Reused with `cache.inputs: "tree-excluding-evidence"` |
| Product, tests or tracked dependency files changed | Different input identity; runs again |
| Policy, Node, platform, probes, declared environment or dependencies changed | Different key; runs again |
| Receipt missing, invalid, or the earlier run failed | Runs |

Reuse needs a `cache` declaration on the command, in either verification mode. This issue's own frozen config
has an uncached `pnpm run check`, so it would run during review and again at finalization until the owner adds
one. Coord cannot safely infer cache inputs. The plan documents the setting and does not edit the workspace.

**Out of scope:** receipt format, final-review rounds, consensus rules, `solo` and `reviewed` profiles, and
R4 candidate selection. Checks newly proposed by the issue still join at finalization; that changes the policy
digest, so the gate runs again there, as the issue's table requires.

## Tests

The new cases fail on the baseline because the gate does not exist.

1. **`test/machine.test.ts`**, one table at ballot round 1 with a published batch:
   - approvals and no result: wait
   - a revise vote and no result: wait
   - approvals and a pass: derive consensus
   - approvals and a failure: advance to R6.revise round 2
   - an escalation and a failure: ask the owner
2. **`test/runLoop.verification.test.ts`**, using `gateFixture`:
   - **Pass and reuse (local mode, real commits):** when the first check starts, the ballot orders already exist.
     All four checks run once and a second tick runs none. Finalization of the evidence-only cleanup runs only
     the uncached commands. Real commits are needed because the receipt identity comes from Git trees.
   - **Failure (`plainHistory`):** the result is saved, and the round 2 revision order contains the failing
     command, excerpt and log.
   - **Acceptance (table: last-round R6.revise, R6.final-fix):** a full-check failure rejects the submission.
   - **Shared baseline failure:** the issue pauses without using a revision round. After the runner is repaired
     and the issue resumes, one rerun passes.
   - **Delivery:** with one unsent ballot order the checks do not start; once it is sent they do.
3. **`test/action.test.ts`**: extend the existing results case with status, receipt and failure text.
4. **Existing fixtures:** ballot cases in `test/machine.test.ts`, `test/runLoop.decisions.test.ts`,
   `test/runLoop.workflow.test.ts` and `test/integration.test.ts` that expect consensus or another revision with
   checks configured need a recorded result, or one extra tick. Change only cases that need it. The integration
   case keeps real Git coverage of the whole path.

Each scenario runs once; the only repeats are the second tick and the resume, which are the behavior tested.

Run each changed test file in full:

```sh
pnpm exec vitest run test/machine.test.ts test/runLoop.verification.test.ts test/runLoop.decisions.test.ts test/runLoop.workflow.test.ts test/action.test.ts
pnpm exec vitest run --config vitest.e2e.config.ts test/integration.test.ts
pnpm lint
pnpm typecheck
```

Do not run the full suite.

## Alternatives Rejected

- **Run the checks inside R6.final-review.** This matches the title literally, but consensus already exists by
  then, which breaks the issue's explicit "before consensus" requirement.
- **Gate every revision before acceptance.** Simpler, but reviewers would sit idle during the suite. The issue
  asks for overlap. The plan uses this only where no later revision could repair a failure.
- **Run the checks as a detached background task.** This would let coord accept ballots during the suite, but
  needs new cancellation, restart and shared-mirror rules. Agents are separate processes, so running inside the
  tick after orders are sent already overlaps with their work, and it keeps the documented concurrency model.
- **Require coordinator mode.** Workspaces using local mode, including this one, would get no benefit.
- **Trust a saved pass at finalization without a receipt.** It would skip the environment, dependency and policy
  comparisons the issue requires.
- **Add a separate verification record to the cursor state.** The accepted submission already has the pin,
  results and policy digest.

## Risks and Mitigations

- **Other coordinator work waits while the suite runs.** Finished ballots, reminders and stall detection resume on
  the next tick, as they do for today's gates. Waiting for orders to be sent protects the overlap.
- **An owner change during the suite discards that run.** The existing authority checks stop it between commands.
  Completed cached commands are reused, but a single uncached command starts again.
- **A flaky failure can use a revision round.** Declared diagnostic retries are reported but never turn a failure
  into a pass. Failures shared with the baseline pause instead.
- **Uncached commands run twice.** The documentation shows the required cache declaration.
- **An upgraded issue may already be in a ballot.** Below the last round it gains the gate. An already accepted
  last-round revision has no digest and continues under the old rules, with finalization still checking it.
- **A mismatch between review and final commands would defeat reuse.** Both use the same selector and digest
  functions, and the reuse test covers the pair.

## Conclusion

Coord will run the full checks once per selected revision, during its review and before consensus. Failures
return through the normal revision path while the product can still change. Finalization keeps its own gate and
reuses a result only when the existing receipt rules prove that the inputs match. The change adds one optional
state field and one verification phase, with no new files.
