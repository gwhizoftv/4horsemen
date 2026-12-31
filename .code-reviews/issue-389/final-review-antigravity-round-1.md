Action: 3b06238e-55d2-4993-86c1-fbc525d89274
Round: 1
Input set hash: 41a890e1bf1d67d77e7e7c070389533f5bd162231ccd2e17bf76ab1bdb7e467e
Reviewed commit: de9d1009f9a92694e635352bce053689d9ca8aa0

## Findings

### skip-after-failure-wedges
Severity: blocking
Location: src/runLoop.ts:4045
Rule: When a `R6.final-review` target has failed full checks and no reviewer remains to supply a blocking finding (including after the owner runs `coord skip-final-review`), coord must pause with `awaitingOwner: true` and report diagnostics and the `coord resume` command rather than waiting indefinitely.
Failure: If a `R6.final-review` target lacking a prior pass runs `verifyReviewTarget` while a reviewer is active (`target.correctable === true`) and fails, `settleReview` persists `status: "failed"` without setting `awaitingOwner` or pausing. If the owner then runs `coord skip-final-review`, `nextFinalReview` returns `{ type: "finalize", pin, skip: null }` (`target.correctable === false`), `bindReviewTarget` keeps the existing `R6.final-review` binding unchanged because `submissionSha` still matches, `decide` waits in `enterPostConsensus` because `reviewVerificationStatus !== "passed"`, and `verifyReviewTarget` exits immediately at line 4045 because `reviewVerificationStatus(...) !== "pending"` (it is `"failed"`). The issue never pauses, `reviewFailureMessage` returns `null` (so `coord status` shows no failure or recovery command), `coord resume` cannot reset the record, and the workflow is permanently wedged in `R6.final-review`. Test: in `reviewFixture("R6.final-review", 1)` with `skipped: null` and `suite.product = false`, deliver the review order and run `run.tick()` so the record settles as `"failed"` unpaused; then call `skipFinalReview(run.paths)` and `run.tick()`, and assert `manualPaused: true` and `run.report()` includes `"no revision or review is left to correct it"`.

### stale-author-failure-evidence
Severity: blocking
Location: src/runLoop.ts:1208
Rule: `reviewEvidenceFor` must scope `cursors.reviewVerification` to the frozen `start.issueSessionId` and `start.baselineSha` and attach failed check diagnostics to `R6.revise`/`R6.final-fix` orders only when the prior revision's latest check record actually failed, never when a later policy on the same `productPin` already passed.
Failure: `reviewEvidenceFor` scans `cursors.reviewVerification?.records` for any `entry.status === "failed"` matching a `prior-revision` `productPin`, without checking `issueSessionId`/`baselineSha` or whether a newer record for that `productPin` passed under a different `policyDigest` (which `bindReview` retains in `records` alongside the old `(productPin, oldPolicyDigest, failed)` entry). If round 1 submits `pin1` with a `checkProposal` whose command fails in `R6.ballot` (`(pin1, P1, failed)`), round 2 submits `pin1` with a corrected `checkProposal` for the same entry point that passes (`(pin1, P2, passed)`), consensus is reached on `pin1`, and `R6.final-review` reports a blocking finding, then `buildOrder` for `R6.final-fix` picks `(pin1, P1, failed)` and renders `## Failed full checks to correct` while linking to `review-verification-<pin1>.json` whose status is `"passed"`. Test: seed `records` with `(pin1, P1, "failed")` followed by `(pin1, P2, "passed")` for the same `productPin`, call `buildOrder` for `R6.final-fix` with `prior-revision: pin1`, and assert `order.reviewEvidence` is `undefined`.

### verify-rechecks-bound-pass
Severity: minor
Location: src/runLoop.ts:4047
Rule: After `verifyReviewTarget` calls `bindReviewTarget` on line 4047, it must re-check whether `reviewVerificationStatus(start, cursors, productPin)` is still `"pending"` before running `runReviewChecks`, because `bindReviewTarget` can resolve an unbound step directly to an existing `"passed"` record.
Failure: If `verifyReviewTarget` is entered while `currentReviewVerification` is `undefined` (for example, `binding` still references an earlier step) and `records` already holds a `"passed"` record for `(productPin, policyDigest)`, line 4045 sees `"pending"`, line 4047 binds the step and resolves the record to `"passed"`, line 4052 sees `policyDigest` already equal (bypassing the `=== "passed"` guard on line 4054), and line 4056 needlessly runs `runReviewChecks` again. Test: with a saved `"passed"` record for `(pin, policyDigest)` whose `binding.stepId` is `"R6.ballot"` while `issueCursor.stepId` is `"R6.final-review"` (skipped), call `verifyReviewTarget` and assert `suite.runs` remains `0`.

## Verdict

Outcome: blockers found
Two blocking defects prevent acceptance: skipping `R6.final-review` after full checks have already failed permanently wedges the issue without pausing or surfacing diagnostics, and `reviewEvidenceFor` can attach stale failure details to a `R6.final-fix`/`R6.revise` order even after the same commit passed under an updated policy. One minor defect also leaves `verifyReviewTarget` able to re-run checks after `bindReviewTarget` resolves a saved pass.
