# Issue 335: one-command remote coord, a Coord tab, and earlier setup errors

Revision of `8c7b6130986369f31aeebff28e6435bb66ae9d22`. See Review Dispositions
for how each required change was handled.

## Design

1. **Every unfinished numeric coordinator runs in the issue's existing tmux
   `control` window**, whatever the owner UI. That window is an idle shell today.
   The unchanged foreground coordinator gets a real terminal there, so its keys
   and menus need no second implementation, and any later page can reach it. This
   matters on Ubuntu, where the default owner UI is none: `coord 42` followed by
   `coord remote` must still give a working Coord tab.
2. **One claim per issue, taken before any shared work**, makes a second
   coordinator impossible. Detach, wipe and uninstall take the same claim.
3. **`coord remote`** is a TypeScript port of the two remote-view scripts plus one
   hidden server command, `remote-host`. It starts or joins the issue or manual
   mode, prints one private link and exits. It never follows the coordinator.

### The claim

Records live in a private `coordinators` directory in the workspace runtime,
outside the issue directory. A fresh start therefore still sees no issue, and a
failed start cannot delete another start's claim.

- Each record has its own file, named after the issue (or the whole workspace) and
  a random token, and is written with the existing `atomicWriteJson`. A name is
  never used twice.
- A record holds `pid`, `command`, `token`, `purpose` (such as start, coordinator
  or wipe), `owner` and `pane` (null until the coordinator runs in the control
  window).
- *To claim*: publish a record, then read all the others that overlap. An issue
  overlaps itself and the workspace; the workspace overlaps every issue. If no
  other is live, mark the record as owner. Otherwise remove it, then either refuse
  or join the owner. If the other claimant is not an owner yet, retry after a
  short random delay, for at most 5 seconds.
- *Why this is safe*: of two claimants, the one that publishes later always sees
  the earlier one. Nobody removes another process's live record. Because names are
  never reused, a delayed claimant can only remove a record that is really dead.
- *After claiming*, read the config and issue state again. A start that waited
  behind a wipe or uninstall then acts on what is there now.
- *Live* means the pid exists and `ps -ww -o command=` matches `command`.
  A pid reused after a reboot does not match, so it cannot block the issue. If `ps`
  fails, a running pid counts as live.
- *Handover*: the launcher passes its `token` to the coordinator, which ignores
  that one record when it claims. The launcher waits until the coordinator is the
  owner, then removes its own record. The coordinator removes the token from its
  environment.
- *Release*: a launcher or teardown removes its own record when it has finished. A
  coordinator holds its claim until its process ends. Publishing its result
  releases nothing, so no wipe, uninstall or new start can enter while it is still
  tearing down. The next claim removes the record of an ended process.

The existing `tryAcquireLock` and `acquireExclusiveLock` do not fit. Both remove a
dead owner's file by a shared path, which can remove a successor's.

`answer`, `drop`, `skip-final-review` and `restart-action` keep their single
locked tick beside a live coordinator, as today.

### Starting, resuming and joining

`coord N` and `coord run` claim before clone preparation, dependency install and
agent updates, and hold the claim until the handover. Then:

1. *New issue*: start as today, including opening the views and the first tick.
   *Existing issue*, including one that was detached, stopped, only started with
   `coord start`, or interrupted by a reboot: run the existing `attachIssue`. It
   recreates a missing session with its control window and the saved active roster,
   also while paused, leaves out a dead reviewer reserved for final review, and
   opens the views. If the session survived but its control window did not, for
   example after someone typed `exit` there, `ensureSession` creates the window
   before any view opens or the coordinator is hosted. Running agents are left
   alone.
2. Host the coordinator in the control window with automatic view opening turned
   off, so views open exactly once. Wait until it is the owner. If it dies first,
   report its output and exit code.
3. Follow it (below).

If a coordinator is already live, `coord N` and `coord run` run `attachIssue` and
follow it. If one is still starting, they wait while its process lives. If that
was a one-shot `coord start`, they then claim and run.

