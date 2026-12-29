# Issue 335: one-command remote coord, a Coord tab, and earlier setup errors

Revision of `a2a06e14bf8a485ccced971532c52d7451e8425e`. See Review Dispositions
for how each required change was handled.

## Design

1. **Every unfinished numeric coordinator runs in the issue's existing tmux
   `control` window**, whatever the owner UI. That window is an idle shell today.
   The unchanged foreground coordinator gets a real terminal there, so its keys
   and menus need no second implementation, and any later page can reach it. This
   matters on Ubuntu, where the default owner UI is none: `coord 42` followed by
   `coord remote` must still give a working Coord tab.
2. **One claim per issue, taken before any shared work**, makes a second
   coordinator impossible.
3. **`coord remote`** is a TypeScript port of the two remote-view scripts plus one
   hidden server command. That command runs the ordinary `coord N` or
   `coord manual` flow, but prints the one-time link where a local run would open
   a browser.

### The claim

Records live in a private `coordinators` directory in the workspace runtime,
outside the issue directory. A fresh start therefore still sees no issue, and a
failed start cannot delete another start's claim.

- A record holds `pid`, `command`, `token`, `pane` (null until the coordinator is
  running in the control window) and `exitCode` (null while running).
- Records are numbered. A claimant reads the highest one. If it is live, the
  claim fails. Otherwise the claimant writes a complete record to a temporary
  file, publishes it as the next number with `link(2)`, and checks that it is
  still the highest. Only then does it remove older records.
- No claimant ever deletes a record that might be a successor's, so a delayed one
  can only lose. The existing `tryAcquireLock` and `acquireExclusiveLock` do not
  fit: both remove a dead owner's file by path, which can remove a successor's.
- *Live* means `exitCode` is null, the pid exists, and `ps -ww -o command=`
  matches `command`. A pid reused after a reboot does not match, so it cannot
  block the issue. If `ps` fails, a running pid counts as live.
- To hand over, the launching process passes its `token` to the child, which may
  publish the next record while the parent is alive. The child removes the token
  from its environment.

`answer`, `drop`, `skip-final-review` and `restart-action` keep their single
locked tick beside a live coordinator, as today.

### Starting, joining and following

- `coord N` claims before clone preparation, dependency install and agent
  updates, and holds the claim through the first tick and the handover.
- `coord resume --run` claims before it changes a pause or hold. If a coordinator
  is live it changes nothing and says to repeat the command without `--run`.
- `coord N` and `coord run` join a live coordinator. If it is still starting,
  they wait while its process lives, then join. If that was a one-shot
  `coord start`, they claim and run.
- An already completed or abandoned issue is handled in the calling process, as
  today.

The caller still blocks and returns the coordinator's exit code:

- *With a terminal*, it attaches to the control window, so it shows the same
  console and accepts the same keys. `TMUX` and `TMUX_PANE` are removed from that
  client's environment, because tmux otherwise refuses to attach from inside
  tmux.
- *Redirected*, it copies the coordinator's log to stdout and passes on SIGINT
  and SIGTERM.
- Closing either caller leaves the coordinator running.

The coordinator writes what it prints to a private log in the issue runtime,
replaced on each run. The redirected caller reads it, and it supplies the stop
reason below.

### The Coord tab

The page shows the control window through the same verified view as an agent.
Input is accepted only while the live record names that exact pane; the check
runs when input is used. An idle shell, a stopped coordinator or another program
can be seen but never typed into.

When the coordinator stops, the tab shows its exit code, the last lines of that
run's log and the resume command, also after a reload. The window's history is
cleared at each launch, so an old error is never shown for a new run.

Two gaps in the prompt become reachable once views can come and go, and I
confirmed both:

- A page that disconnects during a paste leaves the parser waiting for the end of
  the paste, and it then swallows every key, including `q`. Unfinished paste,
  escape and UTF-8 input is dropped after two quiet seconds. The current edit is
  kept.
- When a narrower page resizes the window, a long edit wraps and the one-line
  clear leaves a stale row. The clear now covers every row the prompt occupies.

### Completion and detach

