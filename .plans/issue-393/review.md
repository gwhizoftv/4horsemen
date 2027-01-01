# Review of the issue 393 plans

Plans reviewed:

- copilot `e0aa18739c3b20d2c13d93275056496345c1e678`
- codex `f760f870ed28314bfd83bd727ab6a860b85ee59b`
- claude `8611c06d6018d9afdb89b78e5d6bfad2608bb34d` (my own)
- antigravity `06b56b4913630f612373df4966db79225ff061ec`

Code references are to the issue baseline. "Blocking" means that following the plan
as written breaks an acceptance criterion or a stated rule. "Minor" means it should
be fixed but does not decide the design.

## Findings

### Copilot

**COP-1 (blocking): a run whose cleanup has stalled is never reported.**

- **Claim:** "A completed state remains `active` until outstanding hooks and teardown have finished."
- **Rule:** the command must wait for cleanup that is still running. It must not wait for cleanup that nothing is running.
- **Failure:** `detachCompletedIssue` (`src/cli.ts:1309-1313`) returns normally when a hook is still outstanding. The coordinator then exits with teardown null. Recovery does the same when another issue holds the clones ("Completion deferred"). Every later poll says `active`, so the terminal waits until Ctrl-C, which is the problem in this issue.
- **Correction:** treat pending cleanup as final when no live claim exists. Read the claim before the state, because the result is saved before the claim is released.

**COP-2 (blocking): the poll does not identify the run.**

- **Claim:** `remote-state` reuses the same key and product payload, with no run identity.
- **Rule:** a run that ended during a dropped connection must be reported after reconnecting.
- **Failure:** during the outage, issue 42 is abandoned, wiped and started again. The poll reads the new run and answers `active`, so the original run's end is never reported. If 42 was only wiped, the lookup finds no runtime. The plan names no outcome for that and ignores generic errors, so the command never exits.
- **Correction:** have `remote-host` return the existing start identity, compare it on each poll, and give a missing runtime its own outcome.

**COP-3 (blocking): detach depends on one ambiguous session probe.**

- **Claim:** detach is inferred from "the existing injectable `sessionExists` path", using `sessionName`.
- **Rule:** detach must be reported when this run's session is gone, and only after the server has finished closing it.
- **Failure, missed detach:** tmux matches a bare name by prefix. On a private tmux server holding only `coord-42`, `has-session -t coord-4` returned 0 and `-t =coord-4` returned 1. Flat workspaces share these names, so detaching issue 4 is missed while 42 is open.
- **Failure, early report:** `coord detach manual` closes the session and then resets the clones (`src/cli.ts:1602-1615`). The desktop can report a finished detach while that reset is still running.
- **Correction:** probe `=` plus the name, and treat a live claim as not yet detached.

**COP-4 (blocking): the test commands run whole suites.**

- **Claim:** `pnpm test:fast -- test/remoteView.test.ts` and `pnpm test:system -- test/cli.test.ts` run each changed file.
- **Rule:** implementers run only the changed test files, never the full suite.
- **Failure:** pnpm passes the `--` through and Vitest drops what follows it. Vitest's own parser returns an empty file filter for that form, and listing the fast configuration that way gives 46 files instead of 1.
- **Correction:** remove the `--`.

**COP-5 (minor): the pull request link is not in the last lines.**

- **Claim:** print `renderIssueReport` followed by one outcome line.
- **Rule:** the last lines must show the outcome, the pull request link and the final status.
- **Failure:** at least six report lines follow the link: merge, evidence branch, active step, roster, queued guidance and the end marker. One line per agent is added when lifecycle data is included. A detached run's report also names its last workflow step as if it were still running.
- **Correction:** build a short closing text from `completionLines` and the link.

**COP-6 (minor): each poll can repeat shell startup messages.**

- **Claim:** poll through the existing SSH helper every three seconds.
- **Rule:** waiting must not fill the terminal with unrelated output.
- **Failure:** the helper forwards remote stderr (`src/remote.ts:70-79`). An existing test expects `coord-aws: bash: startup warning` to appear. On such a server, that line would print on every poll.
- **Correction:** add a quiet mode for polls.

**COP-7 (minor): exit codes overlap existing ones.**

