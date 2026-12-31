## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `24ca53c06259e6555d018df07899657cc8ac429b` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| antigravity | `b64729cc95a4ff70998259c3faa0d150b85a9741` | 2 | 4 | 2 | 3 | 2 | 4 | 66.25 | 0 | 66.25 | none |
| claude | `10352110bceee2f736898132c9884505a3dd943c` | 3 | 4 | 4 | 3 | 3 | 4 | 85 | 0 | 85 | none |

- selected-plan from codex: `01eb7dff37408cadc862cc97d9a50b3fb9381947`

No coordinator results are recorded for any pin. No implementation test suite was run for this comparison. The two repro results below come from small scripts that call each pin's own source.

- codex / Correctness / risk: src/runLoop.ts:3940
  Finding: After the owner resumes a paused check, coord must check the target again. When a final review is skipped and its commit's check failed, reviewGate finds the saved failed record on every resume and pauses again without running the command, so repairing an environmental cause does not release the issue. This needs a commit without an earlier pass and no reviewer, so it is a narrow gap.
- codex / Correctness / observed: src/runLoop.ts:4615
  Finding: Strength: a submission whose proposed checks conflict with an earlier proposal is rejected before acceptance, in every revision round and final fix, while its author can still replace the proposal and without using a round.
- codex / Regression / observed: repro render the same R6.ballot order with a pending then a passed record | sha256 7fd5fec8f7ad both times, identical
  Finding: Strength: the order names only the evidence path, so a check that finishes cannot change an order that was already delivered.
- codex / Test quality / risk: test/runLoop.verification.test.ts:727
  Finding: Tests of the new behavior should exercise the tick that connects it. The delivery, failure, cap and resume cases call the private reviewGate directly, so removing the call after the decisions or the rejection of a clean final review with a failed check would not fail them. The integration test covers only the passing path through ticks.
- antigravity / Correctness / risk: src/runLoop.ts:4076
  Finding: A bad check proposal must be returned to its author, not stop the coordinator. If the implementation proposed a check named extra and a later revision proposes a different extra for another entry point, the evidence check accepts the revision because it compares it only with the frozen checks. Binding the ballot target then throws an ordinary Error with no handler, and the run loop rethrows everything except StateConflictError. The accepted proposals are saved, so restarting hits the same error. The capped and final-fix path at src/runLoop.ts:4416 also throws, because it is outside the handler that rejects bad proposals.
- antigravity / Correctness / observed: repro addCheckCommands with the revision proposal alone, then with the implementation proposal | alone accepted, together throws "'extra' is already required"
  Finding: This confirms the merge error behind the previous note. The helper is the same at all three pins; codex and claude catch the error and this pin does not. It is the same defect, counted once.
- antigravity / Regression / observed: repro render the same R6.ballot order with a pending then a passed record | sha256 3987c0dc8807 then dd77989f57d8, different
  Finding: A delivered order must keep its bytes until it is replaced. This order embeds the live status and results, and the idle path rewrites action.md on every tick while a reviewer works. When the check finishes, the file changes under the reviewer, and the lifecycle record gets a new digest marked unsent, which discards the delivery and acceptance state used for stall reminders.
- antigravity / Regression / risk: src/runLoop.ts:4167
  Finding: The same digest change can block a recheck. After a shared baseline failure and a resume, the rewritten order is marked unsent, so reviewOrdersDelivered stays false while reviewers are still working. Their order tells them to read the terminal result before voting, but the check waits for them to submit. This is a consequence of the previous defect, not a second deduction.
- antigravity / Coverage / observed: test/runLoop.verification.test.ts:849
  Finding: Strength: this case drives real ticks through deferred delivery, a failure despite approvals, the next revision order, recovery of a deleted evidence file, a busy runner and reuse of a pass.
- antigravity / Test quality / risk: test/runLoop.verification.test.ts:849
  Finding: A test must fail when a delivered order changes. The case checks the evidence path before the result settles and never compares the order or its digest afterwards, so it passes although the documentation says the digest does not change.
- antigravity / Simplicity / observed: src/runLoop.ts:4400
  Finding: Shared state should be built once. The pass, baseline-failed and failed branches each write out nearly the same record and journal entry, and the ballot path repeats them. The change adds about 1,790 non-blank lines against about 460 for codex and 715 for claude, for the same required behavior.
- claude / Correctness / risk: src/runLoop.ts:3910
  Finding: An author should be able to correct a bad proposal without using a revision round. In an ordinary round, a revision whose proposed check conflicts with an earlier one is accepted, and the conflict is then recorded as a failed review check. The coordinator keeps running, but the issue uses a round and a set of reviews on an error that was knowable at submission. At the cap and for final fixes it is rejected before acceptance.
- claude / Correctness / observed: src/runLoop.ts:3971
  Finding: Strength: every pause for the owner, including a failed check with no reviewer left, is checked again after a resume.
- claude / Regression / observed: repro render the same R6.ballot order with a pending then a passed record | sha256 9a80c784abc0 both times, identical
  Finding: Strength: the order names only the evidence path, so its bytes and delivery state survive the check finishing.
- claude / Test quality / risk: test/runLoop.verification.test.ts:811
  Finding: Each failure route should have a test. The tick cases cover delivery, failure despite approvals, reuse, the cap, final fixes, resume and a skipped review, but none covers the conflicting proposal that src/runLoop.ts:3910 turns into a failed check, so a change that let that error stop the coordinator would pass.
- claude / Simplicity / risk: src/runLoop.ts:3938
  Finding: The flow should be easy to follow from the tick. Binding, recovery, running, settling and exporting are separate methods with a separate binding and record in saved state, where codex uses one gate and one record list. The split avoids duplicated records but adds more to maintain for the same behavior.