`coord resume --run` claims before it changes a pause or hold. If a coordinator is
live it changes nothing and says to repeat the command without `--run`. A
completed or abandoned issue is handled in the calling process, as today.

### Following

The caller still blocks and returns the coordinator's exit code:

- *With a terminal*, it attaches to the control window, so it shows the same
  console and accepts the same keys. `TMUX` and `TMUX_PANE` are removed from that
  client's environment, because tmux otherwise refuses to attach from inside tmux.
  One terminal at a time shows the console: joining from another terminal detaches
  the first.
- When that client ends, tmux restores the previous screen and the console
  disappears. The caller therefore prints the last 100 lines of this run's log, or
  of the dead pane if no log was opened. The result, pull request link, clone
  refusals or crash reason stay on screen as they do today.
- If the client ended but the log has no exit line and the coordinator is still
  live, the caller says that it is still running and how to return, and exits 0.
  The log decides, because on completion the client is detached shortly before the
  coordinator's process ends.
- *Redirected*, it copies the log to stdout and passes on SIGINT and SIGTERM.
- Closing either caller leaves the coordinator running.

The coordinator writes what it prints, but not its prompt, to a private log in the
issue runtime. Its last line is the exit code. A new run starts a new log. The log
is at most two files of 1 MiB each: when the first is full it replaces the second,
and a reader finishes the old file before it opens the new one.

The coordinator opens its log before it becomes the owner. The caller opens the log
when it starts following and keeps it open, so it can still read the result if the
issue is wiped straight afterwards. If a crash left no exit line, the exit code
comes from the pane. The caller returns
once the coordinator's process has ended, so a command run next is not refused.

### `remote-host`

It always uses the xterm owner UI for its own page, whatever the config says. It
opens nothing on the server, and neither does the hosted coordinator's automatic
restore.

*An issue*: start or resume it with view opening off, host the coordinator and wait
for the handover. If a coordinator is already live, only repair the session with
view opening off. An agent that exited at launch is reported on stderr and in the
console, and the page still opens. A completed issue gets its result page.

*Manual mode*: run the checks and session steps of `coord manual` with view opening
off, then `confirmLaunch`. There is no claim, coordinator or Coord tab. If an agent
has exited or is not confirmed, print its last output to stderr, print no link and
return 1. The other agents keep running, and running the command again relaunches
only the dead ones.

*The link comes last*, from `remoteLink`. It registers the page with the daemon,
prints the link at once and does not wait for the page: nobody can open the page
until the link is printed. A page that has not connected yet is therefore not
reported as a failure. The local flow still opens a browser and waits, as today.

- Stdout carries exactly one `coord-link:` line. Everything else goes to stderr.
- It then exits. It does not copy the log or pass on signals, and the coordinator
  belongs to tmux, not to this process.
- Until the handover is done it ignores SIGHUP and closed output, so losing SSH
  cannot cancel a start halfway.

### The Coord tab

The tab attaches a terminal only while a live record names that exact pane. An
idle shell, a stopped coordinator or another program is never shown or typed into.
Every queued key carries the coordinator's token, and the token is checked again
immediately before the key is written, so an old key cannot reach a new
coordinator in the same pane. A paste goes through the same checks.

Otherwise the tab shows a state from the daemon: starting, stopped or not running.
For a stopped coordinator it shows the exit code, the last 40 lines of that run's
log (at most 8 KiB, each line passed through the existing `redactDiagnostic`) and
the resume command. This also works after a reload. A new run replaces the log, and
the window's history is cleared at launch, so an old error is never shown for a new
run.

Two gaps in the prompt become reachable once views can come and go. I confirmed
both:

