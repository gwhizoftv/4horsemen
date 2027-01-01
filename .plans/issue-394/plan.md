# Plan — issue 394: close agents, sessions and the browser server when a run ends

Abandon, quit, startup and crash recovery all close a run through the existing
`detach` teardown. The browser server gains an idle exit. This revision keeps that
design and corrects how leftover sessions are identified, how a recorded pull request
is checked, and which dead claims count as a crash.

Terms used below:

- **Live**: `currentRunner(root, issue)` returns a record.
- **Leftover**: the issue's exact tmux session exists and no runner is live.
- **Crashed**: a leftover with either of these signs:
  - a dead `start` or `coordinator` claim for that issue. A coordinator running in
    the foreground without a host pane holds a `start` claim and writes no log, and a
    start killed while launching agents leaves the same claim.
  - a log that `stoppedConsole` reports as stopped with `exitCode: null`, or with a
    code other than 0, 130 or 143

  A missing log with no dead claim is not a crash. A clean `coord start` releases its
  claim and leaves that state on purpose.
- **Hosting command**: one that will run a coordinator for issue N: `coord N`,
  `start`, `run` or `resume --run`.

## Exact File List to be changed or deleted

No files are deleted.

### `src/cli.ts`

1. **Explicit detach, `closeIssue`.** Move the body of `detach <issue>` into a local
   helper in `runCli`: stop a live coordinator with `stopRunner`, take
   `claimRunner(root, issue, "detach")`, call `terminalBackend.detachIssue`. The
   claim is local and released in `finally`. It returns the outcome, or `null`
   after printing why nothing closed. `detach` keeps its output and exit codes.
   Only explicit `detach` and a confirmed or explicit end of the run use it.
2. **Leftover close, `closeLeftover(paths, observed)`.** It never calls `stopRunner`.
   - Before the prompt, record `startIdentity` and the session's `primaryIdentity`:
     tmux socket, server, session id and creation time. If the tmux identity cannot
     be read, do not offer to close; print the commands instead.
   - After the owner's answer, take the `detach` claim. An `Occupied` error means
     the run became live: report that and close nothing.
   - Under the claim, read both again. Skip and report the target if either differs
     or cannot be read. This catches a session that was detached and restored under
     the same name while the prompt was open.
   - Then call `terminalBackend.detachIssue`. The run stays open.
3. **End a run, `endRun(paths, details)`.**
   - If not already abandoned, set `abandoned: true` and append the `abandoned`
     journal entry. A repeat skips this step.
   - Call `closeIssue`, then `reportClones`.
   - Return 0 when closed. Return 1 when the coordinator is mid-step or starting;
     the run stays abandoned and the output gives the command to repeat.
   - Callers: `coord abandon`, `coord answer <id> abandon` (including an answer
     already applied), and an accepted merged-work offer.
4. **`reportClones(paths)`.** Read-only. Uses `snapshotCloneReadiness`, whose `head`
   is the clone's actual branch. For each clone off the base branch or with
   uncommitted files, print the agent, path, actual branch or detached HEAD, and
   that its work was kept. Suggest `reset-clones`, with a warning that it discards
   uncommitted work, only for clones still on this run's issue branch.
5. **The coordinator's own exit.** `detachCompletedIssue` also closes abandoned
   runs, for an abandon chosen in the console or noticed by a running loop.
   - Abandoned: skip the hooks check, pass `finish: false` so the page is revoked,
     call `reportClones` instead of `readyClones`, and write no `teardown` record.
   - Completed: unchanged.
   - Extract its two-step close (`stopAgents`, then the final `detachIssue` that
     ends the host session) so quit can use it. The hosted order is unchanged.
6. **Quit in `runForeground`.** Accept the new stop reason `"close"`.
   - `"close"`: after the loop settles, run the extracted close and print how to
     resume. If the run completed or was abandoned in that last step, call
     `detachCompletedIssue` instead, so clone cleanup is not lost.
   - `"quit"`, `"interrupt"` and `"eof"`: leave agents running and print the exact
     detach command.
   - `"terminate"` and `"error"`: unchanged.
