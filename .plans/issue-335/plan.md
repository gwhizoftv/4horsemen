# Issue 335: one-command remote coord, a Coord tab, and earlier setup errors

## Design

Three decisions carry the whole change.

1. **The coordinator runs in the issue's existing tmux `control` window when the
   owner UI is xterm.** That window is an idle shell today. Running the
   unchanged foreground coordinator there gives it a real terminal, so the
   console, its keys and its owner-question menus work without a second
   implementation. The page shows the window through the same verified,
   PTY-backed view it already uses for agents. The coordinator then outlives the
   page, the terminal that ran `coord N` and any SSH connection.
2. **A runner record per issue makes a second coordinator impossible.** Every
   long-running coordinator claims it first; a command that finds a live record
   attaches instead. `answer`, `drop`, `skip-final-review` and `restart-action`
   keep their single locked tick beside a live coordinator, as designed today.
3. **`coord remote` is a TypeScript port of the two remote-view scripts plus one
   hidden server-side command** that runs the ordinary `coord N` or
   `coord manual` flow, but writes the one-time link to stdout where a local run
   would open a browser.

Terminal mode, manual mode's lifecycle, and non-TTY `coord N` (log-only, in the
calling process) keep their current behaviour, apart from the one-coordinator
guard and the new setup errors.

### Runner record

Private JSON in the issue runtime: `pid`, `command`, `pane` (the control pane ID,
or null), `token`, `exitCode` (null while running).

- *Live* means `exitCode` is null, the pid exists, and `ps -ww -o command=` for
  that pid equals `command`. Comparing the command line, which contains the issue
  number, protects against a reused pid after a reboot without relying on clock
  times. If the pid is alive but `ps` fails, treat the record as live.
- Check and write happen together under the existing `acquireExclusiveLock`. A
  live record fails the claim at once; the lock is never held while running.
- A process that launches the coordinator in the control window first claims the
  record itself, then passes its `token` in the child's environment. The child
  replaces the record only if the token matches and removes the variable, so
  agents and checks never inherit it. Two simultaneous `coord N` commands
  therefore cannot both launch one.
- Release writes `exitCode`. A crash leaves it null with a dead pid, which reads
  as "stopped unexpectedly".

### Flow of `coord N`, `coord run` and `coord resume --run`

All three already end in `runIssue`, which becomes:

1. Live record: call the existing `attachIssue` to reopen missing views, then
   follow the console if it is in the control window, or say which process holds
   it. Return 0 without starting anything.
2. No live record, xterm, issue unfinished, and either a TTY or a detached
   (remote) start: launch `coord run --issue N --coord-runtime R --owner-ui xterm`
   in the control window, wait for the child's claim, then follow it. A detached
   start returns instead of following.
3. Otherwise claim the record and run in this process, as today. The launched
   child takes this branch because it holds the token. So does `coord run` typed
   by hand inside the control window.

`startIssue` claims the record before it writes the issue's start state, because
it runs the first tick itself. `coord start N` releases it at the end.

*Following* means `tmux attach-session` to the control window, so the terminal
that ran `coord N` still blocks, shows the same console, accepts the same keys
and returns the coordinator's exit code. Closing that terminal leaves the
coordinator running. When following ends, coord prints the final report, or that
the coordinator is still running.

### Completion

`detachCompletedIssue` currently kills the session and then cleans the clones. A
coordinator inside that session would kill itself before the cleanup. When it is
hosted, the order becomes: stop the agent windows and views but keep `control`;
clean the clones and print the summary as today; record the exit code; detach
terminals following the console; finally call the existing `detachIssue`, which
removes the session. Agents still stop before their clones are cleaned, and no
session is left to block `coord manual` or a later start. The non-hosted order
does not change.

### The page after completion

The daemon stops treating `completed` as a reason to revoke. It moves the page to
a *finished* state: agent and console sockets are closed and refused, and the
status feed and a reload keep serving the final report and the pull request URL
from issue state. The last report is held in memory, so it survives a wipe.
Abandon, detach, wipe, uninstall and a changed start identity still revoke.

## Exact File List to be changed or deleted