Automatic completion, in `detachCompletedIssue` only: make the page read-only
with the final result; stop agent windows and views but keep `control`; clean the
clones and report refusals; record the exit code; detach followers; and, ignoring
SIGHUP, remove the session last. Abandoned runs still get no clone cleanup.

A finished page keeps serving the report and pull request link, also after a
reload. The daemon checks for completion before it treats a missing session as a
reason to close the page. Explicit detach, wipe, uninstall and abandon always
revoke the page, even after completion.

`coord detach N` now also stops the coordinator, because both share the session.
It asks it to stop with SIGTERM, waits up to five seconds, removes the session,
and prints that state was kept and how to resume. `wipe-issue` and `uninstall`
refuse to start while a coordinator is live and name `coord detach N` as the fix.
Dry runs are unaffected.

### Reopening a remote page

An explicit remote launch gets a one-time link even if a page is already open.
Nothing happens to the open page until the new page has redeemed the link and
connected its status feed. Only then is the old feed closed with the existing
`DUPLICATE` code and a reason that says the session moved. An unused link, a busy
port or a failed browser launch leaves the first page working.

## Exact File List to be changed or deleted

- `src/cli.ts`: the flows above; `run` accepts `--owner-ui`; the `remote` command
  with help; the hidden `remote-host`; detach stops a live coordinator; `manual`
  and `startIssue` refuse before launch when a clone's pinned Node is missing;
  `manual` prints exited or unconfirmed agents, omits "ready" and returns 1; the
  two help passages about undetected second runners go.
- `src/runLoop.ts`: an option that stops automatic restore from opening views,
  used by the hosted coordinator because its launcher already opened them. The
  `a` key and `coord attach` still open them. `restoreTerminals` reports agents
  that exited at launch, leaving out a dead reviewer reserved for final review.
- `src/interactive.ts`: the two prompt fixes above.
- `src/terminal.ts`: optional adapter methods `hostConsole`, `followConsole`,
  `stopAgents` and `confirmLaunch`; an optional page opener on
  `TerminalWorkspace`; a `finish` operation used only by automatic completion.
- `src/tmux.ts`
  - `hostConsole`: recreate a missing control window, refuse a busy one and name
    its program, then respawn it with the coordinator. The caller's environment
    goes through `tmux source-file -` on stdin, never in arguments. A small
    wrapper detaches clients of the primary session when the coordinator ends.
    It never detaches the page, which uses its own linked session.
  - `confirmLaunch`: check agents launched by this controller, after views have
    opened. Wait through the injected `sleep`, at most 10 seconds, until the
    launcher shell has handed over to any program; then look once more a second
    later. Panes that were already running add no delay. The result is running,
    exited, or not confirmed.
  - Report last output from the run's log, which keeps text that was cleared from
    the screen. `agentPlacementDiagnostics` stays immediate and adds the same
    lines.
  - Manual launches record to a private temporary log only until
    `confirmLaunch` ends, then stop recording and delete it.
- `src/xtermOwnerUi.ts`: a `control` view for numeric issues; the page opener;
  registration of a completed issue without tmux; launch page HTML and link
  parsing shared with the desktop side; a missing browser opener becomes a note
  that suggests `coord remote`.
- `src/xtermDaemon.ts`: the console view and its input rule, coordinator state in
  the status feed, finished pages, and takeover on connection.
- `src/paths.ts`: the claim directory and coordinator log paths; reject an agent
  ID of `control`, whose window would collide.
- `src/wipeIssue.ts`: refuse while a coordinator is live; remove the issue's old
  records.
- `src/install.ts`: refuse uninstall while a coordinator is live; include the
  claim directory when wiping a shared flat runtime.
- `src/verificationEnvironment.ts`: add `missingNodePin(clone)`, which asks what
  the installed launcher asks: is nvm present, and does `nvm use` succeed in this
  clone? Results are cached per pin. `NodePinError` gains the
  `nvm install <version>` command, because onboarding can fail there before
  doctor runs.
- `src/doctor.ts`: `checkClone` reports `missingNodePin` as a `toolchain`
  finding, even when no checks are configured.
- `templates/xterm/client.js`: the Coord tab, its state and stop reason; a
  pending question opens it; the final report and an `https:` pull request link;
  the "moved" message.