7. **Offers, `reviewRuns`.** Runs before the command takes any claim, so dead
   claims have not been swept. It reads the workspace's issue directories and
   matching legacy ones.

   | Command | Leftovers covered | Can ask |
   | --- | --- | --- |
   | Hosting commands, `manual` | All other issues | Yes |
   | `attach`, plain `resume` | Crashed runs, including the named issue | Yes |
   | `status` | Crashed runs, including the named issue | No |

   - For each leftover, print the issue, session, and whether it crashed or was
     stopped. Then `choose`: close, resume that issue, or leave it. Resume is not
     offered for finished runs. It runs `coord <that issue>` through `runCli` in
     place of the current command and says so; that nested call skips the offers,
     so they cannot recurse.
   - A hosting command for a crashed issue N prints a notice and resumes N. It never
     asks or refuses because of N itself, with or without a terminal.
   - `status` prints its report, then notices and commands on stderr. It never
     calls `confirm` or `choose` and changes nothing.
   - No terminal, or an answer to leave it: change nothing and print the close and
     resume commands.
   - Offers are skipped for a hosted child, for `remoteReply`, and when
     `COORD_ISSUE` or `COORD_MANUAL` is set, because agent panes set those. Item 9
     still protects the clones in those cases.
8. **Work merged by hand**, also in `reviewRuns`. Check only unfinished runs that
   are paused, held or waiting on an owner question, and only when the run is the
   one named by the command or has an open session.
   - If `finishedOnGitHub` returns a reason, print it. `status` and commands without
     a terminal add the `coord abandon` command and change nothing.
   - Otherwise `confirm` ending the run. On yes, recheck that `startIdentity` is
     unchanged and that the run is still unfinished and paused or waiting. Then
     call `endRun` with the reason in the journal.
   - After a run named by the command is ended, the command stops with 0.
9. **Refusal, `assertClonesFree(workspace, issue, roots)`.** The single place that
   refuses. It runs once the issue claim is held and before any clone is touched:
   in `startIssue`, and in `runIssue` when it is about to host an unfinished run
   (not when joining, and not in the hosted child). It compares real clone paths
   with every agent in the other run's `start.json`, including dropped agents,
   because completion cleans their clones too. An overlap refuses when the other
   issue has either:
   - a live `start` or `coordinator` runner, named with its pid, or
   - a leftover session, which covers a declined offer, no terminal and a failed
     close.

   The message names the run, the shared agents and the cleanup command. A live
   start with no readable `start.json` also refuses. Disjoint `--agents` rosters
   still run side by side.
10. **Printed commands.** A small formatter prints `coord detach N` and `coord N`
    with shell-quoted `--config` and `--coord-runtime`, as `readyClones` already
    does, because both reject `--coord-runtime` alone. `abandon` uses the existing
    `issueCommand`.
11. Extract the issue enumeration inside `assertNoAutomatedSession`, so items 7 to 9
    and `manual` share it. New session checks use the `"=" + name` exact form that
    `recoverCompletion` already uses.
12. Update the usage text and the `abandon` and `status` descriptions.

### `src/interactive.ts`

- `q` opens a `quit` mode: `Also close the agents? [y/N]`. `y` stops with
  `"close"`. `n` or Enter stops with `"quit"`. Esc returns to the console. Any
  other ordinary key, including a second `q`, redraws the prompt.
- It calls `stop` directly, not through `dispatch`, so a slow command cannot block
  quitting. Ctrl-C, Ctrl-D, EOF and signals still stop at once.
- Pasted text is ignored in this mode, as in `confirm` mode.
- Add `"close"` to the `stop` reasons and update the banner and help.

### `src/coordinatorRunner.ts`

Three read-only exports over the existing private `records(root, null)`:

- `liveRunners(root)`, using `liveRunner`. A starting issue has a claim for minutes
  before it has an issue directory, so directories alone are not enough.
- `deadRunners(root)`: issue numbers of owned `start` or `coordinator` records that
  are not live. It deletes nothing.
- `observeLiveRunners(root)`: the same as `liveRunners`, using the non-blocking
  `inspectRunner` as `observeRunner` does, for the browser server.

### `src/terminal.ts`

- Add the existing `TmuxController.primaryIdentity` to `TerminalAdapter` as an
  optional method, so `closeLeftover` can use it. The method does not change. An
  adapter without it counts as an unreadable identity.

### `src/prepareAgentBranch.ts`

- Export the existing `snapshotCloneReadiness`. Its behavior does not change.

### `src/detachIssue.ts` and `src/tmux.ts`

- Issue teardown matches the prefix `coord-N-`. In a flat workspace that also
  matches another workspace's `coord-N-<project>` session, and a namespace `app`
  matches `app-2`. Pass the agent ids plus `control` for numeric issues, as manual
  mode already does, and match exact primary and link names.