- *Interrupted paste*: if a paste is cut off, the parser waits for its end and the
  next key is lost. Each source now contains its own paste, and a client that
  leaves never ends another client's paste:
  - *Page*: the daemon passes a whole paste to tmux on stdin, with escape characters
    removed, and tmux writes it to the pane in one piece (`load-buffer` and
    `paste-buffer -p` in one command). It cannot be cut off or mixed with other
    input. Ordinary keys still go through the page's own client.
  - *Terminal*: `followConsole` owns its tmux client. When that client is gone, and
    only if no other terminal is attached, it sends the coordinator a private reset
    sequence. It also does this after detaching an earlier terminal and before
    attaching its own. If its terminal closes, it ignores SIGHUP until this is done.
    It works by polling its own client, so it sets no tmux hook and the owner's
    hooks keep working.
  - *Parser*: the reset drops the unfinished paste and keeps the edit made before
    it. A paste that arrives inside another no longer ends the outer one. There is
    no timeout, so a slow paste can never turn into keys.
- *Narrow page*: when a page resizes the window, a long edit wraps and the one-line
  clear leaves a stale row. The clear now covers every row the prompt occupies.

### Completion, detach, wipe and uninstall

*Automatic completion*, in `detachCompletedIssue` only: make the page read-only
with the final result; stop agent windows and views but keep `control`; clean the
clones and report refusals; write the exit code to the log; detach followers; and,
ignoring SIGHUP, remove the session last. The claim holds until the process ends.
Abandoned runs still get no clone cleanup.

A finished page keeps serving the report and pull request link, also after a
reload. The daemon checks for completion before it treats a missing session as a
reason to close the page. Only `detachCompletedIssue` asks for this, through an
explicit `finish` option. It is never inferred from saved state, so an explicit
detach, wipe, uninstall or abandon always revokes the page, even after completion.

*`coord detach N`* now also stops the coordinator, because both share the session:

1. Send SIGTERM and wait up to 30 seconds. A coordinator stops only between steps.
2. If it is still running, close nothing and return 1. Say that it will stop after
   its current step and to run the command again, and name its pid. If the issue is
   still starting, also close nothing, return 1 and say so.
3. Once its process has ended, claim the issue, remove the session, revoke the page
   and release the claim. Print that state was kept and how to resume.

*`wipe-issue`* claims the issue and *`uninstall`* claims the workspace before any
change, and both hold the claim to the end. If a coordinator or a start is live,
they refuse and name `coord detach N`. A start that arrives meanwhile is refused
before it touches a clone. Uninstall deletes the config before it removes the claim
directory, which matches today's order, so a start that claims later finds no config
and stops. Dry runs take no claim.

### Reopening a remote page

An explicit remote launch gets a one-time link even if a page is already open.
Redeeming it creates a separate pending credential. The open page's credential,
feed and reconnects keep working until the new page connects its status feed. Only
then does the pending credential replace the old one, and the old feed is closed
with the existing `DUPLICATE` code and a reason that says the session moved. An
unused link, a half-loaded page, a busy port or a failed browser launch leaves the
first page working. A pending credential expires with its link after 60 seconds.

### Launch check

`confirmLaunch` checks agents launched by this controller, after views have opened
or failed to open, or straight away when none are opened. It waits through the
injected `sleep`, at most 10 seconds, until the launcher shell has handed over to
any program, then looks once more a second later. Panes that were already running
add no delay. The result is running, exited or not confirmed.

Last output for an issue comes from the agent's existing run log, which keeps text
that was cleared from the screen. Manual mode has no such log, so its launch output
goes through a private named pipe to `coord manual`, which keeps the last 64 KiB in
memory. Nothing is written to disk. The pipe is closed when the check ends, on
errors and on signals. Even if `coord manual` is killed, the recorder loses its
reader and stops, so later work is never recorded.

## Exact File List to be changed or deleted

- `src/cli.ts`: the flows above; `run` accepts `--owner-ui`; the `remote` command
  with help; the hidden `remote-host`; detach; `manual` and `startIssue` refuse
  before launch when a clone's pinned Node is missing; `manual` prints exited or
  unconfirmed agents, omits "ready" and returns 1; the two help passages about
  undetected second runners go.
- `src/runLoop.ts`: an option that stops automatic restore from opening views. The
  `a` key and `coord attach` still open them. `restoreTerminals` reports agents
  that exited at launch, leaving out a dead reviewer reserved for final review.
- `src/interactive.ts`: the paste reset, a paste inside a paste, and clearing every
  row the prompt occupies.