- `templates/xterm/index.html` and `templates/xterm/client.css`: elements and
  styles for these.
- `scripts/remote-view.sh`: delete.
- `scripts/remote-view-host.sh`: delete.
- `test/cli.test.ts`, `test/tmux.test.ts`, `test/xtermDaemon.test.ts`,
  `test/interactive.test.ts`, `test/runLoop.runner.test.ts`,
  `test/remoteView.test.ts`, `test/doctor.test.ts`, `test/onboard.test.ts`: see
  Tests.
- `README.md`: `coord remote` and the Coord tab.
- `docs/coord-driver.md`: where the coordinator runs, joining, the finished page,
  and the new detach, wipe and uninstall behaviour.
- `docs/setup-workspace.md`: `coord remote` replaces the script instructions; the
  pinned Node error; stop a coordinator started by an older version before
  upgrading.
- `docs/repo-map.md`: the new modules replace the script names.

## Exact file list to be created

- `src/coordinatorRunner.ts`: claim, hand over, release and read records. The
  CLI, page daemon, wipe and uninstall all need it.
- `src/remote.ts`: the desktop side of `coord remote`. It needs none of the
  issue, tmux or daemon code, and `src/cli.ts` is already over 2,200 lines.

`src/remote.ts` works in this order:

1. Validate the host, key and repository as the script does, including removal of
   the local home directory from the path.
2. Open one SSH master connection with the script's options, in a private
   temporary directory.
3. Send a fixed server script. The key and repository travel as one base64url
   word, so no shell can interpret them.
4. Run that script through the user's interactive login shell first, because
   Ubuntu's stock Bash startup file skips its later lines, such as PATH exports,
   in any other shell. The script prints a marker on stderr when it starts. If no
   marker arrives within 20 seconds or the shell exits, retry once with plain
   `sh` and a PATH that adds the user's local bin directory and any running tmux
   server's PATH. The marker guarantees that an issue is never started twice.
5. Accept exactly one line starting `coord-link:` whose URL matches the script's
   strict loopback pattern. Ignore other stdout and never print it.
6. Forward the same port on loopback at both ends, then open a private launch
   file. The link never appears in arguments or output.
7. Check the connection every 3 seconds and reconnect with `BatchMode=yes`,
   without running the server command again. On exit, close only the tunnel.

| Problem | Message says |
| --- | --- |
| SSH fails | cannot connect to the host; check that `ssh <host>` works |
| neither shell reaches coord | the shell's own output, the host, and to check its startup files |
| coord missing | coord is not installed on the host, with the install command |
| coord too old | update coord on the host |
| repository not onboarded | the host's own `coord onboard <path>` message |
| port in use | the port on this computer; close the other `coord remote` or program |

## Reuse and Scope

- *Console*: `startInteractiveSession`, `runIssue`'s command table and
  `CoordinatorRunLoop.run`. There is no new control protocol.
- *Views*: `connectView`, `paneId`, `checkBrowserView`, `agentAttachLaunches`,
  one-time codes, linked sessions and the existing close codes.
- *Lifecycle*: `attachIssue`, `restoreTerminals`, `ensureSession`,
  `launchCommands`, `recordPaneExits`, `detachIssue`, `makeAgentClonesBaseReady`.
- *State and text*: `atomicWriteJson`, `issueCommand`, `renderIssueReport`,
  `shellQuote`, `stripAnsi`, `describeExit`, and the existing agent log recorder.
- *Setup*: `checkClone`, `inspectStartupAgent`, and the `.nvmrc` parsing in
  `verificationEnvironment`. The generated launcher is not changed.
- *Tests*: `pausedSoloIssue`, `fakeLoop`, `successfulStartGit`, `serve` with a
  fake PTY and `mockRunner`, the page harness, the PassThrough terminal fixture,
  the run-loop fixture, the fake `ssh` and `open` programs, the cleared-output
  tmux fixture, and doctor's `installed()` and `report()`.

Like `sessionExists`, hosting is off under Vitest unless a test injects a backend
that supports it, so existing in-process tests keep their fixtures.

