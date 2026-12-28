# Issue 343 plan review

## Findings

I reviewed Claude at `3896dd8b40ea9604526cc5993dd6d4f8425a6f9f` and Codex at `3d45ffe1354a52efcdcc0d4258d016a4aab291d6` against the fresh-review requirements.

### Review inputs and authority

1. **Claude §4, revision worktree and R5 inputs.** The reviewer must see the complete product change without earlier comparisons or ballots. In the existing integration canary the winner commits its comparison before the R6 product commit. Following the proposed baseline-to-HEAD command prints that comparison even if the reviewer never opens its file. Also, `amendmentScopeInputs` in `src/runLoop.ts:834–837` binds every approval ballot. Exclude the issue's coordination trees from the product diff, pin both endpoints and supply just the approved amendment requests and scope facts. In the canary put distinct text in the comparison and ballot and check the actual exported content for both.

2. **Both plans, late drops and reuse of `selectedPlanInputs` (Claude §§4, 9 and Codex “Durable transitions” and “Inputs and validation”).** When the third-round decision survives a drop, its review and fixes must retain the exact approved plan and amended file map. Start with three agents who verified a revised plan, then drop one voter other than its author before review. The retained-decision path in `src/ownerControls.ts:48–70` republishes the consensus denominator. The original three-voter plan verification batch fails the two-agent roster check in `src/runLoop.ts:335–369,810–842`. The plan disappears and its amendments no longer match, so the reviewer lacks required material or a valid fix stalls. Retain the verified plan citations and associated scope with that decision, including former voters' approvals. Exercise this three-to-two transition with an amended path.

3. **Codex “Entry and authority” item 4 and restart fallback.** The chosen peer must be able to supply a changed session ID. With Antigravity absent, Grok first, Claude second and Codex the winner, the roster scan freezes Grok. Grok reports no lifecycle events (`src/agentEvent.ts:18–22`), so the issue waits for an impossible handshake despite an available Claude session. Apply Claude's capability filter in roster order, accounting for the actual launcher. Keep a recoverable wait for a capable vendor whose report is merely late.

4. **Claude §9 and the round-two drop test.** The issue permits one final reviewer per issue. If Claude has delivered round one and is dropped during round two, the proposed test requires a different agent to review the same issue. Allow reselection before the first accepted review. After that, preserve the report, finish any outstanding response and record a skip if another review is due, retaining the warning and merge restriction on an unreviewed fix.

### Restart and recovery

5. **Claude §6, live restart gate.** A live process must be idle at replacement. After a valid ready receipt the owner can submit a new prompt. This clears the turn-end evidence but leaves the receipt in place (`src/agentLifecycle.ts:599–621`). While Claude is thinking with no tool pending, the empty prompt can still pass both captures (`src/tmux.ts:550–600`). Respawning kills that turn. Require current-session turn completion alongside readiness for a used session and repeat the lifecycle check immediately before replacement. Test a new prompt between the two captures.

6. **Claude §6, dead-pane exception.** Only a positively identified dead pane may bypass draft and busy checks. `inspectPane` in `src/tmux.ts:2013–2026` also returns `alive: false` on failed inspection. A transient lookup failure followed by a successful forced respawn can destroy a live owner's draft. Defer on unknown state, verify the intended pane and process at the effect, and retain the requirement for a provably different session. Test a failed inspection followed by a live pane.

7. **Both restart sections, especially Claude's assumption that owner use consumes freshness.** The replacement must still be unused when the first review is delivered. Antigravity reports status, invocation activity and Stop (`src/agentEvent.ts:182–187`). After a new status, an owner's invocation and Stop can leave `freshSession` true and pending tools at zero (`src/agentLifecycle.ts:575–632`). The next send can place the review in a conversation already used by the owner. Invalidate the review's unused-session evidence on intervening turn or tool activity, including Stop, without changing ordinary send authorization. Test this exact event sequence and repeated status alone.

8. **Claude §6, publication and clearing intent in one mutation.** A crash must preserve one assignment through first publication. `prepareAction` generates a UUID and writes the readable action inside the callback (`src/runLoop.ts:2022–2038`) before `mutateCursorsState` persists its result (`src/state.ts:1621–1639`). A reviewer can read the action just before a crash in that gap. Recovery still sees the intent and can publish a second UUID, orphaning work under the first. Reserve the UUID and inputs durably before publication, then reconcile the file and any completion under that identity. Inject a stop between the file write and cursor save.

### Publication

9. **Claude §8, list comments then post.** Retries must converge on one comment. Two runners retrying a failed comment on a completed issue can both observe no marker and both post before either saves its result. Reuse the token lock pattern in `src/postComplete.ts` around lookup and creation, recheck all pages under that lock and match the publishing account. Test overlapping retries with a fake GitHub runner.

10. **Codex “Cleanup, publication and measurement” and “Risks and Mitigations”.** Valid findings and responses must fit a single publishable comment. The proposed format places no total bound on three rounds of explanations. Reporting an oversized payload leaves the PR without any review record and retrying the same text repeats the failure. Budget the rendering before posting. Preserve the warning, marker, every ID, severity and disposition, with commit-specific links to full reviews and responses when prose must be shortened. Exercise a large first review followed by a last-round unresolved blocker.

## Conclusion

Revise both plans. Codex provides the stronger basis for isolating review inputs and recovering one assignment. Incorporate Claude's launcher eligibility check and bounded comment rendering. Resolve the shared approval and session gaps before implementation.

Both file maps justify their sole new file, `src/finalReview.ts`. The machine, run loop and reporting need one pure decision about progress and merge eligibility. Both reuse existing evidence, cursor, terminal and publication mechanisms. Keep the existing fixtures, scripted lifecycle and failure cases, one real Git canary and the browser PTY check. These tests target distinct requirements. Claude's round-two reassignment goes outside scope and its fast-test command needs the actual file arguments in place of `<changed fast test files>`. Codex's amendment support should stay within the existing approval process and preserve the fix parent and round.