- `src/terminal.ts`: optional adapter methods `hostConsole`, `followConsole`,
  `stopAgents`, `confirmLaunch` and `remoteLink`; the explicit `finish` option on
  `detachIssue`.
- `src/tmux.ts`
  - `ensureSession`: for a numeric issue, create the control window when the session
    exists without one, including a session rebuilt from a surviving linked one.
  - `hostConsole`: refuse a busy control window and name its program, then respawn
    it with the coordinator. The window stays when the coordinator ends. The
    caller's environment goes through `tmux source-file -` on stdin, never in
    arguments. A small wrapper detaches clients of the primary session when the
    coordinator ends. It never detaches the page, which uses its own linked session.
  - `followConsole`, `stopAgents`, `confirmLaunch` and the manual launch pipe.
    `agentPlacementDiagnostics` stays immediate and adds the exited agents' last
    lines.
- `src/xtermOwnerUi.ts`: a `control` view for numeric issues; `remoteLink`;
  registration of a completed issue without tmux; launch page HTML and link
  parsing shared with the desktop side; a missing browser opener becomes a note
  that suggests `coord remote`.
- `src/xtermDaemon.ts`: the console view bound to the coordinator's token, whole
  pastes for it, its state and last lines in the status feed, finished pages, the
  `finish` operation, and pending credentials.
- `src/paths.ts`: the claim directory and coordinator log paths; reject an agent
  ID of `control`, whose window would collide.
- `src/wipeIssue.ts`: hold the issue claim for the whole wipe.
- `src/install.ts`: hold the workspace claim for the whole uninstall; remove the
  empty claim directory, and include it when wiping a shared flat runtime.
- `src/verificationEnvironment.ts`: add `missingNodePins(clones, env)`, which asks
  what the installed launcher asks: is nvm present in this environment, and does
  `nvm use` succeed in the clone? One call checks each distinct pin once. Nothing is
  cached between calls, so a version installed later is seen. `NodePinError` gains
  the `nvm install <version>` command, because onboarding can fail there before
  doctor runs.
- `src/doctor.ts`: report `missingNodePins` as one `toolchain` finding per clone,
  even when no checks are configured, using doctor's own environment and home.
  `checkDeclarations` leaves out its generic "Install node" finding for a pin
  already reported this way.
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

- `src/coordinatorRunner.ts`: claim, hand over, release and read records, and the
  bounded coordinator log. The CLI, page daemon, wipe and uninstall need it.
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
   marker arrives within 20 seconds or the shell exits, end it and retry once with
   plain `sh` and a PATH that adds the user's local bin directory and any running
   tmux server's PATH. If a slow first attempt still gets through, the claim keeps
   it to one coordinator.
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
  one-time codes, linked sessions, the existing check of authority immediately
  before each write, `runTmux` with input on stdin, and the existing close codes.
- *Lifecycle*: `attachIssue`, `restoreTerminals`, `ensureSession`,
  `launchCommands`, `recordPaneExits`, `detachIssue`, `makeAgentClonesBaseReady`.
- *State and text*: `atomicWriteJson`, `issueCommand`, `renderIssueReport`,
  `redactDiagnostic`, `shellQuote`, `stripAnsi`, `describeExit`, and the existing
  agent log recorder.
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

Each case fails before the change, except the slow-paste guard in 13. No test file
is added.

`test/cli.test.ts` (fake loop and backend)

1. Two overlapping first starts, the first held before clone preparation: one
   preparation, one coordinator, and the winner's state intact when the other
   ends. The second joins.
2. Claims. A claimant is paused after it read a dead record; that record is
   removed, another start becomes the live owner, and the paused one then
   continues: it withdraws and the live record survives. A live pid running
   another command does not block. `resume --run` beside a live coordinator
   changes no hold.
3. A run started with owner UI none, with and without a terminal, returns the exit
   code; the redirected caller gets the log. On completion, agents stop, clones are
   cleaned and the session goes, in that order. Abandoning cleans nothing.
