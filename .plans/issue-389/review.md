# Plan review: issue 389

Reviewed pins:

- codex: `f26611ef0d97868647103c912f681e36b63af69b`
- claude (my own plan): `35888f18a5e07fac60e28adf2a63f82c3f3381b0`
- antigravity: `a6ebf3fb9bdbb4b730c6c1167add3a0747b28581`

I read the plans against the baseline source. I ran no tests, so each failure below is inferred from the code.

## Findings

All three plans correctly place the pre-consensus gate at R6.ballot, leave competing R4 pins alone, reuse the
existing receipts, and create no repository files.

### Codex

**X1. A product failure in the last revision round has no repair path (blocking).**
- **Claim:** step 5 answers a failure at the revision limit with an owner question offering `retry` or `abandon`.
- **Rule:** a failed check must be correctable while the product can still change.
- **Failure:** revision 3 introduces a real test failure. `retry` reruns the same commit and fails again, and no
  fourth revision exists. The only other answer abandons the issue.
- **Correction:** check the last round's revision before accepting it, so a failure reissues that same action.
  The plan already does this for final fixes.

**X2. Failures that already exist on the starting commit are blamed on the revision (blocking).**
- **Claim:** steps 4 and 5 send every failure to another revision. The baseline is never compared.
- **Rule:** a failure shared with the frozen baseline needs the owner, as `decideFinalizationChecks` already does.
- **Failure:** a broken tool or an already failing test fails every revision. The author spends all the rounds on
  something outside the approved files, then reaches the dead end in X1.
- **Correction:** reuse finalization's baseline run and signature comparison, and pause when they match.

**X3. A missing executable can stop the coordinator (blocking).**
- **Claim:** step 3 uses "candidate-phase measurement".
- **Rule:** a check that cannot start must become a recorded result or a recoverable wait.
- **Failure:** `runVerification` turns `ENOENT` into exit 127 only when the phase is `finalization`. In the candidate
  phase it throws. `runTick` rethrows, and `run()` swallows only `StateConflictError`, so the coordinator exits.
  Local-mode workspaces, which run no candidate checks today, would be newly exposed.
- **Correction:** use a phase that receives the same `ENOENT` handling as finalization.

**X4. Failure is routed twice.**
- **Claim:** step 4 reissues "premature approvals on failure"; step 5 forces a revision "even if votes approve".
- **Rule:** one failed result must cause one transition.
- **Failure:** the check fails and three voters have approved. Each must vote again before the batch can be
  published, although their votes cannot change the outcome. If a voter approves again, the plan does not say
  whether that vote is accepted or reissued again.
- **Correction:** accept the votes and let step 5 route the failure.

**X5. The file map omits tests of behavior it changes.**
- **Claim:** only two test files change.
- **Rule:** the map must cover tests for changed behavior, because implementation may not go outside it.
- **Failure:** the plan changes the evidence rendered by `src/action.ts`, but `test/action.test.ts`, which holds the
  existing check-results case, is absent. Extending that case would require an amendment vote.
- **Correction:** add `test/action.test.ts`, plus any fixture file found to reach consensus with checks configured.

**Scope and reuse:** the closest fit to the issue. It keeps the existing tick model, proposes few tests, and gives
current voters the result through a separate file without changing their action.

### Claude (my own plan)

**C1. The agents reviewing a revision never receive its result (blocking).**
- **Claim:** results are rendered in later orders, and a failure is shown in the next round.
- **Rule:** the issue asks for structured evidence "alongside the review inputs", so that the reviewer can evaluate
  failures and request corrections.
- **Failure:** the check fails while round 1 is being reviewed. Its voters have orders written before the result
  existed and no location to read, so none can assess it. The author gets the raw failure with no reviewer input.
- **Correction:** adopt the runtime JSON result from the codex and antigravity plans, with its path in the order.

**C2. Checks proposed by the issue are left until finalization (blocking).**
- **Claim:** the review gate uses `amendedChecks` "with no additions"; new checks join at finalization.
- **Rule:** the review gate must run what finalization will require.
- **Failure:** the implementation adds a suite and proposes its command. Review passes without running it.
  Finalization then runs it for the first time, when only coordination files may be deleted. The changed policy
  digest also prevents reuse of every earlier receipt.
- **Correction:** resolve pending proposals before the review gate, as antigravity's `resolveCheckAdditions` does.

**C3. Three outcomes are encoded by which optional fields are present.**
- **Claim:** passed, failed and owner-needed are inferred from `policyDigest` and `checkFailure`.
- **Rule:** stored state must distinguish outcomes without relying on an unwritten convention.
- **Failure:** a reader that treats `policyDigest` as "passed", as its use on R7.finalize records suggests, would
  accept a failed revision.
