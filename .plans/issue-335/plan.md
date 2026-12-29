# Issue 335 — One coordinator console and a remote desktop command

The runner owns coordination. The browser can join its console at any time. Only the desktop command needs to stay open for the SSH tunnel.

## Exact File List to be changed or deleted

- `src/cli.ts` — command routing and help, runner ownership, detached startup, console wiring, readiness and automatic teardown.
- `src/interactive.ts` — accept an optional browser connection to the existing prompt and redraw its current state.
- `src/terminal.ts` — pass invocation-specific browser launch behavior and distinguish automatic completion from explicit close. Expose an optional startup check on the adapter.
- `src/tmux.ts` — check agent launches and report retained output. Distinguish headless registration from verified browser connections.
- `src/runLoop.ts` — check restored panes, propagate successful restoration to the remote starter and preserve the final-review exception.
- `src/xtermOwnerUi.ts` — headless registration, private one-time launch request, daemon control and completion handling.
- `src/xtermDaemon.ts` — bind the live console to the authorized page, support headless launch and retain read-only results.
- `templates/xterm/client.js`, `templates/xterm/index.html` — Coord tab, question focus, connection states, result and link, accessible terminal labels.
- `src/doctor.ts`, `src/verificationEnvironment.ts` — check the launcher’s Node pin independently of project checks and supply installation guidance.
- Delete `scripts/remote-view-host.sh` and move the reusable desktop code out of `scripts/remote-view.sh`, removing that public entry point.
- `test/cli.test.ts`, `test/interactive.test.ts`, `test/xtermDaemon.test.ts`, `test/remoteView.test.ts`, `test/tmux.test.ts`, `test/runLoop.runner.test.ts`, `test/doctor.test.ts`, `test/onboard.test.ts` — extend the cases below.
- `README.md`, `docs/coord-driver.md`, `docs/setup-workspace.md` — local and remote examples, installation, controls, one-runner behavior, disconnect, resume and results. Remove the old manual server startup steps and conflicting concurrency and teardown guidance. Update the obsolete script paths in `docs/repo-map.md`.

## Exact file list to be created

- `src/runnerConsole.ts` — one place for the runner’s lifetime claim and authenticated connection to the workspace viewer. The CLI and daemon both need to identify the same live owner independently of the browser.
- `scripts/lib/remote.sh` — internal Bash helper moved from the desktop script. This keeps its working OpenSSH control, traps and reconnect loop behind the CLI. There is no companion script on the server.

## Reuse and Scope

Keep the existing foreground-controls test and its `pausedSoloIssue` fixture, the browser test’s VM page and `requests` helper, the SSH fixture in `test/remoteView.test.ts`, and the isolated tmux exit tests. These already exercise raw keys, page ownership, process arguments and real pane exits. Extend them without adding a test harness. No changes to agent delivery policy, workflow scheduling, durable state schemas, dependencies or cloud setup.

### One owner from startup to cleanup

Keep `runCli`, `startIssue`, `runIssue`, `CoordinatorRunLoop.run` and their existing foreground exit codes. Resolve the product, config, saved roster, legacy runtime and mailbox with `resolveStart`, `existingIssueRuntime` and `existingContext`. Use the effective, checked runtime root and issue number for one cross-process claim. Place it outside the issue directory so a fresh start still sees an absent issue and rollback cannot remove the claim.

Acquire before clone preparation, updates, session creation, an initial tick or a `resume --run` mutation. Cover numeric fresh and resumed runs, `run`, `resume --run`, and the remote child. Guard `start` through its existing single tick and return. Recheck durable state under ownership. Release in the outer finally after interactive work settles and any completion cleanup finishes. Keep plain resume, status and the other owner controls available. An explicit competing run gets an attach instruction. Attach, browser opens, reconnects and reloads can only observe or use existing terminal recovery.

Use `containedPath`, `assertNoSymlink` and the local PID, hostname and random owner token pattern from `tryAcquireLock`. A crash can leave a stale owner with several simultaneous claimants. Publish a private directory containing a complete, uniquely named owner record by atomic same-parent rename onto the claim path. An occupied nonempty directory excludes competitors. Release or reap only the specific token filename inspected, then remove only an empty directory. Reap only a proven dead local PID. Treat ambiguous owners as busy. This avoids a delayed stale cleanup unlinking a successor. A slow startup, a missing WebSocket or an idle tmux shell never authorizes takeover.