- `src/cli.ts`
  - `runIssue`, `startIssue` and `detachCompletedIssue` as described above.
  - `run` accepts `--owner-ui`, so an override on `coord N` reaches the child.
  - New `remote` command (arguments parsed here, work done in the new module)
    and its entries in `help` and `commandDescriptions`.
  - New hidden `remote-host <issue|manual> --product <repository>`, handled like
    the hidden `owner-ui`. It re-enters `runCli` with the numeric or `manual`
    command, `--owner-ui xterm`, a page opener that writes `coord-link: <url>` to
    stdout, detached start, and all other output on stderr. It ignores broken
    output pipes, so losing SSH during a start cannot kill the start. For an
    already completed issue it reopens the finished page.
  - `manual`: if an agent has exited, print its diagnostic to stderr, do not
    print "Manual mode ready", and return 1.
  - `manual` and `startIssue`: refuse before any window starts if a clone's
    pinned Node is missing, beside the existing launcher and Grok checks.
  - Remove the two help passages that say a second runner is not detected.
- `src/terminal.ts`
  - Optional `TerminalAdapter` methods `hostConsole`, `followConsole`,
    `stopAgents` and `exitedAgents`.
  - `TerminalWorkspace` gains an optional page opener, passed to `browserBatch`.
  - `closerFor` sends `finish` instead of `close` for a completed issue.
- `src/tmux.ts`
  - `hostConsole`: recreate the control window if it is missing, set
    `remain-on-exit`, and `respawn-pane` the coordinator. It refuses when the
    window is running something other than an idle shell or a dead pane, and
    names that program. The caller's environment goes through
    `tmux source-file -` on stdin, never in process arguments. A small `sh`
    wrapper detaches followers when the coordinator ends, including on a crash,
    and keeps its exit status.
  - `followConsole`: attach the current terminal, addressing the server by socket
    so that it also works from inside tmux.
  - `stopAgents`: record pane exits, then remove agent windows and agent links.
  - `exitedAgents`: wait until each launcher has handed over to its harness or
    exited (at most 8 seconds), check once more a second later, then describe
    each dead pane with its exit status, log path and last output.
    `agentPlacementDiagnostics` uses it, so `coord N` reports the same detail.
    Read the output from scrollback (`capture-pane -S`), because tmux scrolls the
    first line away when it prints "Pane is dead".
- `src/xtermOwnerUi.ts`
  - `browserBatch` puts a `control` view ahead of the agents for numeric issues
    only. It accepts an opener with a *take over* option, and no tmux identity
    for a completed issue.
  - Split the launch page's HTML and link parsing out of `writeLaunchFile` so the
    desktop side reuses them.
  - `xtermReport`: a missing `open` or `xdg-open` becomes a note that suggests
    `coord remote`, not a warning, because a server does not need one.
- `src/xtermDaemon.ts`
  - Treat the `control` view as a normal view, except that it is never "dropped"
    and is left out of agent status sampling.
  - Send the coordinator's state with each status update: running here, running
    in another terminal, stopped (with exit code), or not started, plus the
    resume command from `issueCommand`.
  - Finished pages, the `finish` operation, and registration of a completed issue
    without tmux.
  - Take over: close the current feed with the existing `DUPLICATE` code and
    issue a new one-time link. Without this, repeating `coord remote` while an
    old page still holds the feed returns no link.
- `src/paths.ts`: add the runner record path; reject an agent ID of `control`
  beside the existing reserved evidence ID, since the two windows would collide.
- `src/verificationEnvironment.ts`: add `missingNodePin(clone)`. It asks the
  question the launcher asks (is nvm installed, and does `nvm use` succeed in
  this clone?) and returns the problem with its `nvm install <version>` command.
  The existing resolver also accepts coord's own Node, which the launcher does
  not, so it can pass where the agent will exit.
- `src/doctor.ts`: `checkClone` reports `missingNodePin` as a `toolchain`
  finding. Onboarding and issue startup already use `checkClone`.
- `templates/xterm/client.js`: the Coord tab and its state banner; a pending
  question on a numeric issue opens that tab; a finished page shows the report
  and a pull request link (`https:` only) and stops reconnecting terminals.
- `templates/xterm/index.html`: elements for the banner and the result.
- `templates/xterm/client.css`: their styles.
- `scripts/remote-view.sh`: delete.
- `scripts/remote-view-host.sh`: delete.
- `test/cli.test.ts`, `test/tmux.test.ts`, `test/xtermDaemon.test.ts`,
  `test/remoteView.test.ts`, `test/doctor.test.ts`, `test/onboard.test.ts`: see
  Tests.
- `README.md`: `coord remote` and the Coord tab.
- `docs/coord-driver.md`: the tab, where the coordinator runs in xterm mode, the
  one-coordinator rule, the finished page, and that `coord detach N` now also
  stops a coordinator hosted in the session.
- `docs/setup-workspace.md`: replace "View agents from another computer" with
  `coord remote`, and add the pinned Node error.
