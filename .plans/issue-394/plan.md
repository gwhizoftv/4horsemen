# Plan — issue 394: close agents, sessions and the browser server when a run ends

All ways of ending a run go through one cleanup path: the existing `detach`
path. It already stops the coordinator, claims the issue and closes its
sessions. This plan makes abandon, quit, startup and crash recovery reach it,
and adds an idle exit to the browser server.

Terms used below:

- **Live**: `currentRunner(root, issue)` returns a record.
- **Leftover**: the issue's exact tmux session exists and no runner is live.
- **Crashed**: leftover, and `stoppedConsole(paths)` returns `stopped: true` with
  `exitCode: null` (a log without its `[coord exit N]` line).

## Exact File List to be changed or deleted

No files are deleted.

### `src/cli.ts`

1. **Shared close, `closeIssue`.** Move the body of the `detach <issue>` command
   into a local helper in `runCli`. It keeps the same steps: stop a live
   coordinator with `stopRunner`, take `claimRunner(root, issue, "detach")`, call
   `terminalBackend.detachIssue`. It holds its claim in a local variable and
   releases it in `finally`, so it never replaces the command's own `claim`. It
   returns the outcome, or `null` after printing why nothing was closed. The
   `detach` command calls it and keeps its output and exit codes.
2. **Abandon, `endRun(paths, details)`.**
   - If not already abandoned, set `abandoned: true` and append the `abandoned`
     journal entry, as today. A repeat skips this step.
   - Call `closeIssue`, then `reportClones`.
   - Return 0 when closed. Return 1 when the coordinator is mid-step or starting;
     the run stays abandoned and the output gives the `coord abandon` command to
     repeat.
   - Callers: `coord abandon`, `coord answer <id> abandon` (including an answer
     that was already applied), and the merged-work offer in item 6.
3. **`reportClones(paths)`.** Read-only. Calls `makeAgentClonesBaseReady` with
   `dryRun: true` and no log. Names each clone that is not on the base branch or
   has uncommitted files, says its work was kept, and gives the `reset-clones`
   command with a warning that it discards uncommitted issue-branch work. Abandon
   never switches, resets or cleans a clone.
4. **The coordinator's own exit.** `detachCompletedIssue` currently returns early
   for abandoned runs. Change it to close those too, for an abandon chosen in the
   console or noticed by a running loop:
   - Abandoned: skip the hooks check, pass `finish: false` so the page is revoked,
     call `reportClones` instead of `readyClones`, and write no `teardown` record.
   - Completed: unchanged.
   - Extract its two-step close (`stopAgents`, then the final `detachIssue` that
     ends the host session) so quit can use it. The hosted order is unchanged.
5. **Quit in `runForeground`.** Accept the new stop reason `"close"`.
   - `"close"`: after the loop settles, run the extracted close and print how to
     resume. If the run completed or was abandoned during that last step, call
     `detachCompletedIssue` instead, so clone cleanup is not lost.
   - `"quit"`, `"interrupt"` and `"eof"`: leave agents running and print the
     exact detach command.
   - `"terminate"` and `"error"`: unchanged.
6. **`reviewRuns(workspace, { self, all })`.** Runs before the command takes its
   own claim. It goes through the workspace's issue directories, including
   matching legacy ones, and for each run does the following:
   - **Merged by hand.** For an unfinished run that is paused, has a pending
     owner question or is not live, call `finishedOnGitHub`. If it returns a
     reason, print it and `confirm` ending the run. Yes calls `endRun` with that
     reason in the journal. Anything else changes nothing and prints the
     `coord abandon` command. This check includes `self`.
   - **Leftover agents.** Print the issue, its session and whether the
     coordinator crashed or was stopped. Then `choose`: close the agents, resume
     that issue, or leave them. Close calls `closeIssue`, which keeps the run
     open. Resume runs `coord <that issue>` through `runCli` in place of the
     current command and says so. Resume is not offered for finished runs. Any
     other answer changes nothing and prints the exact `coord detach` command.

   | Command | Leftovers covered |
   | --- | --- |
   | `coord N`, `start`, `run`, `resume --run`, `manual` | All, except N itself |
   | `attach`, `resume` | Crashed only, except N itself |
   | `status` (after its report) | Crashed only, including N |

   Messages go to stderr, so `status` output on stdout is unchanged. It is
   skipped for a hosted child (`handover`), for `remoteReply`, and when
   `COORD_ISSUE` or `COORD_MANUAL` is set, because agent panes set those and an
   agent must not be told to detach a run.
   If ending the run named by the command succeeds, the command stops with 0.
7. **`assertClonesFree(workspace, issue, roots)`.** Runs after the issue claim is
   held, in `startIssue` and in `runIssue` when it is about to host an unfinished
   run (not when joining, and not in the hosted child). It reads live owners from
   `liveRunners`, keeps other issues with purpose `start` or `coordinator`, and
   compares resolved clone paths with every agent in that run's `start.json`.
   Dropped agents count, because completion cleans their clones too. An overlap
   refuses and names the run, its pid, the shared agents and its detach command.
   A live start with no readable `start.json` also refuses. Disjoint `--agents`
   rosters still run side by side.