Publish a ready phase on the same token only after the first successful terminal setup and entry into the interactive loop. Waiters reread the token and phase, never partially initialized state. A one-shot start releases without becoming a long-running owner. If it wins a race, a waiting remote command can then claim the durable run. Keep the runner record outside agent write grants.

### Live Coord tab

Extend `startInteractiveSession` with an optional browser input/output attachment. Feed individual binary key or paste frames to its existing decoder and serialized dispatch. Mirror raw output and runner logs, keep a bounded in-memory tail and redraw the banner, current prompt and menu on connection. Use xterm newline conversion and bounded resize events. Retain the local TTY’s raw-mode handling and restoration. With no local TTY keep redirected streams log-only and allow the browser to use the same parser without reading stdin. Reuse `InteractiveCommands`, `loop.reminders`, `queueOwnerGuidance`, `applyOwnerAnswer`, confirmations and the runner’s abort controller. Socket close detaches a view without sending EOF or aborting the loop.

Have the owner connect out to the existing loopback daemon through `ws` when `readDaemon` finds it, including on a later xterm attach or daemon replacement. Retry independently of workflow ticks and release timers and sockets on exit. Use an internal upgrade with no browser Origin, the control bearer header, matching daemon instance, live claim token, issue and `startIdentity`. Keep these secrets out of page data. No new listener or dependency is needed. A numeric page gets a distinct feed-scoped console socket. Reuse Host/Origin validation, credential, generation, single live feed, heartbeat and buffer limits. Verify the current owner, feed, primary, issue identity and active state again after awaits and before forwarding input. Drop queued input on disconnect, uncertainty, owner change or revocation. Never route it to an idle shell.

In the client reuse the tab, fit, copy, focus and retry code. Label the numeric console **Coord** and keep it separate from agent IDs, `ownerSnapshot` samples, drop handling and verified-agent counts. Manual pages retain just their agents. Route every pending question, including one with no unique agent, to Coord. Refocus the current question menu by ID when safe, preserving edits and never sending an answer on click. Keep agent alerts and deduplication intact. Disable input during startup and reconnect. After quit, interrupt, crash or a one-shot start, show stopped with the scoped `issueCommand("run", ...)` and advice to rerun the desktop command remotely. Rebind to a resumed owner of the same issue.

### Finish without leaving a writable terminal

On matching completed cursors, transition the page to read-only before checking for a missing primary. Invalidate all input, dispose agent PTYs, close console access and stop terminal retries without letting a terminal close event revoke the status page. Send `renderIssueReport` and `publication.url` over the authenticated feed, select Coord and render the report as text with a separate validated HTTPS pull request link when available. Refresh from saved state for late post-completion results, reload and reconnect, including completion during an outage.

Have `detachCompletedIssue` select a completion operation in `closerFor` and `viewerControl` that makes this same transition before killing sessions. Preserve deferred hooks, Terminal cleanup, clone readiness, refusal reporting and quit semantics. An explicit detach, abandonment, wipe, changed start or shutdown still revokes access. An unavailable state suspends access. For a new remote request after teardown, let authenticated control create a result-only registration from matching saved start and completed cursors, with no primary, PTYs or terminal upgrades.

### Desktop and host