- `listIssueSessions` and `killIssueSessions` keep the prefix match only when called
  without ids. Uninstall (`detachAllOwnerUiSync`) is unchanged.

### `src/wipeIssue.ts`

- Pass the union of configured and saved agent ids to `detachIssue`, so exact
  matching does not miss an agent that has since left the config.

### `src/githubIssue.ts`

- Add `finishedOnGitHub({ origin, issue, pullRequest, branches, commits, baseBranch, since, cwd, runner })`.
  It returns a reason or `null`. All calls are read-only:
  - `gh issue view N --json state,closedAt`: closed after the run started.
  - `gh pr list --state merged --base <base> --search "merged:>=<since>" --limit 200
    --json headRefName,url`: a head equal to one of this run's issue branches or its
    `-final` branch.
  - `gh pr view <url> --json state,baseRefName`, when the run has a recorded
    `publication.url`. It must be a pull request in this repository, merged into this
    run's base branch. The list above is limited, and a squash merge leaves the
    accepted commit out of the base, so neither can stand in for this check.
  - `gh api repos/<repo>/compare/<base>...<sha>`: a status of `behind` or
    `identical` means the current remote base contains that commit.
- `commits` are the distinct product commits this run has accepted or published,
  without the baseline commit. The comparison happens on GitHub, so stale local
  refs cannot hide a merge.
- `since` is `start.createdAt`, so an earlier run of the same issue cannot match.
- Each call fails or times out after 10 seconds as "no evidence". A non-GitHub
  origin returns `null` without calling `gh`. The caller wraps the runner with
  `withGitHubAccount`.

### `src/xtermDaemon.ts`

- `serve` uses its existing two-second timer. It calls the existing `stop()` after
  10 seconds with none of the following:
  - a registered page that is unfinished, connected, or has an unexpired launch
    code or pending move
  - a registration in progress
  - a live runner from `observeLiveRunners(root)`
- A manual session opened in the browser counts as an unfinished page while its tmux
  session lives; `poll` already checks that on the page's own tmux socket.
- Startup, `health`, `register` and a closing connection restart the 10 seconds, to
  cover startup and page reloads. `close`, `finish` and `probe` do not.
- The runner check is asynchronous, so the other conditions are checked again
  immediately before `stop()`. A registration that arrived meanwhile wins.
- The existing `discoverDaemon` starts the server again on the next open. A finished
  report is rebuilt from saved state.

### `docs/coord-driver.md`

- Add a table of what each ending leaves behind: complete, abandon, quit with each
  answer, Ctrl-C/EOF/signal, detach, crash and merged by hand. Columns: agents and
  tmux, page, clones, saved state, next command.
- Correct the passages on quit, abandon, starting beside other runs, and the browser
  server surviving a closed page. Explain that after the server exits, `coord N`
  prints a finished report and `coord remote` opens it in a new page.

### Tests changed

`test/cli.test.ts`, `test/interactive.test.ts`, `test/detachIssue.test.ts`,
`test/githubIssue.test.ts`, `test/xtermDaemon.test.ts`, `test/wipeIssue.test.ts`.

## Exact file list to be created

None. Every change fits an existing module and every test fits an existing file.

## Reuse and Scope

| Need | Existing code reused |
| --- | --- |
| Stop, claim and close a run | `stopRunner`, `claimRunner`, `currentRunner`, `Occupied`, `TerminalBackend.detachIssue` |
| Close from inside the hosted session | `stopAgents`, `closerFor` and the `detachCompletedIssue` order |
| Recheck a run after a prompt | `startIdentity`, `readCursorsState`, `TmuxController.primaryIdentity` |
| Tell a crash from a stop | `stoppedConsole`, `records` |
| Ask the owner | `confirm` and `choose`, which already answer no without a terminal |
| Find runs and sessions | `listIssueNumbersInWorkspace`, `matchingLegacyIssues`, `matchesConfig`, `sessionExists` |
| Inspect clones | `snapshotCloneReadiness` |
| Start and stop the browser server | `discoverDaemon`, `stop()` and the poll timer |
| Test fixtures | `pausedSoloIssue`, `remoteCompletion`, `successfulStartGit`, `fakeLoop`, injected `terminalBackend`, `confirm` and `choose`, the isolated tmux test, and the `serve` fixtures |

Scope decisions:

