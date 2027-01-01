# Plan review — issue 394

Plans reviewed:

- codex `8c9416295ae5b609071f88337a14036c3fc8c1ee`
- claude `8725f0f40fd6865e9c58ed6665a2076c3f28b47f`
- antigravity `39b5f82168f1788b896723d61c8f5c442f06a26a`

I read the baseline code and ran three small checks, named where they are used. I
did not run any product suite.

## Findings

### Codex plan

**X1. Clone conflicts inside `publishClaim` break joining and finished reports (blocking).**

- Claim: item 5 extends `publishClaim` so that another issue's live coordinator
  with overlapping clones conflicts with a `start` claim.
- Rule: a command that hosts no new coordinator must still work beside another
  issue's run, and `coord N` must only ever join N's coordinator.
- Failure: `coord N` takes its `start` claim in `acquire` before it knows whether N
  is finished. With issue 2 live, `coord 1` on a completed issue 1 would now
  conflict, although today it shows the report and defers cleanup.
  `acquire` also treats any `Occupied` coordinator as the one to join
  (`src/cli.ts:1746-1758`), so `coord 1` on an unfinished issue would set `joined`
  to issue 2's record. Existing cases in `test/cli.test.ts` cover the finished
  path ("resumes remote teardown after publication", "finishes hooks offline
  before claiming clones"). Their issue 2 claim has no saved state, so "failing
  closed on unknown overlap" refuses it.
- Correction: leave `publishClaim` alone. Check overlap after the claim is held,
  only when about to host an unfinished run.

**X2. Exact session ownership is required, but the files that decide it are not listed (blocking).**

- Claim: item 4 says "Never infer ownership from a prefix alone". The file list
  omits `src/tmux.ts` and `src/detachIssue.ts`.
- Rule: cleanup closes only sessions of the workspace and issue being cleaned.
- Failure: numeric teardown goes through `listIssueSessions`, which accepts any
  name starting with `coord-N-` (`src/tmux.ts:1968-1979`). Abandoning issue 2 in a
  flat workspace also kills another workspace's `coord-2-other`. The implementer
  cannot fix this within the approved files.
- Correction: list both files and match exact primary and link names for numeric
  issues, as manual mode already does.

**X3. The example recovery commands do not run.**

- Claim: item 6 prints commands "such as `coord detach 12 --coord-runtime <root>`".
- Rule: without a terminal, coord prints the exact cleanup command.
- Failure: I ran that form on the baseline. It exits 2 with "`--coord-runtime`
  needs `--config`". `coord 12 --coord-runtime <root>` uses the same resolver.
- Correction: print `--config <path> --coord-runtime <root>` for `detach` and
  numbered commands.

**X4. Some hand merges are missed.**

- Claim: item 7 accepts only a recorded PR or the "exact final commit associated
  with a merged PR".
- Rule: when a paused run's work is merged, coord says so and offers to end it.
- Failure: a run pauses at the code ballot, before it has a final commit or a PR.
  The owner merges `issue-N/codex` and leaves the issue open. Neither test matches,
  so the run stays open with no offer.
- Correction: also match merged PRs whose head is one of this run's issue branches.

### Antigravity plan

**A1. Unscoped prefix matching remains, and discovery makes it worse (blocking).**

- Claim: "Keep `src/detachIssue.ts` unchanged", with leftovers found through
  `discoverCoordIssues` and `sessionExists(name)`.
- Rule: cleanup closes only sessions of the workspace and issue being cleaned.
- Failure: take workspaces `app` and `app-2`, where only `coord-5-app-2` exists.
  `discoverCoordIssues` for `app` matches it, because its pattern allows a `-`
  after the namespace. `sessionExists("coord-5-app")` is then true: in an isolated
  tmux server, `has-session -t coord-5-app` returned 0 with only `coord-5-app-2`
  present, while `=coord-5-app` returned 1. Accepting the offer kills the other
  workspace's agents. Flat workspaces have the fault described in X2.
- Correction: probe with `=`, match exact names in teardown, and find issues only
  from this workspace's runtime directories.

**A2. Crash recovery can block the command that resumes the crashed run (blocking).**

- Claim: without a terminal, `handleWorkspaceCrashRecovery` returns an error for
  `coord <N>`, `run` and `resume`. The tests list `coord <same>` among these.
- Rule: resuming a run is an existing behavior that must keep working. `coord N`
  is the owner's request to resume N.
- Failure: issue 5's coordinator crashes. A script runs `coord 5`, which resumes it
  today. Under this plan it refuses and prints `coord 5` as the resume command, so
  repeating it never succeeds.
- Correction: exempt the run named by a command that will resume it.

**A3. The stated test command skips `test/cli.test.ts`.**

- Claim: `pnpm vitest run test/interactive.test.ts ... test/cli.test.ts`.
- Rule: each changed test file must run in full.
- Failure: the default config excludes `test/cli.test.ts`. I listed the files it
  collects for that filter, and the CLI file was absent without any error. Most of
  this plan's coverage would appear to pass without running.
- Correction: run it with `--config vitest.system.config.ts`.

**A4. Closing a stale session does not claim that issue.**

- Claim: `assertNoOtherIssueSessions` closes each session with
  `terminalBackend.detachIssue`. Only the crash path takes a `detach` claim.
- Rule: teardown must hold the target issue's claim, as `coord detach` does.
- Failure: while the prompt for issue 1 is open, `coord 1` resumes it in another
  terminal. Answering yes then kills the newly live coordinator and its agents.
- Correction: after the answer, recheck and close under
  `claimRunner(root, issue, "detach")`.

**A5. Two idle-exit mechanisms are more than the issue needs.**

- Claim: a five-second timer plus a `check-idle` operation. The second part adds
  `ignoreTokens`, `lastFeedClosedAt`, new backend methods and a call in `runCli`'s
  `finally`.
- Rule: make the smallest change that fully solves the issue.
- Failure: the timer alone stops an unused server within seconds. `check-idle`
  adds changes in `src/terminal.ts` and `src/xtermOwnerUi.ts` and a synchronous
  child process, limited to 4.5 seconds, after teardown. None of it leads to a
  different end state.
- Correction: keep the timer and drop `check-idle`.

### Claude plan (my own)

**C1. Starting continues when the owner leaves another issue's agents running (blocking).**

- Claim: "Declining to close a stale session does not block the start."
- Rule: two runs' agents must not work in the same clones. The issue gives this as
  the reason leftover agents matter.
- Failure: issue 1's agents remain open with approvals relaxed. An unattended
  `coord 2` prints a warning, switches the same clones to `issue-2/*` and launches
  more agents there. An issue 1 agent that is still working can then edit or commit
  on issue 2's branch.
- Correction: if clones overlap, refuse after a decline or without a terminal, and
  print the cleanup command. Both peer plans refuse here, and manual mode already
  does. Disjoint rosters may continue.

**C2. A coordinator that dies from an error is not reported as crashed.**

- Claim: crashed means the log has no `[coord exit N]` line.
- Rule: after a crash, the next command reports the leftover agents.
- Failure: an error thrown in the loop is caught by `runCli`, which logs exit 2.
  `coord status` and `coord attach` only report crashes, so they say nothing while
  the agents keep running.
- Correction: also count logged exits other than 0, 130 and 143, as the antigravity
  plan does.

**C3. Closing a leftover can stop a run that has just resumed.**

- Claim: the leftover offer calls `closeIssue`, which stops a live coordinator.
- Rule: consent to close a leftover covers only the stopped run that was shown.
- Failure: issue 1 is resumed from another terminal while the prompt is open.
  Answering yes sends SIGTERM to the new coordinator and closes its agents.
- Correction: for leftovers, refuse if a live owner now exists. Only explicit
  `detach` and `abandon` may stop one.

### Scope, reuse and tests

- No plan creates files or adds dependencies, and all three reuse the existing
  runner claims, terminal teardown and prompts.
- Codex has the smallest file list, but X2 shows it is two files short.
- Antigravity has the widest scope. Returning clean, pushed clones to base is
  careful and allowed by the issue, but not required by it. A5 is avoidable.
- Claude fixes the prefix fault and covers quit, crash and abandon against real
  tmux. Codex's real tmux coverage is limited to the default quit answer, although
  `q` then `y` makes the coordinator close the session that hosts it.

## Conclusion

None of the three plans should be implemented as written. The blocking items are
X1 and X2 for codex, A1 and A2 for antigravity, and C1 for claude.

The claude plan needs the smallest corrections: C1 to C3 change conditions within
files it already lists. It already has exact session matching, and its overlap
check runs after the claim. A revision should take C1's refusal from both peers,
C2's exit codes from antigravity, and C3's recheck from codex.