- **Correction:** store an explicit status.

### Antigravity

**A1. The background task can pause the issue during message delivery (blocking).**
- **Claim:** the suite runs outside the tick and saves its result with `mutateCursorsState` at any time.
- **Rule:** state must not change under a tick that is typing into an agent's terminal. `authority` rejects any
  change to `stateRevision`.
- **Failure:** `deliver` saves `reserved: true` and starts typing. The suite finishes and changes the revision. The
  next authority check throws, leaving the reservation set. Unless a hook has confirmed the submission, the next
  delivery attempt raises a `delivery-uncertain` hold and the issue waits for the owner.
- **Correction:** let the tick collect and save the result. The smaller choice is to await the suite in the tick
  after orders are sent.

**A2. The reason for replacing the concurrency model does not hold.**
- **Claim:** awaiting the suite in `runTick` would stop reviewers from receiving actions or working concurrently.
- **Rule:** this action requires existing concurrency models to stay unless a requirement or baseline failure proves
  they cannot work.
- **Failure:** agents are separate processes. Once their orders are sent, they review while the tick waits, which is
  the overlap the issue requests. The plan instead adds an in-memory task map, new authority rules, restart
  detection and teardown. `ProcessRunner` has no cancellation signal, so stopping the coordinator must either wait
  for the suite or leave it running.
- **Correction:** await the suite in the tick after delivery.

**A3. The last final fix is not checked until finalization (blocking).**
- **Claim:** fixes are verified during the next R6.final-review.
- **Rule:** every changed product must pass while it can still be corrected.
- **Failure:** `nextFinalReview` goes straight to finalization after the round 3 fix. `coord skip-final-review` can also
  end the review that would have covered a fix. The final gate then finds the failure when only cleanup is allowed.
- **Correction:** run the full checks before accepting each R6.final-fix, as the codex plan does.

**A4. A failure during R6.final-review has two conflicting outcomes (blocking).**
- **Claim:** `src/machine.ts` asks the owner to `retry` or `abandon`; `src/runLoop.ts` item 5 reissues a clear review so that
  the reviewer records a blocker.
- **Rule:** one state must have one next step.
- **Failure:** the owner question can appear before the reviewer answers, and an open question stops normal
  progress. If the owner chooses `retry`, today's `applyOwnerAnswer` moves any non-plan question to R6.ballot, after
  consensus. The plan preserves the ballots but does not say it changes that destination.
- **Correction:** A3's correction removes this case entirely.

**A5. The last ballot round has the same dead end as X1 (blocking).**
- **Claim:** a round 3 failure offers only `retry` or `abandon`.
- **Rule:** a failed check must be correctable while the product can still change.
- **Failure:** a genuine product failure reruns unchanged or abandons the issue.
- **Correction:** check that revision before accepting it.

**A6. Baseline failures and launch errors are not handled (blocking).**
- **Claim:** every failure goes to a revision. For the runner, the plan only extends the `phase` type.
- **Rule:** environment failures need the owner, and a check that cannot start needs a settled result.
- **Failure:** an already failing baseline uses up the revision rounds, as in X2. A missing executable still throws,
  because the `ENOENT` branch tests for `finalization`. The record stays `running` with no tracked task, and the plan
  restarts such records on every tick, so the launch fails repeatedly.
- **Correction:** compare with the baseline, extend the `ENOENT` branch to the new phase, and settle launch errors.

**A7. The change and its tests are larger than the issue needs.**
- **Claim:** the plan adds a frozen start flag, a new owner-question kind, a new record list and tests in five files.
- **Rule:** make the smallest complete change and add the fewest focused tests.
- **Failure:** the receipt-invalidation cases repeat `test/verificationRunner.test.ts`, which already covers changed inputs,
  policy, dependencies and invalid receipts. Much of the remaining size supports A2 and A4.
- **Correction:** keep one test that review and finalization share a receipt, and drop the repeated matrix.

**Strengths worth keeping:** shared resolution of proposed checks, a stable evidence path that leaves the action digest
unchanged, and results stored by product pin and policy digest.

## Conclusion

No plan is ready as written. Codex's is the best base: it has the narrowest scope, keeps the existing concurrency
model, checks final fixes before acceptance, and gives current reviewers the result. It needs X1 to X3 fixed
before implementation, and X4 and X5 clarified.

The selected plan should combine these points:

1. Await the full checks in the tick after ballot orders are sent (codex, claude).
2. Publish a structured result file whose path is in the original order (codex, antigravity).
3. Resolve proposed checks before the review gate (antigravity).
4. Check the last allowed revision and every final fix before accepting them (claude; codex for final fixes).
5. Compare failures with the baseline, and pause for the owner when they match (claude).
6. Record a missing executable as a failed check (claude).
