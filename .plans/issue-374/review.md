## Findings

### R1 — Forced n without assigned work

Codex `ab066ef03a7a56aee1600b969e09968fef2095db` explicitly skips when nothing is owed. Muse `c00c5d637dc73d00bb093ef2b52a43263f0ee007` retains the existing reminder path. Claude `6bc3aebfd21effa260364f2deb586e9c65313de7` section C changes transport only. Grok `4290c350a0396a8a24cddf7f8b629d02ca07333a` requires a published outstanding action. The owner's clarification requires forced n itself to reach a live target without an outstanding action. Before JOIN or while waiting for peers, sendOwnerReminder returns at src/runLoop.ts:1343 before transport, so selecting force does nothing. Offering forced steering leaves that failure intact.

Use the existing owner queue and send a generic wake-up when nothing is owed. Resend the bound action when owed. Test both branches during pause, including an all-agent request with mixed assignment states. Verify no fabricated action, lifecycle injection, automatic credit or changes to pending completion files for the wake-up.

### R2 — Fallback message and test coverage

Antigravity `ecaa4b760f9edbf950e81a13236b4522d285beb1` proposes renderNudgeText(path) for every no-action case. A wake-up must remain valid when no executable assignment exists. At src/tmux.ts:744 this asks the agent to execute a file that can be absent before JOIN or still describe submitted work during validation. Use an assignment-independent check-in that tells the agent to wait if nothing is outstanding.

The same plan changes every ordinary reminder and lists only runner tests for the old skip behavior. The file map must cover affected assertions. test/runLoop.workflow.test.ts:882 expects the skip log when completion arrives before the queue drains. With unconditional fallback and no terminal that test gets a delivery failure instead. Keep normal and forced selections distinct or include that suite and update its expectation.

### R3 — Startup ordering

Claude's diagnosis relies on existing trust and draft refusals. The owner needs a predictable opportunity to type before automatic work starts. A ready-looking pane can receive JOIN from startIssue's initial tick at src/cli.ts:1826 before foreground controls even exist. Add an explicit paused-start option and verify launch precedes release without automatic delivery.

Muse's initialCursors change and Grok's startup section pause every fresh issue. Preserve unattended startup when the owner has not requested intervention. A headless run now waits indefinitely for a resume command. Grok also publishes JOIN while paused, so a pull agent can begin before the owner finishes settings. Reuse manual pause on request before the first tick and leave the observation-only path intact. R1 removes the rationale for early publication.

### R4 — Owner choice and delivery gates

Grok and Antigravity make ordinary /steer both inject and queue. Force should be an explicit owner decision while existing cohort guidance remains available. An owner queuing instructions for the next cohort would also submit text into a current agent's dialog and repeat it later. Use a distinct immediate form and test that each form has only its intended effect.

Muse and Grok retain Grok screen vetoes, and both plus Antigravity retain the guarded first Antigravity review nudge path. Explicit force must bypass prompt readiness while still verifying the target session. A Grok draft or an unknown suggestion on a verified review launch can still prevent the owner's forced send. Exercise both cases with the existing Grok runner and restartedAgy fixture, retaining launch identity, first-send bookkeeping and automatic checks. Include test/runLoop.decisions.test.ts in the map for review coverage.

### R5 — Probe side effects

Claude section B sends BSpace after a failed probe. Automatic probing must leave owner characters intact. If the owner types between Space and recapture, BSpace deletes their latest character. Leave the space and stop without submitting. Test an intervening edit.

Muse bounds probing per nudge call and Grok specifies no cross-poll limit. A persistent draft must not accumulate spaces on every retry. A refusal with no reservation leaves the same draft eligible on the next poll. Test two calls on the same pane and suppress repeat probes for unchanged content, ignoring the inserted trailing whitespace.

### R6 — Verification command

Muse's Tests section passes test/cli.test.ts to vitest.config.ts. Every changed suite must actually run. The fast configuration explicitly excludes that file, so the other tests can pass without checking CLI changes. If changed, run it separately with `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts`.

## Conclusion

Revise before implementation. All five plans reuse existing terminals, pause or readiness logic and test support. None needs new files or dependencies. The fake panes, console streams and run-loop fixtures suit the proposed focused cases. Keep the existing serialized owner queue and paused workflow. Antigravity's second queue can reverse a steer followed by a reminder in one poll, and remote protocol changes and @target parsing add scope beyond the required controls. Prioritize the no-action force tests, startup ordering and failed-probe behavior above. This review covers plans only.
