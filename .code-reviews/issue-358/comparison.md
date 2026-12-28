## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `1685a162774e30185b69ab52a7d31e82f902c17b` | 4 | unknown | 4 | 4 | 3 | 4 | 77.5 | 20 | 97.5 | none |
| codex | `3a1d8ba18fd5e7669ed8c3d6083b188ff9ca9942` | 4 | unknown | 4 | 3 | 4 | 4 | 76.25 | 20 | 96.25 | none |

- selected-plan from codex: `3d6bcb7806c82363318be6a1dc76c97d7096b496`

Both pins confine product changes to `src/runLoop.ts` and `test/runLoop.verification.test.ts`. Both remove the 30-second override, keep the existing runner and Git fixtures for adjacent tests, and leave scheduling, concurrency and publication unchanged. Each commit message reports 130 Git processes for the three-tick story versus 286 originally, plus 110 for the separate two-tick resume test. These are isolated counts. The action lists no coordinator check results for either pin.

I ran an independent in-memory check with `node --input-type=module` on the two decisions and their three pure helpers. Twelve scenarios crossed with six saved-failure states gave 72 matching outputs per pin with unchanged inputs. I checked the expected routes, including a baseline failing one command earlier with the same signature, modified inputs on an added check, duplicate unmatched titles, and changing each repeat key independently. I did not run either implementation's test files.

- antigravity / Correctness / observed: src/runLoop.ts:219-256
  Finding: A shared failure must pause even on the first attempt. Only a nonshared failure goes through the four-field repeat check. This preserves the initial correction with unmatched titles and the later pause with both attempt logs when the signal changes.
- codex / Correctness / observed: src/runLoop.ts:1013-1051
  Finding: A wait must leave the submission pending without an owner pause. Both wait paths return before retry construction. The shared-failure guard precedes the saved-key check, so a matching baseline cannot be misreported as a repeated correction.
- antigravity / Regression / observed: src/runLoop.ts:3690-3718
  Finding: A pinned retry must verify its authorization and execute fresh. The caller keeps those checks, skips ineligible baseline lookups, passes the approved environment and command prefix to the baseline, and logs only corrections.
- codex / Regression / observed: src/runLoop.ts:3675-3696
  Finding: The baseline must compare only the commands through the failure. The caller retains the retry guards, fresh execution, prefix and environment. The same skip rule controls the lookup and the reason, preserving the modified-input warning when a new check also changes files.
- antigravity / Test quality / observed: test/runLoop.verification.test.ts:524-540
  Finding: A baseline that fails earlier with an identical signature must still produce a correction. Two approved results against one baseline result exercise that boundary. The real histories at lines 701–844 also check the three-tick publication, both stale diagnostics, fresh requests and absence of publication on replay.
- codex / Test quality / observed: test/runLoop.verification.test.ts:502-575
  Finding: A retained cursor alone cannot establish a recheck. Both stale markers require a fresh request for the paused pin followed by the baseline. The publication story verifies the changed signal, report logs, single correction, cleared records and exactly one PR for the descendant.
- codex / Test quality / risk: test/runLoop.verification.test.ts:388
  Finding: The unequal-count case should exercise a baseline stopping earlier than the approved run. This fixture gives the baseline two results against one approved result, which the prefix at src/runLoop.ts:3689 cannot request. A guard accepting any shorter baseline with the same signature would pass this case and incorrectly pause on a failure in an earlier command. Use two selected commands with an approved pass then failure, and a baseline failure on the first command.
- antigravity / Simplicity / risk: test/runLoop.verification.test.ts:708-723
  Finding: The two stories need the same pin dispatch, request recording and spy cleanup. The second implementation at lines 809–816 duplicates that logic. A change to the recorded request fields in one spy would leave the other story checking a different contract. A shared local helper can take the optional passing pin.
- codex / Simplicity / observed: test/runLoop.verification.test.ts:488-500
  Finding: Both histories reuse one scoped runner spy. It checks the configured commands, records pin and execution mode, fails on unexpected pins and restores the runner on test completion. This keeps synthetic checks out of worktrees without adding a production injection point.
- antigravity / Coverage / unknown: Individual full-run timings and the published PR body are unavailable.
  Resolve: Check that each affected test takes under 10 seconds in the coordinator's untraced `pnpm check` and verify that the PR body states 130 Git processes versus 286 for the shortened story.
- codex / Coverage / unknown: Individual full-run timings and the published PR body are unavailable.
  Resolve: Check that each affected test takes under 10 seconds in the coordinator's untraced `pnpm check` and verify that the PR body states 130 Git processes versus 286 for the shortened story.