4. `detach` during a run and after completion: both revoke the page and neither
   asks for `finish`; automatic completion does. With the session really missing
   from the fake backend, `coord N` recreates it with the saved active roster,
   opens views once and leaves one coordinator. If the coordinator does not stop in
   time, detach closes nothing and returns 1. The same resume works when the session
   survives without a control window.
5. `wipe-issue` and `uninstall`, each held just after their first check, refuse a
   competing start, which changes no clone; the teardown leaves no record behind.
   With a live coordinator both refuse and its record survives, also when it has
   written its result but not yet removed the session; the caller still gets that
   result and exit code after a wipe that follows. Dry runs change nothing.
6. `remote-host` for a new, a running, a detached and a completed issue, and for
   one whose session survives with a live agent but no control window, prints one
   link line on stdout and ends while the one coordinator stays live. The live agent
   is not relaunched. The link arrives before any page connects, and stderr has no
   "Could not open owner views". With SIGHUP and closed output before the handover,
   the coordinator still starts. For `manual`, a first run and a second one each
   print a link and start no coordinator; an exited agent gives its last output, no
   link and exit code 1. No browser opener is called.
7. `manual` with an exited or unconfirmed agent returns 1 without "ready". A
   missing pinned Node stops `manual` and `coord N` before launch, using the
   command's own `NVM_DIR`; installing it lets the next call through.

`test/tmux.test.ts` (isolated real tmux, because pane behaviour is under test)

8. Hosting passes arguments and a multi-line environment value intact, refuses a
   busy window and clears old history. A caller started inside tmux attaches; when
   the coordinator ends, its terminal shows the final output, and a linked page
   client stays attached. A session without a control window gets one, and its
   running agent keeps its pid. With the real parser in the pane: after the caller's
   terminal is killed halfway through a paste, a key from the page runs once; when
   the page leaves while the caller is pasting, or the caller leaves while a plain
   tmux client is pasting, a final single `q` of that paste runs nothing; and a large
   page paste arrives whole.
9. Extend the cleared-output fixture to a manual launch with more than 64 KiB of
   output: the last line is reported, also when opening the views fails, and later
   output is not recorded. With a fake runner, an agent that exits while the page
   is opening is caught, a slow launcher is not confirmed, and running panes add no
   wait.

`test/xtermDaemon.test.ts`

10. Using the existing real-PTY fixture and the page harness: a coordinator started
    with owner UI none gets a page later; clicking the question in the header opens
    the Coord tab, and a key typed there answers it. A key queued before the same
    pane gets a new coordinator is dropped. An idle or reused pane is not attached.
    After a crash, a reload shows the redacted reason and resume command; after a
    resume it is gone.
11. After completion a reload shows the report and link, even with the session
    gone; an explicit close still revokes it. Manual pages have no Coord tab.
12. With an unused takeover link, and with one redeemed but not connected, the
    first page can still reconnect. A connected one moves the single writable feed.

`test/interactive.test.ts`

13. A slow paste split so that its last piece is a single `q` runs no command and
    keeps the edit, also when a second paste arrives inside it. After the reset, the
    next key runs once and the earlier edit is kept. A long edit redrawn at half the
    width leaves no stale row.

`test/runLoop.runner.test.ts`

14. Automatic restore in a hosted coordinator opens no view, while attach does, also
    for a paused issue. An agent that exits on restore is reported; a reserved
    reviewer is neither launched nor reported.

`test/remoteView.test.ts`

15. Move the two existing cases to `coord remote`, keeping their loopback, strict
    link, private file and no-link-in-arguments checks.
16. A tool available only through the server user's startup file is found; a
    noisy shell works; a shell that exits early falls back. Each starts the issue
    once. A path with spaces and quotes arrives unchanged.
17. A dropped connection reconnects without a second start. A table covers the
    errors above, and a busy port redeems no link.

`test/doctor.test.ts` and `test/onboard.test.ts`

18. A pinned version nvm lacks gives exactly one `toolchain` finding, with the
    install command, both with and without checks configured; an installed one gives
    none. Onboarding that fails while installing dependencies gives the same
    command. The existing 18.1.0 case gets a stub nvm.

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
- **Force the session closed if the coordinator is slow to stop.** That could
  interrupt a push or clone change halfway and still report success.