- "Changes nothing extra" without a terminal applies to offers. An explicit
  `coord abandon` still closes its run there, because that is what was asked.
- The claim protocol does not change. Clone overlap is checked after a claim is
  held, so joining a run and viewing a finished report beside another run still work.
- A hand-merged run is ended as `abandoned`, with the reason in its journal. No new
  state or schema is needed. `agentEvent.ts` already skips abandoned runs, so they
  stop receiving unrelated hook events.
- #392 can bind its keys to `endRun` and `closeIssue`. Agents left by a drop (#371)
  and SSH tunnels (#393) are not covered here.

## Tests

Each item below includes at least one case that fails on the current code.

**`test/cli.test.ts`**

1. *Abandon.* Injected backend and two local `git init` clones: one on the issue
   branch with an uncommitted file, one on another issue's branch. Abandon calls
   `detachIssue` for that issue only. It names both actual branches and suggests
   `reset-clones` only for the first. Files, branches, state and log remain. A
   second abandon returns 0 and adds no journal entry. `coord answer <id> abandon`
   also closes the run. Real repositories are needed because the report reads HEAD.
2. *Real sessions.* Extend the existing test, "hosts a paused run on an isolated
   tmux server", which starts one coordinator per mode:
   - `quit` sends `q` then Enter: the session stays and the detach command prints.
   - New `quit-close` sends `q` then `y`: no session remains.
   - New `crash` kills the coordinator with SIGKILL. `coord status` reports the
     crash and the commands, and the session stays. The printed detach command is
     then run as printed and removes it.
   - New `abandon` runs `coord abandon` beside the live coordinator: no session
     remains. The `sentinel` session survives every mode.

   These need real tmux because the coordinator closes the session hosting it. Each
   mode runs once. `abandon` is last, after the completed flag is reset.
3. *Starting beside a stale session.* `choose` returns close, resume, leave and
   `null`. Close detaches only the other issue, then starts. Resume runs the other
   issue and does not start this one. Leave and `null` refuse, print the command and
   leave runtime and clones untouched. One disjoint roster starts.
4. *Prompt race.* Two cases, each answering close. In the first, the injected
   `choose` takes a coordinator claim for the other issue. In the second, it replaces
   the session: the adapter then returns the same name with a new id and creation
   time, `start.json` is unchanged and no runner is live. Nothing is closed and no
   signal is sent in either case, and the start refuses.
5. *Starting beside a live run.* Another issue's coordinator claim with a shared
   clone refuses, names that run and creates no runtime, even with no session. A
   disjoint roster starts.
6. *Crash signs.* One table, using `attach` for the same issue. Reported: a logged
   exit 2, and a dead `coordinator` or `start` claim with no log. Not reported: a
   logged exit 0, and no log after a clean start released its claim. For the dead
   `start` claim, `coord N` without a terminal still resumes N.
7. *Merged by hand.* A paused run with a closed issue: declining leaves state
   unchanged, and accepting abandons and closes it. `status` prints the command,
   never calls `confirm` and changes nothing. A stopped run that is not paused makes
   no `gh` call. If the run is resumed during `confirm`, a yes ends nothing.

**Other files**

8. `test/interactive.test.ts`: `y`, Enter and Esc after `q`, one mistyped key that
   keeps the prompt open, and Ctrl-C during the prompt. Existing cases that send `q`
   to stop also send Enter.
9. `test/detachIssue.test.ts`: issue 2 in a flat workspace leaves `coord-2-other` and
   `coord-2-other-claude` running.
10. `test/wipeIssue.test.ts`: a saved agent missing from the config is still passed
    to teardown.
11. `test/githubIssue.test.ts`: closed after start, closed before start, merged
    `-final` branch, unrelated branch, and failed `gh`. Also an open issue with no
    pull request whose accepted commit is in the remote base; the runner sees only
    `gh` calls, so local refs are not consulted. Also a recorded pull request that is
    merged but missing from the list, with the issue open and the commit not in the
    base; the same pull request merged into another base gives no reason.
12. `test/xtermDaemon.test.ts`, with the injected clock. The server stays past 10
    seconds with an active manual registration, with only a live runner claim, and
    with a connected finished report. Each uses one 12-second step, which is below
    the 15-second heartbeat limit. After the last one goes, its record is removed. A
    second `serve` on the same root then serves the finished report from saved state.

The implementer runs these six files in full, plus `pnpm lint` and
`pnpm typecheck`:

```bash
pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts test/wipeIssue.test.ts
pnpm exec vitest run --config vitest.config.ts test/interactive.test.ts test/detachIssue.test.ts test/githubIssue.test.ts test/xtermDaemon.test.ts
```

## Alternatives Rejected

- **Return clones to base on abandon.** The completion path discards uncommitted
  issue-branch work. A non-discarding version needs more code and real-clone tests,
  and the issue only requires reporting.
- **Let only the running coordinator clean up after abandon.** It fails when the
  coordinator has already stopped or crashed.
- **Warn and start anyway beside a leftover session.** Two sets of agents could then
  work in the same clones.
- **Check clone overlap inside `publishClaim`.** `acquire` treats an occupied
  coordinator as the one to join, and a finished report also takes a claim.
- **Poll GitHub from a paused coordinator.** It adds background traffic and a prompt
  that can interrupt typing. The next coord command makes the offer.
- **Test merges with local Git ancestry.** Local refs can be stale, and refreshing
  them from a report command would change the mirror or a clone.
- **A second, immediate idle-check operation for the browser server.** One timer
  reaches the same end state.
- **Shut the browser server down from each ending command.** It is shared by the
  workspace, so a command could close another run's page or an open report.

## Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| Abandon races with the coordinator's own cleanup | The command waits for the coordinator to exit, then claims the issue. Closing again is harmless. |
| The coordinator is mid-step for over 30 seconds | Nothing is closed, the run stays abandoned, and the output gives the command to repeat. |
| A run changes while a prompt is open | Leftover close needs the claim and unchanged run and tmux identities. Ending a run rechecks identity and paused state. |
| A launcher killed after handing over leaves a dead `start` claim | The run may later be reported as not having exited cleanly. The report only offers choices, and resuming or closing clears the claim. |
| Two issues start at once on the same clones | Each publishes its claim before checking, so at least one sees the other. Both may refuse; a retry then works. |
| Unattended starts beside a leftover session now fail | This is intended when clones overlap. The message gives the exact cleanup command, and disjoint rosters are unaffected. |
| A paused or held run is treated as ended | Only the owner's explicit yes ends a run. Closing leftovers keeps it open and resumable. |
| A squash merge from an unrelated branch, with the issue left open | Coord cannot detect this. The documentation points to `coord abandon`. |
| A crash during coord's own merge looks like a hand merge | The default answer is no, and the message says resuming lets coord finish. |
| GitHub is slow or offline | Checks run in parallel, only for relevant paused runs, and time out after 10 seconds. |
| The server exits while a page is being opened | `health` and `register` restart the wait, and activity is checked again before stopping. |
| An idle server is still visible just after a run ends | It exits within about 12 seconds of the last activity or live runner. The documentation gives this delay. |
| Scripts that send only `q` no longer stop the coordinator | They need `q` then Enter, or Ctrl-C. Documentation and help say so. |

## Conclusion

Every ending uses the existing teardown, and only an explicit or confirmed request
can stop a live coordinator. A new run never shares clones with another run's agents.
Resuming a crashed run still works unattended, `status` stays read-only, and the
browser server stops itself when unused. No new files, dependencies or state formats
are needed.

## Review Dispositions

Reviews considered:

- codex `2e021d98d662d22f0fa428361b7d7daf5683c914`
- claude `7ae577d3a8295fe51fa52d1f3b1be985115c3efc`
- antigravity `718ad54cd9d597c327c0592ce35665853657cbd5`

Item numbers refer to the `src/cli.ts` list unless a file is named.

### Required changes

| Change ID | Disposition |
| --- | --- |
| [ballot:antigravity#1] | Incorporated: items 9 and 10, tests 3 and 5. |
| [ballot:antigravity#2] | Incorporated: the crash definition, `deadRunners`, item 7, tests 2 and 6. Foreground claims are covered under verification-1:codex#3. |
| [ballot:antigravity#3] | Incorporated: item 2, including the tmux session identity, test 4. |
| [ballot:antigravity#4] | Incorporated: items 7 and 8, tests 2 and 7. |
| [ballot:antigravity#5] | Incorporated: item 4, test 1. It uses the exported `snapshotCloneReadiness`, which reads the same two values. |
| [ballot:antigravity#6] | Incorporated: item 8 and `finishedOnGitHub`, tests 7 and 11. Ancestry is checked on GitHub, not locally. The recorded pull request is now queried directly; the previous revision was wrong to rely on the branch list. |
| [ballot:antigravity#7] | Incorporated: `src/interactive.ts`, test 8. |
| [ballot:antigravity#8] | Incorporated except one part: live runners count, `close` and `finish` do not restart the wait, the wait is 10 seconds, and test 12 reopens a finished report. Rejected: calling `closeIdleConnections()`. This package requires Node 26, and `server.close()` has closed idle connections itself since Node 19. |
| [ballot:codex#1] | Incorporated: items 9 and 10, tests 2, 3 and 5. Test 2 runs the printed detach command. |
| [ballot:codex#2] | Incorporated: item 2, including the tmux session identity, and item 8, tests 4 and 7. |
| [ballot:codex#3] | Incorporated: the crash definition and item 7, test 6. The nested resume skips offers, so recovery cannot recurse. |
| [ballot:codex#4] | Incorporated: items 7 and 8, tests 2 and 7. |
| [ballot:codex#5] | Incorporated: `finishedOnGitHub` and item 8, tests 7 and 11. |
| [ballot:codex#6] | Incorporated: item 4, test 1. |
| [ballot:codex#7] | Incorporated: `src/xtermDaemon.ts`, test 12. |
| [ballot:claude#1] | Incorporated: item 9, test 3. |
| [ballot:claude#2] | Incorporated: items 2 and 8, tests 4 and 7. |
| [ballot:claude#3] | Incorporated: the crash definition, test 6. |
| [ballot:claude#4] | Incorporated: item 7, test 6. |
| [ballot:claude#5] | Incorporated: item 4, test 1. |
| [ballot:claude#6] | Incorporated: item 8, test 7. |
| [ballot:claude#7] | Incorporated: `finishedOnGitHub`, test 11. |
| [ballot:claude#8] | Incorporated: `src/interactive.ts`, test 8. |
| [ballot:claude#9] | Incorporated: `observeLiveRunners` and `src/xtermDaemon.ts`, test 12. |
| [verification-1:codex#1] | Incorporated: item 2 compares `primaryIdentity` before the prompt and under the claim, `src/terminal.ts` exposes it, and test 4 covers a same-name replacement. |
| [verification-1:codex#2] | Incorporated: `finishedOnGitHub` queries the recorded pull request and checks its repository and base, test 11. |
| [verification-1:codex#3] | Incorporated: the crash definition and `deadRunners` include dead `start` claims, test 6. A clean `coord start` has released its claim, so it is not reported. |

### Review findings about this plan

| Finding | Disposition |
| --- | --- |
| codex 1, closing a leftover can stop a resumed run | Incorporated: item 2, test 4. |
| codex 3, crash definition and same-issue recovery | Incorporated: the crash definition and item 7, test 6. |
| claude C1, starting beside another issue's agents | Incorporated: item 9, test 3. |
| claude C2, coordinator that dies from an error | Incorporated: the crash definition, test 6. |
| claude C3, closing a leftover can stop a resumed run | Incorporated: item 2, test 4. |
| antigravity Claude 1, missed crashes | Incorporated: the crash definition and `deadRunners`, test 6. |
| antigravity Claude 2, idle timing | Timing and live runners incorporated in `src/xtermDaemon.ts`, test 12. |
| antigravity Claude 2, `check-idle` operation | Rejected. The timer reaches the same state within about 12 seconds without a second mechanism. Codex's review also prefers the timer alone. |
| antigravity Claude 2, reopening a finished report from a local `coord attach` | Deferred. `coord attach` has never opened finished runs. After the server exits the report stays readable through `coord N`, which prints it, and `coord remote`, which opens it. An open page keeps the server running, so reloading it still works. Test 12 covers serving the report after a restart. |
| antigravity Claude 3, `status` prompting and shared clones | Incorporated: items 7 to 9, tests 2, 3 and 7. |
| antigravity Claude 4, wrong branch in the clone report | Incorporated: item 4, test 1. |
| antigravity Claude 5, direct merges and repeated network calls | Incorporated: item 8 and `finishedOnGitHub`, tests 7 and 11. A squash merge from an unrelated branch with the issue left open remains undetectable and is listed as a risk. |
| antigravity Claude 6, mistyped key at the quit prompt | Incorporated: `src/interactive.ts`, test 8. |

The remaining findings concern the codex and antigravity plans. Two also bear on this
one: exact session matching (codex 2) was already here, and printed commands that
omit `--config` (claude X3, antigravity Codex 2) are avoided by item 10.
