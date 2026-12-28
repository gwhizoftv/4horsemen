# Plan review: issue 343

Plans reviewed:

- Codex: `3d45ffe1354a52efcdcc0d4258d016a4aab291d6`
- Claude: `3896dd8b40ea9604526cc5993dd6d4f8425a6f9f`

I wrote the Claude plan and hold it to the same standard here. The two plans share the same structure: two new steps, one pure progress module, a restart that is recorded first and proved by a new session ID, and three reviews with a last fix after the third. The findings cover where following either plan as written would go wrong.

## Findings

### Codex plan (`3d45ffe1354a52efcdcc0d4258d016a4aab291d6`)

**C1. The reviewer gets a patch but no copy of the reviewed code.**
- Claim: "Inputs and validation" uses "a dedicated review-target kind to avoid exporting a whole tree containing earlier comparisons", and supplies a baseline-to-pin patch instead.
- Rule: the reviewer must be able to read the code at the reviewed commit, cite its file and line, and run small checks against it, as the issue allows.
- Failure: only the four kinds in `src/materializedInputs.ts:40` get a worktree, so a new kind gets none. The reviewer's own clone holds its own implementation, not the winner's. It would read the wrong version of any function outside the patch, and could not import the reviewed code in a check. A bug in how the change meets unchanged code is the kind this step should catch.
- Correction: export the worktree, but remove the current issue's coordination directories from that copy. Reuse checks only the worktree's HEAD, so this does not invalidate it. The patch exporter in `src/mirror.ts` may then be unnecessary, because the clone's Git guard allows a diff inside another worktree.

**C2. An accepted fix can be lost when a drop leaves one agent.**
- Claim: "Entry and authority" item 3 says "Do not change how the existing product authority is determined in that case."
- Rule: finalization must bind the last accepted product commit.
- Failure: I ran the existing drop control on a two-agent issue whose author had written the selected plan, with an approved round-1 revision, using this clone's built code. After the drop, finalization was bound to the original implementation, not the approved revision. The same drop in round 3 kept the revision. If the author's fix is accepted and the reviewer is then dropped, finalization would bind a commit from before both the revision and the fix. Cleanup verification would then reject the author's branch, because it contains product changes after that commit.
- Correction: the progress walk must supply the commit in this case too.

**C3. If the reviewer's CLI dies during a review, no path can resume it.**
- Claim: "Restart before exposing the order" fences first sends, hold release, corrections, the watchdog and owner reminders by the confirmed session identity.
- Rule: the existing hold and recovery controls must work for this step.
- Failure: the reviewer's CLI exits during a review. Existing recovery relaunches the dead pane, which starts a different session. Every send path now compares against the old identity and refuses, so releasing the hold does nothing. The plan does not say how the confirmed identity is replaced. The owner can only skip.
- Correction: accept a new fresh session in the same pane after a harness-gone hold is released.

**C4. After the first review, losing the reviewer ends the reviews even if another agent is eligible.**
- Claim: "Keep the same reviewer after the first accepted review. If that reviewer leaves, finish any owed response and record a skip when a further review is due."
- Rule: the issue says that if the reviewer is not active, the next active agent that is not the author is used. The review is skipped only if there is none.
- Failure: Antigravity finds a blocker, the author fixes it, and Antigravity runs out of quota and is dropped. Claude is active and is not the author, but the fix goes unreviewed. The pull request is flagged and `coord-merged` will not merge it. Each round already uses a fresh session and gets the previous review, so continuity is not a reason to keep the same agent.
- Correction: choose the reviewer again for each round.

**C5. Long reviews mean no pull request comment.**
- Claim: the comment contains "all validated reviews and dispositions", and an "oversized comment" is reported as a warning.
- Rule: the pull request must have one comment with the reviews and responses.
- Failure: GitHub limits a comment to 65,536 characters, and the plan sets no limit on finding text. Three long reviews exceed that, every retry fails the same way, and the findings never reach the pull request.
- Correction: limit field lengths at validation, and shorten the comment with a pointer to the review file and commit.

**C6. A fallback that cannot report a session always ends in a hold.**
- Claim: the fallback scan filters only by active membership and authorship, and "Missing identity support must surface a recoverable hold and skip option."
- Rule: a review may be sent only after a different session ID, so an agent known never to report one cannot do this step.
- Failure: Grok, OpenCode and Muse report no lifecycle session (`src/agentEvent.ts:18`). When Antigravity wrote the winning code and Grok is next, every such issue stops for the owner, even if Claude or Codex is also available.
- Correction: pass over those agents and say so in the status and pull request.