- **Numbered claims that replace one another.** The previous revision used these.
  If the highest record was removed, a delayed claimant could delete a live one.
- **Drop unfinished input after a quiet period.** The next key would still be lost,
  and the rest of a slow paste could run as keys.
- **End a paste with a tmux hook whenever a client detaches.** The previous revision
  did this. A client that was not pasting could end another's paste, and the hook
  would replace the owner's own.
- **Keep the result in the claim record.** The next claim could remove it before the
  caller had read it.
- **Record manual launches to a temporary file.** It has no size limit and keeps
  recording if `coord manual` is killed.
- **Run the coordinator inside the page daemon.** Upgrading replaces the daemon.
- **Accept a matching Node outside nvm.** Installed launchers would still exit,
  and changing how agents choose Node is outside this issue.
- **Pass the repository path on stdin.** A startup file that reads stdin could
  consume it.
- **Reuse an existing local tunnel when the port is taken.** That could send a
  one-time link to an unrelated program.

## Risks and Mitigations

- **Terminal and none modes change.** The keys, blocking and exit code stay the
  same. Three things differ: closing the terminal no longer stops the coordinator;
  `coord detach N` now does; and while it runs, earlier output is reached by
  scrolling in tmux, with the last 100 lines printed to the terminal at the end.
  The change is needed for a later page to reach the coordinator, and the docs
  describe it.
- **A hosted coordinator removes its own session.** That is its last step, after
  cleanup and writing the exit code. I confirmed that a process ignoring SIGHUP
  finishes normally after doing this.
- **Environment.** The caller's whole environment is passed, except variables
  that describe its terminal. macOS may ask again for permission to control
  Terminal, because the request now comes from tmux.
- **One terminal at a time.** A second `coord N` in another terminal moves the
  console there. The first says so and exits 0. Pages are not affected.
- **An unfinished paste over a dead SSH connection** stays open until the server
  notices the loss. Running `coord N` in another terminal ends it at once. A client
  the owner attached with plain tmux is not tracked, so its lost paste also needs
  this step.
- **Detach can take several attempts** during a long step, such as a verification
  run. The message says so.
- **Upgrades during a run.** A coordinator from an older version has no record
  and cannot be detected. The docs say to stop it first.
- **An agent that exits after the launch check.** Existing lifecycle reporting
  covers it, as today.
- **What I checked while planning**, on isolated tmux 3.7b servers and with short
  scripts on macOS:
  - environment values with newlines and quotes over stdin;
  - attaching from inside tmux with `TMUX` removed, detaching followers without the
    page, and stale history after a respawn;
  - that a detached caller's terminal loses the console's last output;
  - that the next key is lost after an interrupted paste; that it runs once after the
    reset; that no reset is sent while another terminal is attached; and that a
    200,000-character page paste arrives whole;
  - the parser change on a scratch copy, including the case where a paste's last `q`
    stopped the coordinator before;
  - creating a missing control window while an agent keeps running, and reading a
    log that was opened before its directory was removed;
  - that the named pipe keeps the last 64 KiB of oversized, cleared output, and that
    recording stops when its reader is killed;
  - a prototype of the claim: 24 rounds of 6 simultaneous claimants over a dead
    record, half of them mixing issue and workspace claims, had no overlapping
    owners and always at least one owner.

  tmux 3.4 is not yet checked.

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
`7e2acaf9bf703c12eb013bc09ffd2074316a9a7e`. Plan ballots:
`1ab7dade703c3d427e86e132905c5fef5506d016`. Verification ballots:
round 1 `360a9a635cdc007441a257cc1bea6a5d987cba73`, round 2
`fa14b5ea0d8f16a4f32309c7d047900506db5e4b`.

### Verification round 2

Antigravity approved and asked for no change.