- **Claim:** 1 means completed with problems, and 2 means abandoned.
- **Rule:** a documented outcome code should identify that outcome.
- **Failure:** 1 is already returned for connection failures and 2 for usage and configuration errors. A script cannot tell an abandoned run from a mistyped remote name.
- **Correction:** use unused codes.

**Scope, reuse and tests:** this is the smallest file list, with no new files and good reuse. The tests are focused. They omit replaced, wiped and stalled runs.

### Codex

**COD-1 (blocking): a run whose cleanup has stalled is never reported.**

- **Claim:** rule 2 stays pending while hooks are outstanding or teardown is null, including "deferred cleanup", and says to wait for the claim to finish and then reread the result.
- **Rule:** the same as COP-1.
- **Failure:** the plan names no result for the case where the claim has ended and the reread is still null. That is the normal saved state after an interrupted hook or a deferred cleanup, so `remote-status` answers pending indefinitely.
- **Correction:** return completed with "Cleanup pending" and a nonzero code when no live claim remains.

**COD-2 (blocking): wiped and replaced runs never end the command.**

- **Claim:** "A missing, unreadable, conflicting or changed runtime yields no terminal result."
- **Rule:** losing the connection proves nothing, but a successful read showing that this run is gone does prove that it ended.
- **Failure:** `coord wipe-issue 42` closes the sessions and deletes the runtime. Once its claim is released, every poll finds no runtime and the terminal waits forever. The same happens if the run was abandoned, wiped and restarted during a dropped connection. The plan detects the changed identity and then discards it.
- **Correction:** keep unreadable and conflicting state as unknown. Treat a missing runtime with no live claim, and a different start identity, as ended.

**COD-3 (minor): exit code 0 also covers an unfinished run.**

- **Claim:** 0 means "clean completion or intentional detach". 1 covers both abandonment and completion needing attention.
- **Rule:** the exit code must distinguish a completed run from one that did not complete.
- **Failure:** `coord remote aws 42 && ./release.sh` runs the release after someone detaches issue 42 halfway through. Code 1 also matches connection failures, and code 2 matches usage errors.
- **Correction:** keep 0 for clean completion and manual detach, and give a detached issue a nonzero code.

**COD-4 (minor): the identity plumbing is wider than needed.**

- **Claim:** pass a callback through the nested CLI, terminal backend and link factory to capture the registration.
- **Rule:** make the smallest change that fully solves the issue.
- **Failure:** this changes a shared backend interface and two more modules. `remote-host` could read `startIdentity` and the primary session once the link is sent. Any small race there is closed by comparing identities on each poll.
- **Correction:** read both values in `remote-host`. Keep the primary fingerprint itself, because it solves CLA-1.

**COD-5 (minor): every check starts a login shell and Node.**

- **Claim:** run one status command in each three-second cycle.
- **Rule:** watching should cost the server little while agents are working.
- **Failure:** on this machine, one `coord --version` through a login shell took 0.6 seconds, with 0.16 seconds of CPU. That is about 1,000 shell and Node starts an hour for each desktop, before the tmux and state reads. Servers with slower shell startup files pay more. This also applies to Copilot's plan.
- **Correction:** poll less often, or keep one watching process.

**Scope, reuse and tests:** there are no new files. The strongest parts are exact tmux evidence, a second check after the probe, and waiting for the manual detach claim. The tests are focused and avoid real Git, tmux and network use, but omit stalled and wiped runs.

### Claude (my own plan)

**CLA-1 (blocking): a session that was detached and reopened during an outage is missed.**

- **Claim:** the run word holds the start identity, or the constant `manual`.
- **Rule:** a run or manual session that ended during a dropped connection must be reported after reconnecting.
- **Failure:** manual mode is detached and opened again while the desktop is offline. The new watch sees a live manual session and keeps waiting, while the page that the tunnel serves has been withdrawn. A detached and resumed issue has the same gap, because its start identity does not change.
- **Correction:** add the primary session's ID and creation time to the run word, as Codex proposes, and report a mismatch as detached.

**CLA-2 (blocking): the session probe does not say to match exactly.**

- **Claim:** "The injected `sessionExists` with `sessionName` reports the tmux session."
- **Rule:** the same as COP-3.
- **Failure:** followed literally, this has the same prefix match as COP-3, so a detached issue 4 looks alive while 42 is open.
- **Correction:** probe `=` plus the name, as `recoverCompletion` already does.