8. Reuse the issue enumeration now inside `assertNoAutomatedSession` by extracting
   it, so items 6 and 7 and `manual` share one list. Leftover checks use the
   `"=" + name` exact form that `recoverCompletion` already uses.
9. Update the usage text and the `abandon` description.

### `src/interactive.ts`

- `q` opens a `quit` mode: `Also close the agents? [y/N]`. `y` stops with
  `"close"`. Enter, `n`, a second `q` or any other key stops with `"quit"`.
  Esc returns to the console.
- It calls `stop` directly, not through `dispatch`, so a slow command cannot
  block quitting. Ctrl-C, Ctrl-D, EOF and signals still stop at once.
- Pasted text is ignored in this mode, as in `confirm` mode.
- Add `"close"` to the `stop` reasons and update the banner and help.

### `src/coordinatorRunner.ts`

- Export `liveRunners(root)`: `records(root, null)` filtered by `owner` and
  `liveRunner`. It is needed because a starting issue has a claim for minutes
  before it has an issue directory.

### `src/detachIssue.ts` and `src/tmux.ts`

- Issue teardown matches the prefix `coord-N-`. In a flat workspace that also
  matches another workspace's `coord-N-<project>` session, and a namespace `app`
  matches `app-2`. Pass the agent ids plus `control` for numeric issues, as
  manual mode already does, and match exact primary and link names.
- `listIssueSessions` and `killIssueSessions` keep the prefix match only when
  called without ids. Uninstall (`detachAllOwnerUiSync`) is unchanged.

### `src/wipeIssue.ts`

- Pass the union of configured and saved agent ids to `detachIssue`, so exact
  matching does not miss an agent that has since left the config.

### `src/githubIssue.ts`

- Add `finishedOnGitHub({ origin, issue, branches, baseBranch, since, cwd, runner })`.
  It returns a reason string or `null`, using two read-only `gh` calls:
  - `gh issue view N --json state,closedAt`: closed after the run started.
  - `gh pr list --state merged --base <base> --search "merged:>=<since>" --limit 200
    --json headRefName,url`: a head equal to one of this run's issue branches or
    its `-final` branch.
- `since` is `start.createdAt`, so an earlier run of the same issue cannot match.
- A non-GitHub origin, a failure or a 10-second timeout returns `null`. The caller
  wraps the runner with `withGitHubAccount`.

### `src/xtermDaemon.ts`

- In `serve`, record the last time the server was in use. Any control request
  counts. So does any registered page that is unfinished, connected, or has an
  unexpired launch code or pending move.
- The existing two-second timer calls the existing `stop()` after 60 seconds
  without use. Sixty seconds matches the launch-code lifetime and lets a page
  reload. The existing `discoverDaemon` starts the server again on the next open.
- An open finished report keeps the server running. After it exits, `coord N`
  prints the saved report and `coord remote` opens it in a new page.

### `docs/coord-driver.md`

- Add a table of what each ending leaves behind: complete, abandon, quit with
  each answer, Ctrl-C/EOF/signal, detach, crash and merged by hand. Columns:
  agents and tmux, page, clones, saved state, next command.
- Correct the passages on quit, abandon, starting beside other runs, and the
  browser server surviving a closed page.

### Tests changed

`test/cli.test.ts`, `test/interactive.test.ts`, `test/detachIssue.test.ts`,
`test/githubIssue.test.ts`, `test/xtermDaemon.test.ts`, `test/wipeIssue.test.ts`.

## Exact file list to be created

None. Every change fits an existing module and every test fits an existing file.

## Reuse and Scope

| Need | Existing code reused |
| --- | --- |
| Stop, claim and close a run | `stopRunner`, `claimRunner`, `currentRunner`, `TerminalBackend.detachIssue` |
| Close from inside the hosted session | `stopAgents`, `closerFor` and the `detachCompletedIssue` order |
| Tell a crash from a stop | `stoppedConsole` |
| Ask the owner | `confirm` and `choose`, which already answer no without a terminal |
| Find runs and sessions | `listIssueNumbersInWorkspace`, `matchingLegacyIssues`, `matchesConfig`, `sessionExists` |
| Inspect clones | `makeAgentClonesBaseReady` in dry-run mode |
| Start and stop the browser server | `discoverDaemon`, `stop()` and the poll timer |
| Test fixtures | `pausedSoloIssue`, `successfulStartGit`, `fakeLoop`, injected `terminalBackend`, `confirm` and `choose`, and the isolated tmux server test |

Scope decisions:

- "Changes nothing extra" without a terminal applies to offers. An explicit
  `coord abandon` still closes its run there, because that is what was asked.
- Declining to close a stale session does not block the start. The issue asks for
  refusal only beside a live coordinator.
- A hand-merged run is ended as `abandoned`, with the reason in its journal. No
  new state or schema is needed. An abandoned run also stops receiving unrelated
  hook events, because `agentEvent.ts` already skips it.