1. Dispatch `coord remote <ssh-host> <issue|manual> <repository-on-that-host>` before local workspace resolution. Invoke the internal helper by absolute path and argv, propagate interrupts and exit status. Reject option-like hosts, invalid issue strings, empty paths and line breaks. Preserve remote-home relative paths, including the desktop shell’s expansion of `~/`. Pass the key and path as data on stdin to a fixed SSH command. Never interpolate them into remote shell code.
2. Preserve a private temporary directory, one OpenSSH master, keepalives, explicit forward failure detection, same-port `127.0.0.1` binding and destination, and signal/exit cleanup. The fixed command locates the installed coord, checks for the new host operation and restores the tool PATH from tmux when available. Support a cold server using the installed wrapper, local bin and Node selection without requiring a running tmux server. Validate the request again on the host and use `resolveWorkspaceFromProduct` with the server checkout as cwd. Report the host and SSH, installation/update or onboarding remedy, and identify a busy desktop port and how to release it.
3. For manual use the existing manual preflight, conflict check and `ensureSession`. For a live issue wait for startup to finish, then use `attachIssue` / `restoreTerminals` with the saved active roster. For absent or stopped work spawn the installed Node CLI via `process.execPath` and `coordCliEntry()` in a detached process group with ignored standard streams and a temporary IPC channel. The child takes the same claim and follows the numeric path. A concurrent loser joins the winner. Wait for confirmed terminal registration and runner initialization, or return a bounded startup error on failure, early exit or timeout. Disconnect IPC and unref after handoff. Loss of the parent or IPC must never terminate the child. Refuse abandoned work. For completed work reopen the saved read-only result without starting a runner or agents.
4. Pass a headless launch choice through the terminal backend to `browserBatch` on fresh start, restore, subsequent in-run attaches and manual launch. Register the same `Registration`, including `PrimaryIdentity`, without opening a browser, generating a local launch file or waiting five seconds for a client. Return an explicit registration acknowledgement, distinct from a verified connection. Check it even when the normal fallback would only log a warning. Leave desktop `launchBrowser`, fallback commands and frozen settings intact.
5. Have the short-lived host operation request a fresh code from authenticated daemon control for the checked registration. Reuse the existing code map, 60-second expiry, single redemption, credential redirect and revocation. Allow headless entries without a file. Keep this separate from automatic launch coalescing. Allow a stale feed to expire after a lost tunnel and preserve an active first viewer. If still occupied, explain how to close the other copy and retry. Return exactly one launch URL on the private SSH stdout stream. Keep diagnostics separate and never echo raw responses, links, credentials or tokens in errors, logs or argv.
6. Require successful SSH exit and validate the entire reply as one line matching `http://127.0.0.1:<port>/launch/<64 lowercase hex digits>`, port 1–65535. Check byte length before shell parsing can discard NULs or trailing newlines. Only then request the forward and open a private, no-referrer redirect file with the desktop opener. Keep only its path in argv. Use umask 077, disable tracing and remove temporary files and the master on exit. Reconnect with the identical forward and batch mode, without rerunning the host command or redeeming another link. The page resubscribes with its existing credential. A new invocation can request a new launch.

### Setup and launch failures

Share the regular-file and pin parsing in `verificationEnvironment`. Add a bounded, read-only launcher probe using the clone cwd, inherited environment, `NVM_DIR` fallback and the same `nvm use` resolution as `launcher_environment`. A matching coordinator Node alone cannot prove that selection works. Do not evaluate pin text or install anything. Distinguish missing nvm, unavailable pin and unreadable input. Report path, version and `nvm install` from the pinned directory. Include the remedy on `NodePinError` when dependency preparation fails before onboarding reaches doctor. Preserve verification’s existing PATH and alias handling.

Check product and relevant clone root pins in doctor independently of `unresolvableCommands` (it skips empty command lists). Reuse toolchain findings and onboarding’s existing doctor result, avoiding duplicate generic executable advice. Check the selected clones after fresh branch preparation before maintenance or launch, and preflight missing/dead panes before manual or issue repair, including paused recovery. Keep healthy panes and Grok preflight intact.

Add a structured tmux startup check used by `defaultStartEffects`, `defaultManualUi` and `restoreTerminals`. Use one short bounded settling interval for newly launched panes, then check again after any slow viewer open, immediately before reporting success. Match exact session, window and pane, using the existing identity and placement formats. A dead pane (even exit zero), missing target or unconfirmed inspection cannot count as ready. Retry ambiguous reads within the bound without killing an uncertain pane. Use `describeExit`, `capturePane`, `stripAnsi` and a bounded control-stripped tail from the current launch’s private log if the screen was cleared. Manual mode can use retained pane history without persistent logging. Name each affected agent, output or its unavailability, and recovery. Keep viewer failure distinct from agent death. Fail before the ready banner and first messages, propagate nonzero, clean up fresh-start effects before rollback and preserve existing runs on repair failure. Keep authority checks and exclude a dead reviewer reserved for the final-review restart path.

## Tests

Extend existing fixtures. Each group targets a gap in the current behavior.

