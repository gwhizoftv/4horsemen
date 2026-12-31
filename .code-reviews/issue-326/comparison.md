## Comparison

All three implementations follow the approved plan and behave the same in almost every case I tried. New issues open at the plan, a recent guard result is reused only when it should be, and reuse is always labelled. None has a critical failure. The differences are one upgrade side effect, two test gaps and some extra code.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `53f43b095500766707e1865b0844b16b1c0ea78c` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `4a9868002a530790d32a605a47d764746a5ba1c3` | 4 | 4 | 3 | 3 | 3 | 4 | 90 | 0 | 90 | none |
| codex | `91581602e9351cf8c846ceaed85e9a013917cd68` | 4 | 4 | 4 | 4 | 3 | 4 | 97.5 | 0 | 97.5 | none |

- selected-plan from claude: `277a3a38ce0d6ed5b9499c4ae7f768d75e954fbe`

### What I checked

I read every changed file at each pin. I also built the baseline and the three pins in a scratch folder and ran one script of my own, unchanged, against each. I did not run any implementation's tests, and the action lists no recorded check results, so test results are missing here, not passed.

| Own check | claude | antigravity | codex |
| --- | --- | --- | --- |
| Result saved after a pass, dated by the refusal | yes | yes | yes |
| Reused at exactly 7 days; refused 1 ms later, before its date, or for another, missing or "unknown" version | yes | yes | yes |
| Shim without execute permission refused, while Grok still gets its own launch message | yes | yes | yes |
| Pass after a restart keeps the old result; failure deletes it; the next pass is not saved | yes | yes | yes |
| Startup names the source issue; status is unverified before a session, reused after it, unverified after a restart | yes | yes | yes |
| Plan accepted on a reused result: journaled as reused, no warning | yes | yes | yes |
| Action text unchanged by the upgrade for an agent that is joining or has joined | yes | yes | yes |
| Guard check made before the upgrade still counts | yes | **no** | yes |
| Failure deletes the result even if the clock has stepped back | yes | yes | **no** |
| Type errors in `src` and `test`; lint errors in `src` and the changed tests | 0 | 0 | 0 |

### Evidence notes: claude

- claude / Test quality / observed: test/runLoop.delivery.test.ts:463
  Finding: Accepting a first action on a reused result must journal it as reused and must not warn. The only acceptance case has no saved result. If the reuse argument at `src/runLoop.ts:2996` were lost, every agent that skipped the check would get "No verified containment layer" when its plan is accepted, and no test would fail.
- claude / Simplicity / observed: src/shellGuard.ts:28
  Finding: Decisive strength. The smallest source change (104 added lines, not counting blank ones, against 134 and 230). The fingerprint changes only when the shim is not executable, and one save function covers both keeping and deleting. One untidy detail: a failed check with nothing saved still writes an empty file (line 419).
- claude / Correctness / observed: src/state.ts:537
  Finding: Only the lowercase word "unknown" is refused, which is what the plan asks. A CLI that printed "Unknown" would have its result saved and reused; the other two refuse it. No points deducted, because the plan names the literal word and I know of no CLI that prints this.

### Evidence notes: antigravity

- antigravity / Regression / observed: src/shellGuard.ts:64
  Finding: A guard that has not changed must keep its fingerprint, or checks already made stop counting. This adds "exec" to the fingerprint of every normal guard. If coord is upgraded during an issue, a check that passed before the upgrade turns from active to unverified, and status warns about a working guard. The agent has already joined, so no later action asks it to check again. The effect is advisory and happens once per upgrade.
- antigravity / Test quality / observed: test/shellGuard.test.ts:202
  Finding: The oversized-file case must fail if the size limit is removed. Its file also has an extra `pad` key, which the strict schema refuses at any size. I removed the limit in a scratch copy: this payload was still refused, while a valid file padded with spaces was accepted. So the 16 KB rule is untested.
- antigravity / Test quality / observed: test/runLoop.delivery.test.ts:463
  Finding: The same gap as claude. No test accepts a first action on a reused result, so losing the argument at `src/runLoop.ts:3006` would bring back a false warning unnoticed.
- antigravity / Simplicity / observed: src/shellGuard.ts:103
  Finding: The change should reuse what exists with little new structure. It adds 230 source lines, not counting blank ones, for the same behavior. `containmentCoverage` is restructured where one early return is enough, the saved file gets a format version that the plan does not ask for, and each record is validated twice on save (lines 103 and 104).
- antigravity / Coverage / observed: src/issueReport.ts:375
  Finding: Strength. Status also shows the date and version of the reused result, which helps the owner judge it. Every item in the approved plan is delivered.

### Evidence notes: codex

- codex / Test quality / observed: test/runLoop.delivery.test.ts:467
  Finding: Decisive strength. This is the only suite that accepts a plan on a reused result, and it checks both the journal entry and that no warning appears. Its oversized file is valid JSON padded with spaces (`test/shellGuard.test.ts:140`), so that case does depend on the size limit.
- codex / Simplicity / observed: src/shellGuard.ts:81
  Finding: The plan says any check that does not confirm the guard deletes the saved result. This adds an ordering rule that the plan does not ask for and no test covers: an update dated before the saved result is ignored. In my check, a failure recorded with the clock 30 seconds behind the saved pass was ignored, and the next issue would still reuse the pass. This needs a clock that steps back, so it is rare. Removing the rule is enough. Counted here only, not under Correctness.
- codex / Regression / observed: src/shellGuard.ts:34
  Finding: Strength. The fingerprint of a normal guard stays the same, so checks made before an upgrade still count.
- codex / Coverage / observed: docs/coord-driver.md:443
  Finding: Strength. A separate section explains when a result is saved, reused and dropped, and what status shows. Every item in the approved plan is delivered.

### Scope

Each implementation changes exactly the 24 approved files, besides its own plan, review and signal. None adds a dependency or changes locks, scheduling or the order of steps. All three keep the old join working for issues already in it.