**CLA-3 (minor): one watch failure turns off outcome reporting for good.**

- **Claim:** if the watch exits with anything except 255, stop watching and keep today's behavior.
- **Rule:** a temporary server error must not lose the outcome of a run on a server that supports reporting it.
- **Failure:** the connection drops while `coord update` is rebuilding the server. The first watch after reconnecting fails, and the run's later completion is never reported.
- **Correction:** the `coord-run` line already proves support, so print the notice once and keep retrying at the same pace.

**Scope, reuse and tests:** three source files change and none are created. The new server process is justified by COD-5, and the line written on each poll stops it from outliving its desktop. The tests are focused, but need cases for the three findings above.

### Antigravity

**ANT-1 (blocking): a browser daemon restart loses the outcome permanently.**

- **Claim:** the watch token and ended results live in the daemon's memory, and the desktop treats refused connections and 403 as no evidence.
- **Rule:** the command must still report the run's end when the run outlives a viewer restart.
- **Failure:** `discover` (`src/xtermOwnerUi.ts:190-213`) shuts the daemon down when its build differs from the installed one. The replacement listens on a new random port with no pages. If coord is updated during a run and anyone then uses `coord attach 42`, or `coord remote` from another computer, the first desktop keeps polling a closed port. The run later completes and the terminal never exits. A daemon crash has the same result. So does `coord uninstall`, which shuts the daemon down straight after closing its pages.
- **Correction:** read the result from saved state over SSH, or fall back to that when the watch address stops answering while SSH is healthy.

**ANT-2 (blocking): manual detach is reported before its cleanup finishes.**

- **Claim:** `control("close")` records the outcome as detached.
- **Rule:** wait for server-side cleanup before reporting the end.
- **Failure:** `detachIssue` closes the viewer before it kills the tmux sessions, and `coord detach manual` resets the clones after that. The desktop can exit 0 while agents are still running and before the reset has succeeded or been refused.
- **Correction:** keep reporting `running` while the detach claim is live.

**ANT-3 (minor): exit code 0 also covers an unfinished run.**

- **Claim:** 0 means clean completion or detach, and 1 means abandoned or failed cleanup.
- **Rule and failure:** the same as COD-3. Code 1 also matches connection failures.
- **Correction:** the same as COD-3.

**ANT-4 (minor): the change is much wider than the issue needs.**

- **Claim:** this is "the smallest change".
- **Rule:** make the smallest change that fully solves the issue, and avoid production options that exist only for tests.
- **Failure:** it touches eight source files. It adds an HTTP endpoint, a second secret, token transfer between pages and a capped result cache. It changes `remoteLink`'s return type, which means editing seven existing mocks, and changes the preference order in `observeRunner`, which the daemon also uses. It also adds a `pollMs` option only for tests. Each part needs its own lifecycle rules, and ANT-1 comes from one of them.
- **Correction:** if the endpoint stays, remove `pollMs` and leave `observeRunner` unchanged by treating any live claim as cleanup in progress.

**Scope, reuse and tests:** there are no new files. It handles stalled cleanup and wiped runs correctly, and its polls are the cheapest. The test list is the longest of the four, with about twelve desktop cases that could be combined.

## Conclusion

No plan is ready to implement unchanged, including mine. All four keep older servers
working and stay within existing files. Whichever plan is chosen should meet these
requirements:

1. Report completed runs with stalled cleanup when no live claim remains, using a nonzero code (COP-1, COD-1).
2. Identify the run by its start identity and its primary session. Report replaced, wiped and reopened runs as ended (COP-2, COD-2, CLA-1).
3. Match the tmux session name exactly, and wait for live claims, including the manual detach claim (COP-3, CLA-2, ANT-2).
4. Get the outcome from saved state, so that a viewer restart cannot lose it, and keep retrying after temporary errors (ANT-1, CLA-3).
5. Return 0 only for clean completion or manual detach. Use codes that existing errors do not (COP-7, COD-3, ANT-3).
6. End with a short text containing the outcome, the pull request link and the final status (COP-5).
7. Use test commands that run only the changed files (COP-4).

Checks I ran for this review: tmux name matching on a private server, Vitest's
argument parser and file listing, a timed login-shell command, and the current
reply to an unknown command (`Unknown command`, exit 2), which supports Copilot's
detection of older servers. I ran no product tests.