- `test/cli.test.ts` — use `setup`, `fakeLoop`, `successfulStartGit`, `pausedSoloIssue` and injected terminals. Hold the first start before runtime creation, race numeric, remote, run and resume attempts, then attach. Assert one preparation and loop, no losing resume mutation, continued state-only controls, and safe release after quit or failure. Exercise competing stale recovery, including a delayed cleanup against a successor. Verify fresh rollback and manual nonzero with no ready text on a launch failure.
- `test/interactive.test.ts` — extend the PassThrough fixture to drive browser keys, split input, paste protection, question redisplay and confirmation through the same commands. Disconnect mid-run and rejoin. Verify quit and Ctrl-C still stop the runner.
- `test/xtermDaemon.test.ts` — extend the VM page and `serve` / `requests` fixtures with the existing runtime fixture, fake PTY and tmux responses. Cover numeric versus manual tabs, both question targets, authenticated round-trip input, stale feed/owner rejection, stopped and resumed console, and completion with the primary gone. Reconnect and reload to see the result and PR with no writable sockets. Explicit close must revoke. Keep the existing real PTY tests.
- `test/remoteView.test.ts` — adapt the fake SSH, installed command and opener to the public CLI. Exercise a cold numeric start, second invocation, manual, literal spaced/metacharacter paths, link expiry/replay at the daemon boundary, lost master and reconnect, and cleanup. Verify no server opener, same loopback endpoints, no repeated launch on reconnect and no secret in argv/output. Cover failed SSH, old/missing install, missing onboarding, malformed or extra reply data and busy port. Exercise the real host dispatch with injected launch effects and a small detached child that survives IPC closure, without cloud or live credentials.
- `test/tmux.test.ts` and `test/runLoop.runner.test.ts` — extend isolated exit diagnostics and held-run recovery. Use a launcher that prints and exits during startup, check the tail, failed manual and numeric readiness and live sibling preservation. Simulate an uncertain inspection and a dead reserved reviewer in the existing runner fixture.
- `test/doctor.test.ts` and `test/onboard.test.ts` — use `installed`, `report` and `product` with controlled nvm and PATH. Cover an unavailable root pin with no checks, early dependency failure, and successful selection after installation. Adapt the existing pinned dependency fixture to supply nvm. Verify the install command and that no agent starts on a missing pin.

For implementation, run `pnpm build`, `pnpm typecheck`, `pnpm lint` and these full files from the repository root.

```sh
pnpm exec vitest run --config vitest.config.ts test/interactive.test.ts test/xtermDaemon.test.ts test/remoteView.test.ts test/tmux.test.ts test/runLoop.runner.test.ts test/doctor.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts test/onboard.test.ts
```

For operator acceptance on an onboarded test project, open a local numeric xterm issue and a Mac-to-Ubuntu remote issue. Check status, pause, steering and a question, reload and reattach, cut SSH, reconnect and rerun after quitting the tunnel. Check one unchanged runner PID and surviving agents, then the final PR after teardown. Confirm manual has only agent tabs. Record any unavailable platform coverage separately.

## Alternatives Rejected

- Launching a coordinator from each page or typing into the existing control window could duplicate a foreground run or send owner input to a shell.
- Running the workflow inside the viewer daemon would tie progress to daemon upgrades and shutdown. A detached server process keeps the local foreground lifecycle and existing scheduling.
- Scraping a server launch file or substituting an opener depends on a desktop launch succeeding before SSH can deliver the page. Explicit registration and redemption remove that race.

## Risks and Mitigations

- A long dependency install or vendor update can outlast a request. Use the unique owner record, bounded waits and an explicit startup acknowledgement. Never infer death from a timeout.
- A new failure after `startSession` can occur before `startIssue` receives its cleanup callback. In that interval `defaultStartEffects` must close the newly created views and session itself, after capturing the error. Preserve the existing durable recovery rule once the first tick begins.
- A connection can disappear while a destructive choice is pending. Invalidate the old connection, discard unaccepted bytes and revalidate captured IDs. Never replay input during recovery.
- Completion can race a poll, a queued key or an explicit detach. Make the result transition idempotent, gate input at use and keep explicit revocation final. Recheck the start identity even on read-only reconnect.
- An agent may exit later in a long run. Startup checks cover launch through the final readiness sample. Existing lifecycle observations, holds and pane diagnostics continue thereafter.

## Conclusion

The owner can start or rejoin a server issue with one desktop command and use the same coordinator controls locally or remotely. Browser and tunnel lifetime stay independent of the workflow. Completed pages keep a readable result, and failed launches identify the agent and the next step.
