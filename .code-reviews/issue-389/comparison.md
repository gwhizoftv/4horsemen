## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `24ca53c06259e6555d018df07899657cc8ac429b` | 3 | 4 | 4 | 3 | 3 | 4 | 85 | 0 | 85 | none |
| antigravity | `b64729cc95a4ff70998259c3faa0d150b85a9741` | 2 | 4 | 2 | 4 | 2 | 4 | 70 | 0 | 70 | none |
| claude | `10352110bceee2f736898132c9884505a3dd943c` | 3 | 4 | 4 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |

- selected-plan from codex: `01eb7dff37408cadc862cc97d9a50b3fb9381947`

All three keep the full gate on selected work, await it inside the existing tick after review delivery, check terminal submissions before acceptance and preserve independent final receipt validation. Each limits product edits to the approved map, uses existing fixtures and adds no dependency or worker. The coordinator supplied no check results for these pins. Ratings assess the bound code and tests by inspection. No implementation suites were run for this comparison.

- codex / Correctness / risk: src/runLoop.ts:3938
  Finding: A pause for a failed target without a remaining reviewer must allow a recheck after owner intervention. If a missing result is recovered during a skipped review and the check fails only on that target, resume finds the same failed record and immediately pauses again, even after the owner repairs the environment. Exercise resume with a runner that now succeeds.
- codex / Test quality / risk: test/runLoop.verification.test.ts:781
  Finding: A correction test should prove the corrected product passes through the same decision boundary. The test switches to the always-successful fixture runner and an evidence-only successor with identical product contents. It would miss a recheck that executed against the original failing tree while labeling the result with the replacement SHA.
- codex / Simplicity / risk: src/runLoop.ts:3925
  Finding: Review target selection should have a single matching rule. Execution checks the latest record by pin for independent review, preparation separately matches the policy and submission, and acceptance repeats the pin lookup at line 4652. A change to one predicate can make acceptance read a different record from the one prepared for the reviewer.
- codex / Coverage / observed: src/runLoop.ts:3736
  Finding: The fullPolicy helper shares baseline classification, amendments and digest calculation across review and cleanup. The integration case at test/integration.test.ts:588 checks the selected pin in the actual exported evidence and checks that independent review receives its path.
- antigravity / Correctness / risk: src/runLoop.ts:3900
  Finding: Invalid combined check proposals must return to the author for correction. Two distinct entry points can individually pass proposalErrors against the frozen checks yet propose the same new command name with different argv. Combining them throws in amendedChecks. The pre-acceptance call at line 4416 has no proposal rejection boundary, so a capped submission can stop the tick instead of receiving a correction.
- antigravity / Regression / risk: src/runLoop.ts:4083
  Finding: Recovery must restore the settled result even if a pending file exists. Settlement saves cursors before exporting at line 4391. A crash between the writes leaves pending JSON on disk. The existing-bound branch and the check at line 4264 only restore missing files, so a reviewer following the order can keep waiting after restart while coord already has a pass.
- antigravity / Simplicity / risk: src/runLoop.ts:4462
  Finding: Review outcomes need consistent serialization. The pre-acceptance pass, baseline failure and product failure branches construct separate records at lines 4462, 4510 and 4567 alongside the ballot conversion at line 4318. Adding a diagnostic to one conversion can leave the other role without it. Share the conversion while retaining the distinct routing decisions.
- antigravity / Test quality / observed: test/runLoop.verification.test.ts:917
  Finding: The test drives a real tick with deferred delivery, checks pending evidence and zero executions, then records matching lifecycle deliveries and checks product and baseline execution. The proposal and cleanup case at line 782 covers reuse across phases.
- claude / Correctness / risk: src/runLoop.ts:3917
  Finding: A proposal-resolution error must take precedence over a saved pass. The error path returns the unamended policy digest with a problem. For an unchanged final-fix pin previously verified without additions, a new proposal whose entry-point lookup fails can therefore match the earlier pass. The early return at line 4070 bypasses the problem check at line 3980 and accepts the fix without resolving its added checks. Test a saved pass followed by a failed proposal lookup on that pin.
- claude / Regression / observed: src/runLoop.ts:3969
  Finding: Recovery explicitly resets owner-blocked work and republishes the current result. The export compares the JSON contents before deciding to leave an existing file in place, covering interruption between state and file writes.
- claude / Test quality / observed: test/runLoop.verification.test.ts:811
  Finding: The delivery test checks the issued order stays byte-identical while the result changes, preserves approvals and checks the next author's failure instructions. The receipt case at line 759 also compares the effective policy and actual commands after cleanup.
- antigravity / Correctness / risk: src/runLoop.ts:4292
  Finding: A failed check with no reviewer left must be retryable after owner repair. Resume resets baseline failures only. A product-specific transient failure on a skipped target remains failed and triggers the same pause before the runner can recheck it.