No dependency is added. Out of scope: cloud instances (#331), public or
multi-user access, moving a running issue, a "resume" button, and a Coord tab for
manual mode.

## Tests

Each case fails before the change. No test file is added.

`test/cli.test.ts` (fake loop and backend)

1. Two overlapping first starts, the first held before clone preparation: one
   preparation, one coordinator, and the winner's state intact when the other
   ends. The second joins.
2. Claims: a delayed claimant that saw a dead owner loses to the successor; a
   live pid running another command does not block; `resume --run` beside a live
   coordinator changes no hold.
3. A hosted run started with owner UI none, with and without a terminal, returns
   the exit code; the redirected caller gets the log. On completion, agents stop,
   clones are cleaned and the session goes, in that order. Abandoning cleans
   nothing.
4. `detach` stops a live coordinator and `coord N` resumes with one. Real `wipe-issue`
   and `uninstall` refuse before any change; dry runs do not.
5. `remote-host` for a new, a running and a completed issue prints one link each
   time, with one coordinator.
6. `manual` with an exited or unconfirmed agent returns 1 without "ready". A
   missing pinned Node stops `manual` and `coord N` before launch.

`test/tmux.test.ts` (isolated real tmux, because pane behaviour is under test)

7. Hosting passes arguments and a multi-line environment value intact, refuses a
   busy window, and clears old history. A follower started inside tmux attaches,
   and is detached at the end while a linked page client stays.
8. Extend the cleared-output fixture to a manual launch: the last output is
   reported, and later output is not recorded. With a fake runner, an agent that
   exits while the page is opening is caught, a slow launcher is not confirmed,
   and running panes add no wait.

`test/xtermDaemon.test.ts`

9. Using the existing real-PTY fixture, a coordinator started with owner UI none
   gets a page later, and a key typed there answers its question. Once it stops,
   input is refused and a reload still shows the reason.
10. After completion a reload shows the report and link, even with the session
    gone; an explicit close still revokes it. Manual pages have no Coord tab.
11. An unused takeover link leaves the first page connected. A connected one
    moves the single writable feed.

`test/interactive.test.ts`

12. An interrupted paste followed by `s` runs it once and keeps the edit. A long
    edit redrawn at half the width leaves no stale row.

`test/runLoop.runner.test.ts`

13. Automatic restore in a hosted coordinator opens no view, while attach does. An
    agent that exits on restore is reported; a reserved reviewer is not.

`test/remoteView.test.ts`

14. Move the two existing cases to `coord remote`, keeping their loopback, strict
    link, private file and no-link-in-arguments checks.
15. A tool available only through the server user's startup file is found; a
    noisy shell works; a shell that exits early falls back. Each starts the issue
    once. A path with spaces and quotes arrives unchanged.
16. A dropped connection reconnects without a second start. A table covers the
    errors above, and a busy port redeems no link.

`test/doctor.test.ts` and `test/onboard.test.ts`

17. A pinned version nvm lacks gives a `toolchain` finding with the install
    command, with no checks configured; an installed one gives none. Onboarding
    that fails while installing dependencies gives the same command. The existing
    18.1.0 case gets a stub nvm.

Commands for the implementer, each changed file in full. The two test commands
are independent and can run at the same time:

```sh
pnpm vitest run --config vitest.config.ts test/tmux.test.ts test/xtermDaemon.test.ts test/interactive.test.ts test/runLoop.runner.test.ts test/remoteView.test.ts test/doctor.test.ts
pnpm vitest run --config vitest.system.config.ts test/cli.test.ts test/onboard.test.ts
pnpm lint && pnpm typecheck
```

Tests use a fake `ssh`, so they cannot prove the Mac-to-Ubuntu path. The owner
should check once on Ubuntu 24.04 with tmux 3.4: start with `coord remote`, sleep
the Mac or cut the network, see the page recover, and read the result.

## Alternatives Rejected

- **Mirror a foreground coordinator to the page over a new connection.** It
  reaches coordinators outside tmux, but must rebuild history, redraw, resizing,
  reconnection and input authorization that tmux views already provide. It also
  leaves a remote coordinator that `coord detach` cannot stop. Hosting every
  coordinator gives the same reach.
- **Host only xterm runs.** An issue started on Ubuntu with default settings
  would have no usable Coord tab.
- **Wait without attaching a caller that has a terminal.** That would remove the
  keys owners use there today.
- **Keep the coordinator alive after `coord detach N`.** The session would remain
  and block `coord manual`, for which detach is the documented step.
- **Run the coordinator inside the page daemon.** Upgrading replaces the daemon.
- **Accept a matching Node outside nvm.** Installed launchers would still exit,
  and changing how agents choose Node is outside this issue.
- **Pass the repository path on stdin.** A startup file that reads stdin could
  consume it.
- **Reuse an existing local tunnel when the port is taken.** That could send a
  one-time link to an unrelated program.

## Risks and Mitigations

- **Terminal and none modes change.** Closing the terminal no longer stops the
  coordinator, and `coord detach N` now does. The keys, output, blocking and exit
  code stay the same. The change is needed for a later page to reach the
  coordinator, and the docs describe it.
- **A hosted coordinator removes its own session.** That is its last step, after
  cleanup and the recorded exit code. I confirmed that a process ignoring SIGHUP
  finishes normally after doing this.
- **Environment.** The caller's whole environment is passed, except variables
  that describe its terminal. macOS may ask again for permission to control
  Terminal, because the request now comes from tmux.
- **A slow paste could exceed the two-second limit.** The existing rule that
  multi-character input never runs as keys still protects its remainder.
- **Upgrades during a run.** A coordinator from an older version has no record
  and cannot be detected. The docs say to stop it first.
- **An agent that exits after the launch check.** Existing lifecycle reporting
  covers it, as today.
- **What I checked while planning**, on isolated tmux 3.7b servers and with short
  scripts on macOS: environment values with newlines and quotes over stdin;
  attaching from inside tmux with `TMUX` removed; detaching followers without the
  page; stale history after a respawn; the paste and resize gaps above; and a
  prototype of the numbered claim, where 25 rounds of 8 simultaneous claimants
  over a dead owner each had exactly one winner. tmux 3.4 is not yet checked.

## Conclusion

Every unfinished numeric coordinator runs in a window that already exists, under
a claim taken before any shared work, and any page can show and control it. The
remote command reuses the normal start and manual flows. The change adds two
source files, removes two scripts and adds no dependency. It covers every
acceptance item in issue 335; the real Mac-to-Ubuntu run still needs the owner's
check.

## Review Dispositions

Reviews: claude `5c42c367c1d3f6b0e91d22d8abd00afc74cc1660`, antigravity
`5d596982e257cac83b5b694ae471eef89f5331f6`, codex
`7e2acaf9bf703c12eb013bc09ffd2074316a9a7e`. Ballots:
`1ab7dade703c3d427e86e132905c5fef5506d016`.

### Required changes

| Change | Disposition |
| --- | --- |
| [ballot:antigravity#1] | Incorporated: The claim; Starting, joining and following. Tests 1 and 2. |
| [ballot:antigravity#2] | Incorporated: Completion and detach. Test 3. |
| [ballot:antigravity#3] | Incorporated, and widened to every owner UI. Input is blocked unless the live record names the pane. Tests 3, 7 and 9. The plan never had Enter-to-resume. |
| [ballot:antigravity#4] | Incorporated for blocking, exit code and a caller that disconnects. Rejected: not attaching. It would remove the terminal's keys, and both stated problems are avoidable: attaching works from inside tmux once `TMUX` is removed, and detaching the primary session's clients left the linked page client connected. Test 7. |
| [ballot:antigravity#5] | Incorporated: Reopening a remote page. Tests 11 and 16. |
| [ballot:antigravity#6] | Incorporated: one encoded word, a marker, a link prefix, and a plain `sh` fallback, so no interactive shell or tmux server is required. An interactive shell is still tried first, because Ubuntu users' PATH lines are often reachable only that way. Test 15. |
| [ballot:antigravity#7] | Incorporated: `missingNodePin`, `NodePinError` and `checkClone`. Test 17. |
| [ballot:antigravity#8] | Incorporated: `confirmLaunch` and the temporary manual log. Test 8. |
| [ballot:codex#1] | Incorporated: The claim. Tests 1 and 2. |
| [ballot:codex#2] | Incorporated by hosting every unfinished coordinator, so none is left outside `control`. Blocking and exit codes are kept. Rejected: UI-only detach, for the reason in Alternatives Rejected; state is kept and `coord N` resumes. Tests 3, 4 and 9. |
| [ballot:codex#3] | Incorporated: wipe and uninstall refuse first. Test 4. |
| [ballot:codex#4] | Incorporated: desktop steps 3 to 5 and the error table. Test 15. |
| [ballot:codex#5] | Incorporated: takeover only when the new page connects. Tests 11 and 16. |
| [ballot:codex#6] | Incorporated: the per-run private log, shown when stopped and replaced by the next run. Test 9. |
| [ballot:codex#7] | Incorporated in this design's form. All views share one terminal, so there is one input source; unfinished input is dropped after a quiet period. Test 12. |
| [ballot:codex#8] | Incorporated: tmux draws each view, and the prompt clear covers wrapped rows. Test 12. |
| [ballot:codex#9] | Incorporated: the temporary manual log and the check after views open. Tests 6 and 8. |
| [ballot:claude#1] | Incorporated: The claim; Starting, joining and following. Test 1. |
| [ballot:claude#2] | Incorporated, with the reason the existing locks do not fit. Test 2. |
| [ballot:claude#3] | Incorporated: Design point 1 and the redirected caller. Tests 3 and 9. |
| [ballot:claude#4] | Incorporated, but at connection rather than redemption, as codex asked, which also covers a page that never loads. Tests 11 and 16. |
| [ballot:claude#5] | Incorporated: Completion and detach. The wipe statement is gone. Tests 4 and 10. |
| [ballot:claude#6] | Incorporated: `TMUX` removed; only primary-session clients detached. Test 7. |
| [ballot:claude#7] | Incorporated: `confirmLaunch`. Tests 6, 8 and 13. |
| [ballot:claude#8] | Incorporated: last output comes from the log. Test 8. |
| [ballot:claude#9] | Incorporated. The launcher is unchanged. Test 17. |
| [ballot:claude#10] | Incorporated: desktop steps 4 and 5. Test 15. |
| [ballot:claude#11] | Incorporated in `src/runLoop.ts`. Test 13. |
| [ballot:claude#12] | Incorporated: Completion and detach. Test 4. |

### Review findings about this plan

- **Codex 1** (running elsewhere, idle shell input): incorporated; see
  [ballot:codex#2].
- **Codex 2** (late claim, `resume --run`, stale removal): incorporated; see
  [ballot:codex#1].
- **Codex 3** (evicting the working page): incorporated; see [ballot:codex#5].
- **Codex 4** (`finish` on explicit detach): incorporated. Its request that detach
  leave the coordinator running is rejected; see [ballot:codex#2].
- **Codex 5** (install command before doctor, cleared output): incorporated; see
  [ballot:claude#9] and [ballot:codex#9].
- **Codex 6** was about codex's plan, but its paste problem also occurs here and
  is fixed; see [ballot:codex#7].
- **Antigravity 3** (accept a matching Node on PATH): rejected. The installed
  launcher exits without nvm, so refusing first is accurate. Its cost concern is
  met by caching per pin.
- **Antigravity 4** (attach inside tmux, page detached): the first is fixed. The
  second did not occur when tested; see [ballot:antigravity#4].
- **Antigravity 5** (server browser opener, resumed agents): incorporated; see
  [ballot:claude#11].
- **Antigravity 6** (launch wait): incorporated. Only panes launched by the same
  command wait, and `agentPlacementDiagnostics` stays immediate.
- **Antigravity 7** (login shells): incorporated; see [ballot:antigravity#6].
- **Antigravity 1, 2 and 8** are about the other plans. The teardown and claim
  rules they ask for are met here.
- **Claude CL-1 to CL-5**: incorporated; see [ballot:claude#1], [ballot:claude#3],
  [ballot:claude#5], [ballot:claude#7] and [ballot:claude#10]. The reuse question
  about `tryAcquireLock` is answered in The claim.