- #392 can bind its keys to `endRun` and `closeIssue`. Agents left by a drop (#371)
  and SSH tunnels (#393) are not covered here.

## Tests

Each item below includes at least one case that fails on the current code.

**`test/cli.test.ts`**

1. *Abandon.* Injected backend, one local `git init` clone on the issue branch with
   an uncommitted file. The run is abandoned, `detachIssue` is called for that
   issue only, the clone is named, and its file, branch, state and log remain. A
   second abandon returns 0 and adds no journal entry.
2. *Real sessions.* Extend the existing isolated tmux test, "hosts a paused run on
   an isolated tmux server". It already starts one coordinator per mode:
   - `quit` sends `q` then Enter: the session stays and the detach command prints.
   - New `quit-close` sends `q` then `y`: no session remains.
   - New `crash` kills the coordinator with SIGKILL. `coord status` without a
     terminal reports the crash and the exact command, and the session stays.
     `coord detach` then removes it.
   - New `abandon` runs `coord abandon` beside the live coordinator: no session
     remains. The `sentinel` session survives every mode.

   These need real tmux because the coordinator closes the session hosting it.
   Each mode runs once. `abandon` is last, after the completed flag is reset.
3. *Starting beside a stale session.* `choose` returns close, resume, leave and
   `null`. Close detaches only the other issue and then starts. Resume runs the
   other issue and does not start this one. The last two start, detach nothing and
   print the command.
4. *Starting beside a live run.* A `claimRunner(..., "coordinator")` record for
   another issue with a shared clone refuses, names that run and creates no
   runtime. A disjoint roster starts.
5. *Merged by hand.* A paused run with a closed issue: declining leaves state
   unchanged, accepting abandons and closes it. A paused run with an open issue
   and no merged pull request gets no offer.

**Other files**

6. `test/interactive.test.ts`: `y`, Enter and Esc after `q`, and Ctrl-C with no
   prompt. Existing cases that send `q` to stop also send Enter.
7. `test/detachIssue.test.ts`: issue 2 in a flat workspace leaves `coord-2-other`
   and `coord-2-other-claude` running.
8. `test/wipeIssue.test.ts`: a saved agent missing from the config is still passed
   to teardown.
9. `test/githubIssue.test.ts`: closed after start, closed before start, merged
   `-final` branch, unrelated branch, and failed `gh`.
10. `test/xtermDaemon.test.ts`, using the injected clock: the server stays past 60
    seconds with an active registration and with a connected finished report, then
    removes its record 60 seconds after the last one goes. The connected case
    advances in five steps under 15 seconds, because one larger step would trip
    the existing heartbeat timeout.

The implementer runs these six files in full, plus `pnpm lint` and
`pnpm typecheck`:

```bash
pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts test/wipeIssue.test.ts
pnpm exec vitest run --config vitest.config.ts test/interactive.test.ts test/detachIssue.test.ts test/githubIssue.test.ts test/xtermDaemon.test.ts
```

## Alternatives Rejected

- **Return clones to base on abandon.** The completion path discards uncommitted
  issue-branch work, which the issue forbids.
- **Let only the running coordinator clean up after abandon.** It fails when the
  coordinator has already stopped or crashed.
- **Refuse to start beside any leftover session.** This would break unattended
  starts that work today, and the issue asks for an offer.
- **Poll GitHub from a paused coordinator.** It adds background network traffic and
  a prompt that can interrupt typing. The next coord command makes the offer,
  including for a run whose paused coordinator is still live.
- **A cleanup daemon or a new `coord cleanup` command.** `detach` and `abandon`
  already cover both outcomes.
- **Have each ending command shut down the browser server.** It is shared by the
  workspace, so a command could close another run's page or an open report.

## Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| Abandon races with the coordinator's own cleanup | The command waits for the coordinator to exit, then claims the issue. Closing again is harmless. |
| The coordinator is mid-step for over 30 seconds | Nothing is closed, the run stays abandoned, and the output gives the command to repeat. |
| Two issues start at once on the same clones | Each publishes its claim before checking, so at least one sees the other. Both may refuse; a retry then works. |
| A paused or held run is treated as ended | Only the owner's explicit yes ends a run. Closing leftovers keeps it open and resumable. |
| A merge made from an unrelated branch without closing the issue | Coord cannot detect this. The owner can run `coord abandon`. The documentation says so. |
| A crash during coord's own merge looks like a hand merge | The default answer is no, and the message says resuming lets coord finish. |
| GitHub is slow or offline | Calls time out after 10 seconds and the command continues without the offer. |
| The server exits while a page is being opened | The health check before registration counts as use, which restarts the 60 seconds. |
| An idle server is still visible just after a run ends | It exits within about 62 seconds. The documentation gives this delay. |
| Scripts that send only `q` no longer stop the coordinator | They need `q` then Enter, or Ctrl-C. Documentation and help say so. |

## Conclusion

Abandon, quit, startup and crash recovery share the existing detach path, and the
browser server stops itself when unused. No clone is changed without an explicit
command, no run ends without the owner's answer, and no new files, dependencies
or state formats are needed.
