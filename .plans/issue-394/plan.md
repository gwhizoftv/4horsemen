# Issue 394 — Close unattended sessions safely

## Exact File List to be changed or deleted

- `src/cli.ts` — share scoped detach, handle abandonment and quit, discover leftovers, check paused runs and update help.
- `src/coordinatorRunner.ts` — extend existing claim conflict checks to overlapping clone sets and expose workspace activity for discovery.
- `src/interactive.ts` — add the quit choice and route confirmed cleanup through the existing stop callback.
- `src/githubIssue.ts` — query current issue and merge evidence through CommandRunner.
- `src/xtermDaemon.ts` — expire idle servers in the existing polling cycle.
- `test/cli.test.ts`, `test/interactive.test.ts`, `test/xtermDaemon.test.ts` — cover the respective lifecycle boundaries below.
- `docs/coord-driver.md` — document what stays open, saved state, clone handling, prompts, recovery commands and reopening a report for each exit path.

No deletions.

## Exact file list to be created

None. The existing command, runner, viewer and test modules own these behaviors.

## Reuse and Scope

1. Extract the scoped terminal call from explicit detach in runCli. Use IssueRuntimePaths, readStartState, all original agent IDs, issueTerminalWorkspace and TerminalBackend.detachIssue with normal close semantics. Keep detach dry-run and missing-runtime handling intact. For hosted self-cleanup stopAgents and close owner views before removing the control session last, as in detachCompletedIssue. Preserve successful completion's finish/report, outstandingHooks and readyClones handling. Never run clone preparation, wipe, reset, clean or checkout on abandon, stale cleanup or quit. Read each saved clone's symbolic branch with Git and report agent, path and branch when off baseBranch, detached or unreadable. Leaving even clean branches in place protects local commits.
2. For explicit abandon and owner answers choosing abandon, use mutateCursorsState/appendJournal or applyOwnerAnswer once. Preserve logs and state. Skip duplicate transitions on retry and refuse to reclassify completed work. Let a live coordinator drain its tick and handle abandoned state at runForeground exit, including interactive answers. External cleanup must coordinate with currentRunner, stopRunner and claimRunner as detach does, never wait on itself, and recheck the run identity and state under claim before teardown. If the runner already exited, perform cleanup directly under claim. On timeout, incomplete close or backend failure retain the recorded decision, report the failure and exact scoped detach retry, and return nonzero. Missing sessions are success.
3. In startInteractiveSession outside line editing, q opens “Close agents too? [y/N]”. Enter or n keeps panes, y requests detach without abandonment. Consume the choice before ordinary key dispatch. Preserve interrupt, EOF, error, abort and signal handling even during the prompt. Pass a distinct stop reason through runForeground, abort once and wait for session.settled and loop drainage before closing. Keep ordinary quit's existing last-tick behavior. Print how to detach when agents remain.
4. Reuse assertNoAutomatedSession's workspace enumeration, listIssueNumbersInWorkspace, matchesConfig, matchingLegacyIssues, workspaceUiIdentity, sessionName and sessionExists. Factor a read-only inventory for owner commands after workspace resolution and before start/resume can prepare clones or launch panes. Include runner records even without a session or start file. Keep manual and same-issue checks. Verify workspace, issue, terminal group and saved identity before offering to close exact sessions. Skip ambiguous flat or foreign targets. Never infer ownership from a prefix alone.
5. In publishClaim preserve publish-before-scan, exact token exemptions, handover and release. Carry canonical resolved clone paths on start/coordinator RunnerRecord intents from selected config or saved agents. Scan records(root, null) for other issues' live start/coordinator contenders as well as existing same-issue and global conflicts. Compare real paths with normalized absolute fallback for missing paths. For older records derive paths from saved state, failing closed on unknown overlap within the workspace. Include matching legacy roots in the preflight and claim checks, keep protection through hosted handover and direct run. Name conflicting issue and PID before any destructive step, even if tmux is absent. Allow disjoint runs. Preserve existing same-issue follow behavior.
6. List other issues' leftover sessions together before starting. For a session without a live runner after a crash or deliberate stop, offer close, resume via the existing numbered issue path, or leave alone. Resume replaces the requested start. Block reuse of occupied clones on refusal. Recheck ownership under the target detach claim after confirmation and refuse a newly live owner. On the next workspace owner command including status, surface the same recovery once, without recursive prompts, intercepting explicit cleanup, or disturbing hook, machine-output or handover paths. Keep diagnostics on stderr. For noninteractive use print shell-quoted commands such as `coord detach 12 --coord-runtime <root>` and `coord 12 --coord-runtime <root>` with actual selectors, without implicit changes. Explicit abandon still authorizes its own cleanup.
7. On owner inspection or reentry of a paused run, including one with a live coordinator, use the existing authenticated GitHub runner and saved repository/issue to check issue state and merged PR evidence tied to this run (recorded PR or exact final commit associated with a merged PR into the saved base). Report the evidence and ask separately to abandon and clean up. Revalidate run identity and paused state before applying consent. Decline, absent TTY, unknown GitHub state or unrelated PR leaves the workflow intact. Print the scoped abandon command when applicable. Never infer termination from pause, holds, owner questions or missing runner. Ended state already excludes the run from unfinished hook attribution.
8. In serve reuse poll, current, samePrimary, heartbeat, injected now and idempotent stop. After polling, count live workspace runners and scoped manual/issue tmux sessions even without a feed, connected sockets including finished reports, pending launches and in-flight registrations. Retain the daemon on uncertain probes. Ignore disconnected finished cache entries once launch credentials expire. Require a short continuous idle grace covering startup/reconnect, reset on activity and recheck immediately before stop so a concurrent registration wins. Use the existing instance-checked record removal and lazy daemon launch. Rebuild finished reports from durable state on reopen. Leave SSH tunnel management to #393.

