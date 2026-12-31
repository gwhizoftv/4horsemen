## Findings

I reviewed the three exported plans for issue 326.

- Codex `3d65ba1dcfc35e8c36524e5ecf780fc2d2d799d6`
- Antigravity `e8563b4aeba8be58a58db7fb2bb742c5844c9606`
- Claude `02f8af9eeb8465b1965b6d970f7cd3353b56ef23`

1. **All three plans save successful probes against the version read at issue start** (Codex lines 34–38, Antigravity 23–24, Claude 19–24). The coordinator must know the version of the process that earned the reusable result. Suppose version A fails, the agent updates and restarts into B, and B passes. The only version read was A (`src/cli.ts:1782`). Saving B's success under A lets a later start on A skip the probe despite A's failure. Keep reporting fresh observations and evicting failures, but skip positive cache writes after session replacement unless coord independently observed the replacement version. Exercise this sequence with the existing lifecycle fixture.

2. **All three plans use the existing policy binding to decide reuse.** A guard known to be unable to run its policy check must prompt a fresh diagnostic. A restored clone can have unchanged shim bytes but lose executable permission. The binding still matches (`src/shellGuard.ts:21–31`), yet the hook cannot run the shim (`src/shellGuard.ts:292–301`). Startup can then warn that the shim is unusable and simultaneously report an active guard and skip the probe. Require an executable shim for reuse and live confirmation. Cover the permission-only change in a temporary fixture.

3. **Claude's “Start at the plan” and Antigravity's opening cursor and unchanged evidence checks** (lines 10 and 65) drop the participation check for new runs. Folding join into planning should preserve acknowledgment of the current agent, issue, session, baseline and automation digest. On an existing issue branch, a completion naming a reachable plan from an earlier configuration can pass the Markdown and path checks without any acknowledgment of the new digest. Compare `src/prepareAgentBranch.ts:132–147` and `src/evidence.ts:718–743,761–767`. Bind the first plan to the current participation values in the same submission. Keep legacy and revised plans readable.

4. **Antigravity's coverage fallback** (lines 14–19 and 85) permits reuse after a session change and returns the old shim result. Reuse must end when the harness restarts, and shim resolution belongs to the tool environment that measured it. With no prior failure, replacement clears live evidence while the invalidation flag stays unset. Status can report the old hook as active and the shim as bypassed even though the replacement has a different CLI or PATH. Use the existing retired session list to stop fallback after replacement and report the unmeasured shim as unverified on a hit.

5. **Antigravity's cache write** (line 24) dates verification using `probe.at`. The seven-day window must measure time since the corroborated refusal. The only timing constraint on the matching denial in `src/agentLifecycle.ts:52–57` is that it precede or coincide with the report. If the agent reports the same denial again six days later, an eight-day-old check looks just two days old at the next start. Store the matching denial time and check that a later report alone cannot renew it.

6. **Claude's reporting predicate and startup test** (lines 30–42 and 106) require a session before showing reuse. Startup must explain why a probe was skipped even if the first session event is pending. Coord calls the one-time startup report before the first tick (`src/cli.ts:1853`, `src/runLoop.ts:1432–1451`). A slow handshake leaves the owner with a trust warning and no source issue despite a valid hit. Report the frozen decision and its source separately from pending live activity. Test startup before the handshake without adding a wait.

7. **Antigravity's file map, tests and risks** include backticked runtime names and dotted expressions. The approved set must contain only the intended repository edits. Running `extractApprovedPaths` on the exported plan returned 45 entries for 23 listed files. The extra 22 include `action.md`, `start.json`, `.coord/bin/git` and `cached.version`. This expands what the implementation scope check accepts. Move those examples into Reuse and Scope or remove their backticks and verify exact set equality.

## Conclusion

Revise before implementation. All three designs remove the separate join turn, preserve in-flight joins and freeze probe instructions without changing scheduling. Codex retains participation validation in one submission. Its exact first-line requirement adds a formatting constraint, so the proposed missing and stale binding tests matter. All three need the version and executable checks above.

The single coordinator-owned runtime file is justified by cross-issue reuse. No plan adds repository files or dependencies. The existing start state, mailbox ingestion, locking, run-loop fixtures and consensus integration test fit the issue. Keep the two-issue check for provenance. Antigravity can verify eviction with the existing cache lookup instead of starting a third issue. Claude should reassess both five-tick handoff loops in `test/runLoop.workflow.test.ts` and retain only the ticks needed to observe delivery and detect a duplicate.
