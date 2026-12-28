# Implementation comparison for issue 343

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `a8da43bffac8291a0294f903ed49abd9a4fc4c72` | 2 | 4 | 3 | 3 | 4 | 4 | 75 | 0 | 75 | none |
| claude | `8f57b73ea1adabd1f87b070064a24e75de2fd909` | 2 | 4 | 4 | 3 | 3 | 4 | 76.25 | 0 | 76.25 | none |

- selected-plan from codex: `c81460ffdfa7e9bc97f34e7542a46d6c1b9b00c1`

How this was judged: I read both changes and ran the same small checks against unmodified copies of both, using a scripted reviewer terminal, seeded coordinator state and, for the lost terminal check, a real isolated tmux server. I did not run either implementation's test files for this comparison, and the action lists no recorded check results for either pin. Neither product was run with live vendor CLIs.

### codex

- codex / Correctness / observed: src/runLoop.ts:2141
  Finding: Restarting an unfinished review must begin it again in another session, as the plan requires and docs/readiness-policy.md advises. The idle test accepts a used session only with a ready receipt for the last accepted action, and a withdrawn review never produces one. After the reviewer had started, `coord restart-action --agent claude` followed by a finished turn and 12 simulated minutes of polling left one launch in total, no hold, and the wait "a finished turn, matching ready receipt and idle reviewer". Only a skip or a drop gets past it.
- codex / Correctness / observed: src/runLoop.ts:1370
  Finding: Coord must be able to resume the review after a stop at any point. Terminal restoration leaves out the current reviewer, and the review path only inspects an existing pane. After the tmux server was killed during a final review, restoring terminals recreated the author's window but not the reviewer's. Every later inspection then finds no pane, so the review cannot continue after a reboot.
- codex / Coverage / observed: src/ownerControls.ts:47
  Finding: A dropped reviewer's accepted work must stand and the next eligible agent must take the next round. This is a decisive strength. With three agents, an agreement in round 1 and an accepted first review and fix, dropping the reviewer kept every submission and moved to review 2 by the remaining peer at the fixed commit. It keeps the original decision rather than republishing a reduced batch as it does after round 3.
- codex / Regression / observed: src/runLoop.ts:2108
  Finding: One unreadable pane inspection should delay work, not stop the issue. This check runs on every poll while a review is outstanding. A single failed inspection of a working reviewer raised an "unobservable" hold that paused the whole issue, and it stayed paused after the next inspection succeeded, until the owner releases it.
- codex / Regression / observed: src/finalReview.ts:118
  Finding: Text written by agents must have no effect on GitHub when it is copied into the pull request body. Mentions and HTML are neutralized, but issue keywords and Markdown are not. A rejection reason of "Closes #9 because..." appeared as live text in the body, so merging that pull request would also close issue 9.
- codex / Test quality / observed: test/xtermDaemon.test.ts:396
  Finding: The browser test must exercise the product's restart. It replaces the pane with a raw `respawn-pane` command, so it would still pass if `restartReviewer` broke the open view. No test restarts an outstanding review or loses the tmux server, which is how the two Correctness defects went unnoticed. The integration test is strong: it covers a stop between file write and state save, correction, a dead CLI and a replacement session.
- codex / Simplicity / observed: src/materializedInputs.ts:191
  Finding: The filtered checkout and frozen issue extend the existing materializer, and one `reviewProgress` function decides routing, merging, status and the comment. The change adds 1,620 lines across the same 40 files. `resumeReview` is dense but in one place.

### claude

- claude / Correctness / observed: src/ownerControls.ts:55
  Finding: A dropped reviewer's accepted work must stand and the next eligible agent must take the next round, without a new vote. The agreed revision is kept only after round 3 or when one agent remains. With three agents, an agreement in round 1 and an accepted first review and fix, dropping the reviewer discarded every implementation, the agreed revision, the review and the fix, then ordered a new plan revision. This is the older rule for drops, but the plan requires otherwise here and docs/coord-driver.md:1326 promises otherwise. Skipping the review instead of dropping the agent avoids the loss.
- claude / Correctness / observed: src/tmux.ts:1196
  Finding: An idle reviewer with an empty prompt must be restartable. Any mention of "esc to interrupt" in the last eight lines counts as a running Claude turn, and line 1197 accepts only Antigravity's ruled prompt box. An idle Claude screen quoting that phrase and both older unboxed Antigravity layouts were refused, so the review waits, without a hold, until the screen changes or the owner skips it. The measured boxed screens of all three vendors were accepted. Codex's version accepts the quoted phrase and one of the two older layouts.
- claude / Coverage / observed: src/runLoop.ts:2278
  Finding: The review must survive a restart request, a lost session and a recreated terminal window. In the same checks, restarting a started review launched a second session, a recreated window recovered through `coord restart-action`, and restoring terminals after losing the tmux server recreated the reviewer's window.
- claude / Regression / observed: src/githubIssue.ts:77
  Finding: Text written by agents must have no effect on GitHub. The same rejection reason stayed inside a code span in the pull request body, with no live mention, issue keyword or image. One failed pane inspection did not pause the issue.
- claude / Test quality / observed: test/runLoop.decisions.test.ts:1207
  Finding: The plan asks for a reviewer drop with another peer available and one replacement at the next round. The only such run loop test starts from round 3, the one case that is protected, so the suite does not catch the loss after an earlier agreement. The restart screens also never include an idle Antigravity prompt, although Antigravity is the default reviewer. The browser test does use the product's restart, and publication tests cover comment order, a failed merge, a held lock and a lost response.
- claude / Simplicity / observed: src/materializedInputs.ts:324
  Finding: A change should reuse working mechanisms without needless size. It adds a second materializer beside the existing one, separate authority, chain, next step and outcome helpers, and a larger comment renderer. The result is 2,789 added lines against 1,620 for the same 40 files and largely the same behavior, which is more to maintain.

Both keep the review away from an old session, check for drafts and running turns before a restart, limit fixes to the approved files, stop after three reviews, keep one comment across retries, block automatic merging when a blocker is disputed or a fix is unreviewed, and leave issues already in progress on their old sequence. Neither changes a file outside the approved list.