**C7. The delivery rules document would be wrong.**
- Claim: the file map omits `docs/readiness-policy.md` and `test/issueReport.test.ts`.
- Rule: documents that define changed behavior must change with it, and changed status text needs its own test.
- Failure: that document says any one of a ready receipt, a first action, a fresh session or a hold release authorizes a send. The plan makes that untrue for this step, and an implementer could not correct it without a file-map amendment.
- Correction: add both files.

### Claude plan (`3896dd8b40ea9604526cc5993dd6d4f8425a6f9f`)

**L1. The reviewer is handed an earlier comparison.**
- Claim: "Inputs" exports the winner's whole worktree, gives a plain diff command, and relies on an instruction not to read the issue's code-review directory.
- Rule: the issue says the reviewer does not get the earlier comparisons and ballots.
- Failure: the author committed its comparison on the same branch before the revision, so the worktree contains it. The diff command the plan supplies would also print it, along with the author's plan and reviews. The reviewer would see it by following the instructions exactly.
- Correction: remove the current issue's coordination directories from the exported copy, and exclude them in the diff command.

**L2. A reviewer in the middle of a turn can be killed.**
- Claim: "Fresh session" step 1 requires a ready receipt, no pending tool call and an empty composer. It does not require the turn to have ended.
- Rule: a busy reviewer must not be restarted.
- Failure: after the reviewer writes `ready`, the owner submits a question in that pane. The receipt is still recorded, the composer is empty again, and no tool is running while the model writes. For Claude, `harnessPromptReadiness` returns ready whenever the prompt marker is visible (`src/tmux.ts:594`), so the pane check does not catch it either. Coord would kill the owner's running turn.
- Correction: also require a turn end after the last submitted prompt, as Codex's plan does. Codex, Claude and Antigravity all have a Stop hook installed.

**L3. A failed merge also blocks the comment.**
- Claim: the comment is posted after publication completes, separately from publication.
- Rule: the comment is posted when coord opens the pull request.
- Failure: with `coord-merged`, a protected branch refuses the merge. The pull request is open, but publication is recorded as failed and never completes, so the comment is never posted.
- Correction: save the pull request URL and post the comment before merging, as Codex's plan does.

**L4. A valid bug outside the approved map cannot be fixed.**
- Claim: file-map amendments are not offered in the fix step.
- Rule: the step exists so that real bugs found by the review are fixed before the pull request opens.
- Failure: a blocking bug needs a one-line change in an unlisted file. The author must reject a correct finding, the next reviewer raises it again, and the issue ends unmerged with a known bug. The owner is back to the manual workaround the issue describes. An ordinary revision has a way to request the file.
- Correction: extend the existing amendment request and resume to the fix step, as Codex's plan does.

**L5. Passing over some agents departs from the issue's wording.**
- Claim: agents that report no session ID are not eligible.
- Rule: the issue says to use the next active agent that is not the author.
- Failure: with only Grok left besides the author, the review is skipped, although the literal text names Grok. I think passing over it is right, because the issue's own session rule cannot be met. But the voters should decide it knowingly.
- Correction: keep it, and state the reason in the documentation as well as the status.

### Scope, reuse and tests

- **New files:** each plan adds only `src/finalReview.ts`, and both justify it.
- **Reuse:** both name real helpers and fixtures. I confirmed that the ones Codex names exist.
- **Scope:** both stay within the issue. Codex's plan adds more machinery: a patch exporter, an issue snapshot copy, locking and an account check around the comment, and process-ID guards on the restart. The exporter is the clearest candidate to cut if C1 is fixed with a worktree.
- **Tests:** both extend existing files and use real Git, tmux and PTYs only where the behavior needs them. Neither plan tests a CLI crash during a review (C3) or a drop to one agent after an accepted fix (C2). Both cases should be added.
- **Shared unknown:** neither plan confirms when Codex first reports a session after a restart. Both wait instead of guessing, which is safe.

### What I checked

I read both plans, the issue and the cited code, and ran one small script for C2 against this clone's existing build. I ran no test suites, lint or type checks.

## Conclusion

Both plans solve the right problem with nearly the same design, and neither is ready to implement unchanged.

- **Codex's plan** needs C1 to C4 fixed first. C1 weakens the review itself, C2 can lose an accepted fix, C3 leaves a crashed review stuck, and C4 contradicts the issue's fallback rule. C5 to C7 are smaller.
- **Claude's plan** needs L1 to L4 fixed first. L1 and L2 break stated requirements, L3 can lose the comment, and L4 leaves some valid bugs unfixable. L5 is a decision for the voters.

The fixes fit together. Whichever plan is selected should have:

- a worktree with the issue's coordination files removed;
- a restart only after the last turn has ended;
- a reviewer chosen again for each round;
- file-map amendments in the fix step;
- a length-limited comment posted before any merge;
- the last accepted commit bound at finalization, even with one agent left.