| Change | Disposition |
| --- | --- |
| [verification-2:codex#1] | Incorporated: the hook is gone. Pages and terminals each contain their own paste, a leaving client cannot end another's, and owner hooks are untouched. Tests 8 and 13 cover both interleavings. |
| [verification-2:codex#2] | Incorporated: `ensureSession` creates a missing control window before views, registration or hosting, and the window stays after the coordinator ends. Tests 4 (local), 6 (remote) and 8. |
| [verification-2:codex#3] | Incorporated: a coordinator's claim lasts until its process ends. The result is in the log, which the caller already holds open, so a later wipe cannot take it away. Test 5. |
| [verification-2:codex#4] | Incorporated: `remote-host`, manual mode. Test 6. |
| [verification-2:claude#1] | Incorporated in `ensureSession` rather than `hostConsole`, because views may open before hosting. Tests 4, 6 and 8. |
| [verification-2:claude#2] | Incorporated: `remote-host`, manual mode. Test 6. |
| [verification-2:claude#3] | Incorporated: `remoteLink` prints the link without waiting for the page. Test 6. |

### Verification round 1

| Change | Disposition |
| --- | --- |
| [verification-1:antigravity#1] | Incorporated: Starting, resuming and joining, step 1; `remote-host`, which issues its link once, after the handover. Tests 4, 6 (detached issue) and 14. |
| [verification-1:antigravity#2] | Incorporated: `missingNodePins(clones, env)` takes the caller's environment and keeps nothing between calls, so no cache key is needed. Doctor drops the duplicate finding. Tests 7 and 18. |
| [verification-1:antigravity#3] | Incorporated: Reopening a remote page. Test 12. |
| [verification-1:codex#1] | Incorporated: the timeout is gone, and each source contains its own paste; see [verification-2:codex#1]. Tests 8 and 13. |
| [verification-1:codex#2] | Incorporated: the `remote-host` section. Test 6. |
| [verification-1:codex#3] | Incorporated: Starting, resuming and joining, steps 1 and 2. Tests 4, 6 and 14. |
| [verification-1:codex#4] | Incorporated: The Coord tab. Nothing but the claimed console is attached, and queued keys are bound to the coordinator's token. Test 10. |
| [verification-1:codex#5] | Incorporated: teardown holds the same claim as a start, and a coordinator holds its own until its process ends. Test 5. |
| [verification-1:codex#6] | Incorporated: the log is bounded to two 1 MiB files, the page shows at most 8 KiB of redacted lines, and the manual capture is a 64 KiB memory buffer that stops with its reader. The existing per-agent issue logs are unchanged; they are not new captures. Tests 9 and 10. |
| [verification-1:codex#7] | Incorporated: `finish` is an explicit option, and detach closes nothing until the coordinator has stopped, then holds the claim until teardown ends. Tests 4 and 11. |
| [verification-1:claude#1] | Incorporated: Following; the Risks text is corrected. Test 8. |
| [verification-1:claude#2] | Incorporated by a simpler rule than the one requested. Names are unique, so there are no numbers to go backwards, a delayed claimant cannot remove a successor, and wipe may remove ended records. Test 2 replays the failing order. |

### Plan ballots

| Change | Disposition |
| --- | --- |
| [ballot:antigravity#1] | Incorporated: The claim; Starting, resuming and joining. Tests 1 and 2. |
| [ballot:antigravity#2] | Incorporated: Completion, detach, wipe and uninstall. Test 3. |
| [ballot:antigravity#3] | Incorporated, and widened to every owner UI. Only the claimed console is attached. Tests 3, 6 and 10. The plan never had Enter-to-resume. |
| [ballot:antigravity#4] | Incorporated for blocking, exit code and a caller that disconnects. Rejected: not attaching. It would remove the terminal's keys, and the stated problems are avoidable: attaching works from inside tmux once `TMUX` is removed, detaching the primary session's clients left the linked page client connected, and the caller now prints the final output. Test 8. |
| [ballot:antigravity#5] | Incorporated: Reopening a remote page. Tests 12 and 17. |
| [ballot:antigravity#6] | Incorporated: one encoded word, a marker, a link prefix, and a plain `sh` fallback, so no interactive shell or tmux server is required. An interactive shell is still tried first, because Ubuntu users' PATH lines are often reachable only that way. Test 16. |
| [ballot:antigravity#7] | Incorporated: `missingNodePins`, `NodePinError` and doctor. Test 18. |
| [ballot:antigravity#8] | Incorporated: Launch check. Test 9. |
| [ballot:codex#1] | Incorporated: The claim. Tests 1 and 2. |
| [ballot:codex#2] | Incorporated by hosting every unfinished coordinator, so none is left outside `control`. Blocking and exit codes are kept. Rejected: UI-only detach, for the reason in Alternatives Rejected; state is kept and `coord N` resumes. Tests 3, 4 and 10. |
| [ballot:codex#3] | Incorporated: wipe and uninstall refuse first and exclude a new start until they end. Test 5. |
| [ballot:codex#4] | Incorporated: desktop steps 3 to 5 and the error table. Test 16. |
| [ballot:codex#5] | Incorporated: takeover only when the new page connects. Tests 12 and 17. |
| [ballot:codex#6] | Incorporated: the bounded per-run log, shown redacted when stopped and replaced by the next run. Test 10. |
| [ballot:codex#7] | Incorporated in this design's form. All views share one terminal, so there is one parser; pages paste in one piece, and a lost terminal's paste is dropped. tmux keeps partial escape and UTF-8 input in the client, so it never reaches the coordinator. Tests 8 and 13. |
| [ballot:codex#8] | Incorporated: tmux draws each view, and the prompt clear covers wrapped rows. Test 13. |
| [ballot:codex#9] | Incorporated: the manual launch pipe and the check after views open. Tests 7 and 9. |
| [ballot:claude#1] | Incorporated: The claim; Starting, resuming and joining. Test 1. |
| [ballot:claude#2] | Incorporated, with the reason the existing locks do not fit. Test 2. |
| [ballot:claude#3] | Incorporated: Design point 1 and the redirected caller. Tests 3 and 10. |
| [ballot:claude#4] | Incorporated, but at connection rather than redemption, as codex asked, which also covers a page that never loads. Tests 12 and 17. |
| [ballot:claude#5] | Incorporated: the explicit `finish` option. Tests 4 and 11. |
| [ballot:claude#6] | Incorporated: `TMUX` removed; only primary-session clients detached. Test 8. |
| [ballot:claude#7] | Incorporated: Launch check. Tests 7, 9 and 14. |
| [ballot:claude#8] | Incorporated: last output comes from the run log or the manual pipe. Test 9. |
| [ballot:claude#9] | Incorporated. The launcher is unchanged. Test 18. |
| [ballot:claude#10] | Incorporated: desktop steps 4 and 5. Test 16. |
| [ballot:claude#11] | Incorporated in `src/runLoop.ts`. Tests 6 and 14. |
| [ballot:claude#12] | Incorporated: Completion, detach, wipe and uninstall. Test 4. |

### Review findings about this plan

- **Codex 1** (running elsewhere, idle shell input): incorporated; see
  [ballot:codex#2] and [verification-1:codex#4].
- **Codex 2** (late claim, `resume --run`, stale removal): incorporated; see
  [ballot:codex#1] and [verification-1:claude#2].
- **Codex 3** (evicting the working page): incorporated; see [ballot:codex#5].
- **Codex 4** (`finish` on explicit detach): incorporated; see
  [verification-1:codex#7]. Its request that detach leave the coordinator running
  is rejected; see [ballot:codex#2].
- **Codex 5** (install command before doctor, cleared output): incorporated; see
  [ballot:claude#9] and [ballot:codex#9].
- **Codex 6** was about codex's plan, but its paste problem also occurs here and
  is fixed; see [verification-1:codex#1].
- **Antigravity 3** (accept a matching Node on PATH): rejected. The installed
  launcher exits without nvm, so refusing first is accurate. Its cost concern is
  met by checking each distinct pin once per command.
- **Antigravity 4** (attach inside tmux, page detached): the first is fixed. The
  second did not occur when tested; see [ballot:antigravity#4]. Its window-size
  concern is met by the prompt clear, as every view already shares one window.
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