## Tests

- In `test/cli.test.ts` reuse setup, issueRuntimePaths, injected TerminalBackend, confirm, makeRunLoop and fixtureGit. Exercise abandon twice with a dirty clone and local commit, asserting unchanged contents/HEAD, branch diagnostic, retained journal, single transition and exact scoped close. Cover answer-driven abandon through the existing owner question fixture. Extend foreground control tests to assert detach only on yes and update the existing isolated hosted tmux quit case to send Enter and verify default survival.
- In the same file use two saved issues and stub sessionExists. Verify stale close precedes start, a live claim sharing a clone blocks before mutation even without panes, and a foreign session survives. Simulate a crash by leaving the session without a live claim. Exercise status recovery with resume and non-TTY guidance. Stub GitHub responses for closed/declined and merged/accepted paused runs, asserting only acceptance ends the run. Reuse existing claim fixtures for concurrent start protection.
- In `test/interactive.test.ts` extend the existing send and terminal restoration cases for q then Enter, n and y, including interruption while choosing. Adjust bare q expectations. Keep edit and paste coverage.
- In `test/xtermDaemon.test.ts` extend serve fixtures with injected clock, TmuxRunner and WebSocket. Check manual activity and an open finished feed each prevent exit, then close the last feed, advance past grace and verify daemon record removal and report reopening. Use only the timer boundaries needed for idle detection.
- Run `pnpm exec vitest run --config vitest.config.ts test/interactive.test.ts test/xtermDaemon.test.ts` and `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts` in full. Run `pnpm typecheck`. No new dependencies, remote repositories or stress loops.

## Alternatives Rejected

A workspace-wide exclusive lock would block disjoint clones. A session-only check misses live headless coordinators. Reusing completion resets for abandonment risks local work. Stopping the server on every detach would disconnect unrelated viewers.

## Risks and Mitigations

Prompts and GitHub calls can outlast the observed run. Compare startIdentity and runner tokens again before acting and fail safely on replacement. Separate closing panes from ending a workflow so crash recovery remains resumable. Keep the existing runner lock order and release temporary claims in finally blocks. Preserve explicit retry instructions when only part of teardown succeeds.

## Conclusion

Use the existing runner and terminal lifecycle to close precisely the authorized sessions, retain evidence and local work, prevent concurrent clone use and retire the viewer when its last user leaves.
