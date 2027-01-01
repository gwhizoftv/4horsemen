# Issue 397 — Test-owned tmux servers

## Exact File List to be changed or deleted

- `test/tmux.test.ts` — migrate the literal text, agy, review, realOwnerViews, coord-test and clipboard runners. Give realOwnerViews and clipboard separate primary and PTY endpoints in the same fixture. Change slowShellTabs' shell shim to use the quoted absolute primary path with -S. Keep generated follow scripts, manual commands and attach clients on the discovered primary socket. Replace final kill-server calls and stop implementations with awaited fixture disposal. Preserve intentional in-test session kills and restarts.
- `test/xtermDaemon.test.ts` — register both coord-view and coord-missing fixtures before new-session, including skip paths. Enclose startup, identity lookup and serve in the protected scope. Register daemon shutdown when available and ensure it cannot prevent server cleanup. Preserve explicit -S routing through the instrumented runner, including recreation and the unrelated session on the same test server.
- `test/cli.test.ts` — acquire the fixture before starting sentinel. Use its path for both synchronous -S calls and the child's TMUX value, retaining the fake gh directory separately. Track the active CLI child immediately, stop and await it on exceptional exit before disposing the server. Preserve all six distinct console outcomes and sentinel checks.

No deletions.

## Exact file list to be created

- `test/support/tmuxFixture.mjs` — one test-only module for private socket allocation, cleanup and a worker-independent watchdog. Use plain Node ESM so the same file can run directly in a fork without Vitest, a loader or a build. Keep Vitest registration in the suites. No new dependencies.

## Reuse and Scope

Reuse TmuxRunner, TmuxResult, runTmux, TmuxController, realOwnerViews, slowShellTabs, serve, the CLI spawnSync wrapper and existing availability skips. Preserve -u, -f /dev/null, locale, clipboard environment, stdin, command transformations and AbortSignal forwarding. Keep existing roots for ordinary files. Leave production tmux and coord teardown unchanged.

Carry the above creation and cleanup inventory into the PR. Recheck all three Vitest tiers and shared helpers for tmux invocations, shell strings, environment routing, controller defaults and CLI launch paths. The owner tabs can start sessions via pasted shell commands. The clipboard terminal runs real clients. CLI children inherit the sentinel endpoint even with VITEST removed. Count these indirect paths alongside direct new-session calls. Exclude version probes, fake binaries in bootstrap and remoteView, injected runners in integration and run-loop tests, and string-only assertions after confirming they cannot launch a server.

## Tests

Extend `test/tmux.test.ts` using the existing real-tmux guard and expect.poll. Use simple long-lived pane commands and capture server and pane PIDs independently via display-message. No Git fixtures.

1. Throw a deliberate setup error immediately after primary and PTY startup inside the protected scope. Assert the original error, both servers and panes gone and both paths absent. Keep a separately allocated live fixture throughout, verify its original PID, session and socket survive, then dispose it normally and verify exit and path removal. Include a stopped endpoint with a residual Unix socket (bind and close a local socket using a subprocess terminated without unlinking it) to exercise stale-file removal deterministically.
2. Exercise the same cleanup routine with a controlled shutdown function that throws for one live endpoint and returns nonzero for another. Verify both attempts, both PID/path pairs in the failure and retained live sockets. Release both with real cleanup in finally. This isolates the failure paths without relying on timing.
3. Start a minimal Node child using the fixture, wait for its startup message with socket and PIDs, terminate that worker abruptly and verify watchdog reclamation of processes and socket. Keep an independent cleanup fallback in the parent. Use bounded polling only for asynchronous exit. These cases expose missing setup protection, silent/short-circuited shutdown and loss of worker cleanup respectively.

During implementation run `pnpm test:fast test/tmux.test.ts test/xtermDaemon.test.ts` and `pnpm test:system test/cli.test.ts` in full with real tmux installed. Check for skips and record actual results and the audit in PR evidence.

## Alternatives Rejected

Socket prefixes, VITEST flags and broad process or /tmp sweeps cannot distinguish concurrent owners. A worker exit handler alone cannot handle SIGKILL. Private absolute sockets avoid changing process-wide TMUX_TMPDIR and keep nested clients unambiguous.

## Risks and Mitigations

- Allocate a short mode-0700 mkdtemp directory under /tmp per fixture, canonicalize it and retain its device, inode and uid. Reserve fixed primary and optional PTY paths before any command. Clear inherited TMUX and TMUX_PANE for direct runners. Keep the directory outside recursive roots cleanup. Reject changed directories, symlinks, foreign files and unexpected endpoints. Never fall back to the default socket.
- Register an idempotent async disposer immediately in each suite's existing afterEach registry flow before ordinary roots removal, also calling it in finally for prompt release. Drain all fixtures even on errors. Close admission to new commands on teardown, abort or drain pending launches and stop producers first. Thus a timed-out body cannot restart a disposed fixture. Use a shared disposal promise and bounded real-time deadlines within hook limits.
- Before allowing startup, fork the module in watchdog mode with detached process group, private IPC and ignored ordinary stdio. Pass only the allocated directory identity and endpoint list as ownership scope. Require readiness. On worker disconnect run the same cleanup independently, including probing reserved paths if startup was interrupted before PID reporting. On normal disposal keep the watchdog armed until verified cleanup, then acknowledge and exit. Surface unexpected watchdog loss and log orphan cleanup failures. No global registry or scanning.
- Capture server PID, socket_path and pane PIDs via tmux formats on startup and refresh across server generations and before shutdown. Share observations with the watchdog. Validate exact canonical socket and private directory ownership before targeting it. Track process start identity to avoid PID reuse. For interrupted startup allow bounded settling and recheck for late creation. Treat ambiguous identity or probe failures as errors and preserve evidence.
- Attempt bounded kill-server separately for every owned endpoint, PTY first, collecting throws and nonzero results. Poll recorded processes for exit and re-query endpoints independently of command status. Check pane descendants from the pre-shutdown process tree and terminate lingering proven children only after revalidating identity. Treat confirmed absence as success even after nonzero exit. Distinguish stale sockets with refused connections from unreachable live servers using recorded PID checks and a fresh process check for the exact private -S invocation. Fail closed on uncertainty. Only after confirmed exit unlink residual owned socket nodes after rechecking identity, then remove the empty directory. Aggregate failures with every surviving server PID and absolute path, remaining pane PIDs and command diagnostics. Preserve body errors alongside cleanup failures.

## Conclusion

Every real startup path gets a private endpoint and a cleanup owner before launch. Independent process and filesystem assertions verify teardown while a concurrent session remains usable. The watchdog covers loss of the test worker without touching actual coord runs.