- `docs/repo-map.md`: replace the script names with the new modules.

## Exact file list to be created

- `src/coordinatorRunner.ts`: claim, hand over, release and read the runner
  record. The CLI and the page daemon both need it. It runs `ps`, which does not
  belong in the state schema module.
- `src/remote.ts`: the desktop side of `coord remote`. It needs none of the
  issue, tmux or daemon code, and `src/cli.ts` is already over 2,200 lines.

What `src/remote.ts` does, in order:

1. Validate as the script does: the host may not start with `-`, the key is
   `manual` or a positive integer, and a leading local home directory is removed
   from the repository path.
2. Open one SSH master connection with the script's options (keepalives,
   `ExitOnForwardFailure`, no persistence) in a private temporary directory.
3. Run `remote-host` through the server user's login shell, so the PATH and nvm
   setup from their shell files apply without a running tmux server or another
   SSH session. A marker line on stderr separates shell startup noise from
   coord's messages, which are shown with the host's name in front.
4. Accept only a `coord-link:` line whose URL matches the script's strict
   loopback pattern. Forward the same port on loopback at both ends, then open
   a private launch file, so the link is never in arguments or output.
5. Check the connection every 3 seconds and reconnect with `BatchMode=yes`. On
   Ctrl-C, hang-up or termination, close only the tunnel and remove the
   directory.

Each error names the machine and the fix:

| Problem | Message says |
| --- | --- |
| SSH fails | cannot connect to the host; check that `ssh <host>` works |
| coord missing (exit 127) | coord is not installed on the host, with the install command |
| coord too old (unknown command) | update coord on the host |
| repository not onboarded | the host's existing `coord onboard <path>` message |
| port in use | which port on this computer; close the other `coord remote` or program |

## Reuse and Scope

- *Console*: `startInteractiveSession`, `runIssue`'s command table and
  `CoordinatorRunLoop.run` are unchanged. The Coord tab adds no new control
  protocol, and browser bytes still never become a tmux command.
- *Views*: `connectView`, `paneId`, `checkBrowserView`, `agentAttachLaunches`,
  linked `-_xterm-` sessions, one-time codes, `closeSocket` and the close codes.
- *Lifecycle*: `attachIssue`, `restoreTerminals`, `ensureSession`,
  `recordPaneExits`, `detachIssue`, `makeAgentClonesBaseReady`.
- *State and text*: `acquireExclusiveLock`, `atomicWriteJson`, `issueCommand`,
  `renderIssueReport`, `shellQuote`, `describeExit`, `launchBrowser`.
- *Setup*: `checkClone`, `inspectStartupAgent`, and the `.nvmrc` parsing in
  `verificationEnvironment`.
- *Tests*: `pausedSoloIssue`, `fakeLoop`, `successfulStartGit`, `serve` with a
  fake PTY and `mockRunner`, the `runInNewContext` page harness, the fake `ssh`
  and `open` programs, and doctor's `installed()` and `report()`.

No dependency is added. Out of scope: cloud instances (#331), public or
multi-user access, moving a running issue, a "resume" button, and a Coord tab for
manual mode or for Terminal windows.

## Tests

Each case fails before the change. No new test file is needed.

`test/cli.test.ts` (fake loop and backend, no real tmux)

1. *One coordinator.* With a record naming a live child process, `coord N`,
   `run` and `resume --run` reopen views, return 0 and never call the loop. With
   a dead pid, or a live pid running another command, they run. A failed start
   leaves no live record.
2. *Hosted run.* In xterm mode a TTY run hosts the coordinator and returns its
   exit code. Completion stops agents, cleans clones and removes the session in
   that order. Terminal mode and non-TTY runs never host.
3. *Remote start.* `remote-host` for a new, a running and a completed issue
   writes exactly one `coord-link:` line each time, with one coordinator overall.
4. *Manual mode.* An exited agent gives its last output, no "ready", and exit 1.
   A missing pinned Node stops `manual` and `coord N` before the backend starts
   anything.

`test/tmux.test.ts` (one isolated real tmux server, because pane behaviour is
what is being tested)

5. `hostConsole` delivers arguments and a multi-line environment value intact,
   refuses a busy window, reuses a dead one and recreates a missing one;
   `stopAgents` leaves only `control`.
6. Extend the existing placement diagnostics test with an exited agent's last
   output. Its allowed command list gains `capture-pane`.

`test/xtermDaemon.test.ts`

7. Extend the registration case: a numeric issue has a `control` view that
   accepts input and a manual one has none; after completion a reload still
   returns the report and URL while terminal sockets are refused; take over
   issues a new link and closes the old feed as a duplicate.
8. Extend the page case: a question opens the Coord tab; a stopped coordinator
   shows its resume command; the result stays visible after the feed closes.

`test/remoteView.test.ts`

9. Point the two existing cases at `coord remote`, keeping their loopback, strict
   link, private file and no-link-in-arguments assertions. Add a dropped
   connection that reconnects without a second start, and a table of the errors
   above.

`test/doctor.test.ts` and `test/onboard.test.ts`

10. A pinned version nvm does not have gives one `toolchain` finding with
    `nvm install <version>`; an installed one gives none. The onboarding case
    that pins 18.1.0 gets a stub nvm script, since it would otherwise depend on the
    machine's own nvm.

Commands for the implementer, each changed file in full:

```sh
pnpm vitest run --config vitest.config.ts test/tmux.test.ts test/xtermDaemon.test.ts test/remoteView.test.ts test/doctor.test.ts
pnpm vitest run --config vitest.system.config.ts test/cli.test.ts test/onboard.test.ts
pnpm lint && pnpm typecheck
```

Automated tests use a fake `ssh`, so they cannot prove the Mac-to-Ubuntu path.
The owner should check once, on Ubuntu 24.04 with tmux 3.4: start an issue with
`coord remote`, sleep the Mac or cut the network, see the page recover, and read
the result after completion.

## Alternatives Rejected

- **Keep the coordinator in the calling terminal and mirror its output.** It
  would still die with that terminal or SSH connection, and would need a second
  input path with its own ordering and authorization rules.
- **Rebuild the controls as page buttons.** This duplicates the prompt, menus and
  confirmations, and is not "the live console".
- **Run the coordinator inside the page daemon.** An upgrade replaces the daemon,
  which would then stop the coordinator.
- **Print "running in the Coord tab" and return from `coord N`.** Scripts and
  owners rely on the command blocking and on its exit code.
- **Detect a second runner by tmux session alone.** It misses Terminal mode and
  non-TTY runs, and a session exists without a coordinator after `coord start`.
- **Compare process start times.** Linux derives them from the boot time, which
  moves with clock corrections, so a live coordinator could look dead.
- **Keep the session after completion to preserve the console.** It would block
  `coord manual` and later starts. The report comes from issue state instead.
- **Keep the scripts and wrap them.** They need a running tmux server for PATH, a
  stand-in `xdg-open`, and the checkout's location on the server.
- **Reuse the desktop's existing tunnel when the port is taken.** That would send
  a one-time link to whatever program holds the port.

## Risks and Mitigations

- **A hosted coordinator removes its own session.** Removal is its last step,
  after cleanup and the recorded exit code. Test 2 fixes the order.
- **Environment differences.** Checks inherit the coordinator's environment, and
  tmux's may be old. The caller's environment is passed whole, except variables
  that describe its terminal (`TMUX`, `TMUX_PANE`, `TERM`, size and shell
  bookkeeping).
- **Killing the owner's work in the control window.** `hostConsole` refuses a
  busy window rather than replacing it.
- **Changed meaning of `coord detach N`.** It now also stops a hosted
  coordinator, because both share the session. State is kept, and the docs say
  so.
- **Upgrades during a run.** A coordinator started by an older version has no
  record and cannot be detected. The docs say to stop it before upgrading.
- **An owner starts Node-pinned work that nvm cannot satisfy.** The new refusal
  stops only launches the launcher would itself reject. If the probe times out,
  coord continues and the exited-agent report still applies.
- **tmux versions.** While planning I checked these on an isolated tmux 3.7b
  server on macOS: respawning with a 20,000-character value and with quotes,
  `$`, `#{}`, `;` and newlines passed over stdin; exit status kept after
  followers detach; and the lost first line of a dead pane. tmux 3.4 is not yet
  checked; test 5 and the owner's check cover it.
- **Login shells differ.** `-lic` without a terminal kept output and exit status
  in macOS bash and zsh. Redirecting noise through a spare descriptor lost the
  output in bash 3.2, which is why the plan uses a marker line.

## Conclusion

The coordinator moves into a window that already exists, and the page shows it
with machinery that already exists. A small record guarantees one coordinator per
issue. The remote command reuses the normal start and manual flows, so local and
remote runs behave the same. The change adds two source files, removes two
scripts, adds no dependency, and covers every acceptance item in issue 335; only
the real Mac-to-Ubuntu run needs the owner's check.
