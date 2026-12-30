# Issue 377 Implementation Plan: Local `xterm` Clean Handoff & Exit

## Summary

When running `coord <N>`, `coord run --issue <N>`, or `coord resume --issue <N> --run` in a local interactive TTY with effective `ownerUi === "xterm"`, `runIssue` currently calls `followRunner` with `terminal.followConsole`, which creates a linked `<session>-control` tmux client and runs `tmux attach-session` in the launching terminal even though the browser **Coord** tab is already attached to that same `control` window.

Once the `xterm` browser viewer is confirmed connected/reused (`OpenOwnerAgentClientsResult` has `status === "opened"` and `viewer === "xterm"`) and the hosted coordinator has claimed ownership, local interactive `xterm` invocations will print a concise status message pointing to the browser **Coord** tab (with `coord attach <N>` and `coord detach <N>` hints) and exit `0` without calling `terminal.followConsole`. All pre-handoff diagnostics, immediate startup crash exit codes, live-rejoin terminal restoration and completion/exit races, browser-failure fallback to `terminal.followConsole`, non-TTY log following, non-`xterm` / `--owner-ui` overrides, and `coord remote` / `coord remote-host` remain intact.

## Exact File List to be changed or deleted

1. **`src/runLoop.ts`**
   - Import `OpenOwnerAgentClientsResult` from `./terminal.js`.
   - Change `CoordinatorRunLoop.restoreTerminals(beforeRepair?: () => Promise<void>)` (lines 1542–1591) from `Promise<void>` to `Promise<OpenOwnerAgentClientsResult | null>`:
     - Return `null` when `this.terminal === null` or when `this.skipOwnerViews` skips `openOwnerAgentClients` (`!opened`).
     - Otherwise return `opened` after logging its summary.
2. **`src/coordinatorRunner.ts`**
   - Update `followRunner` (lines 336–438) so local live-rejoin restoration keeps holding the original run's `coordinator.log` and `coordinator.log.1` file descriptors open across asynchronous `restore()` (preserving protection against concurrent completion, teardown, wipe, or successor replacement) while supporting clean browser handoff without dumping log tail / hotkey banners:
     - Widen `attach` backwards-compatibly from `(() => Promise<void>) | undefined` to `(() => Promise<string | false | void>) | undefined`.
     - Track `let attached = Boolean(attach)` and `let handoff: string | undefined`.
     - Skip calling `attach` if `completing()` is already true after `restore()` (`if (!join || exitLine.test(tail) || !fstatSync(current).nlink || (join === attach && completing())) continue;`).
     - When `join === attach`:
       - If `result` is a `string`, store `handoff = result`.
       - If `result === false` (browser failed and no console attach adapter/pane is available), switch `attached = false` and flush any buffered `tail` (`if (tail) output(tail.replace(exitLine, ""))`) so the caller degrades to live log streaming and signal forwarding.
     - In `if (attached)`: when `!exitLine.test(tail) && await alive() && !completing()`, if `handoff !== undefined`, write only `output(handoff)` and return `0` (skipping `printTail()` and `"Coordinator still running..."`). Otherwise keep existing `printTail()` + `"Coordinator still running..."` behavior.
     - Replace the remaining `!attach` / `attach` checks in `readRemaining`, final `printTail()`, and crash-newline formatting with `!attached` / `attached`.
3. **`src/cli.ts`**
   - Widen `CliRunLoop.restoreTerminals` (line 132) to `Promise<OpenOwnerAgentClientsResult | null | void>` so existing test mocks returning `void` remain valid while `CoordinatorRunLoop.restoreTerminals` returns `OpenOwnerAgentClientsResult | null`.
   - Extend `CliDependencies.startEffects` return type (lines 151–159) to `Promise<{ cleanup: () => Promise<void>; ownerViews?: OpenOwnerAgentClientsResult | null }>`.
   - Update `defaultStartEffects` (lines 1002–1019) to capture `ownerViews = await terminal.openOwnerAgentClients(input.issue, input.agents)` when `!headless`, pass it to `reportOwnerAgentClients(ownerViews, log)`, and return `{ cleanup: () => terminal.stopSession(input.issue), ownerViews }`.
   - Update `attachIssue` (lines 1397–1405) to return `Promise<OpenOwnerAgentClientsResult | null>` via `(await loop.restoreTerminals(...)) ?? null`.
   - In `runForeground` (`startInteractiveSession` `commands.attach`, line 1439), wrap as `attach: async () => { await attachIssue(paths); }` to preserve `InteractiveCommands.attach(): Promise<void>` without editing `src/interactive.ts`.
   - Update `startIssue` (lines 1670–1844) to return `Promise<{ paths: IssueRuntimePaths; loop: CliRunLoop; ownerViews: OpenOwnerAgentClientsResult | null }>` with `ownerViews: effects.ownerViews ?? null`, and pass `started.ownerViews` from the numeric `coord <issue>` entry point (lines 1920–1921) to `runIssue`.
   - Add a small helper `isXtermBrowserOpened(result: OpenOwnerAgentClientsResult | null | undefined): boolean` checking `result?.status === "opened" && result.viewer === "xterm"`.
   - Update `runIssue(paths, resolution?, started?, startedViews?)` (lines 1501–1638):
     - Compute `const workspace = issueTerminalWorkspace(paths, ownerUi);`, `const terminal = terminalBackend.create(workspace);`, and `const isXterm = workspace.settings?.kind === "xterm";`.
     - Track `let ownerViews: OpenOwnerAgentClientsResult | null = startedViews ?? null;`.
     - Update `restore` so invoking it records `ownerViews = await attachIssue(paths, joined ? "join" : "resume");` (covering both stopped-resume before `hostConsole` and live-join inside `followRunner`).
     - After `if (reply) return link();`, compute `tty = input.isTTY && output.isTTY` and `const xtermHandoff = \`Coordinator running in the browser Coord tab. Use coord attach ${issue} to reopen it or coord detach ${issue} to stop.\\n\`;`.
     - For fresh start or stopped resume (`!restore && !state.completed`): if `tty && isXterm && isXtermBrowserOpened(ownerViews)`, write `io.stdout(xtermHandoff)` and return `0` without calling `followRunner` or `terminal.followConsole`.
     - Build `attachConsole` from `terminal.followConsole && record.pane`.
     - When `state.completed` is true (rejoining an already-completed issue finishing teardown) or `!tty`, pass `attach = undefined` to `followRunner` so teardown output streams without spawning `tmux attach-session`.
     - When `tty && !state.completed`:
       - If `!isXterm`, pass `attachConsole` (unchanged behavior for `terminal`/`none` and explicit `--owner-ui none`/`terminal` overrides).
       - If `isXterm && (restore || attachConsole)`, pass an `attach` callback that returns `xtermHandoff` when `isXtermBrowserOpened(ownerViews)`, otherwise calls `await attachConsole()` (browser-failure fallback to local console) or returns `false` if no `attachConsole` exists.
4. **`test/runLoop.runner.test.ts`**
   - Update the existing `restoreTerminals()` assertion at line 530 (`resolves.toBeUndefined()`) to assert the returned `OpenOwnerAgentClientsResult` for each of `"unsupported"`, `"failed"`, `"unlisted"`, and `"already-open"`.
   - Assert `null` is returned when `skipOwnerViews: true` (line 113) and `{ status: "opened", count, viewer: "xterm" }` when `xterm` browser open succeeds.
5. **`test/cli.test.ts`**
   - Add focused tests covering local `xterm` start, resume (`coord run` and `coord resume --run`), live rejoin, concurrent completion/exit during live rejoin, already-completed teardown rejoin (`state.completed && joined`), browser-failure fallback (`failed`/`unsupported`) to `followConsole`, explicit `--owner-ui none` and `--owner-ui terminal` overrides on an `xterm` workspace, non-TTY log following, and immediate hosted-coordinator crash before claim handover.
6. **`docs/coord-driver.md`**
   - Update *Browser views and attention* and *Foreground interactive controls* to document that local interactive `xterm` launches (`coord N`, `coord run`, `coord resume --run`) return to the shell once the browser page and **Coord** tab are confirmed open, falling back to attaching the terminal console if the browser fails to open, and keeping log following with `SIGINT`/`SIGTERM` forwarding when stdin/stdout are redirected.
7. **`docs/setup-workspace.md`**
   - Briefly note in *Browser terminals* that local `coord <N>` / `coord run` exits back to the shell once the browser page and **Coord** tab are up.

## Exact file list to be created

None. All implementation, test, and documentation changes belong in existing files listed above.

## Reuse and Scope

- **Reused existing types and helpers**:
  - `OpenOwnerAgentClientsResult` and `issueTerminalWorkspace(paths, ownerUi)` in `src/terminal.ts` (already resolve `--owner-ui`, `start.json`, and workspace config precedence and carry `viewer?: "xterm"` on `"opened"`).
  - `TmuxController.openOwnerAgentClients` in `src/tmux.ts` (already returns `{ status: "opened", count: agents.length, viewer: "xterm" }` for both initial browser open and `onlyMissing: true` reuse/verification, and `{ status: "failed", ... }` on failure).
  - `reportOwnerAgentClients` in `src/cli.ts` (already logs `"Connected N browser terminal(s)."` and failure manual commands).
  - `followRunner` in `src/coordinatorRunner.ts` (already owns log-descriptor retention across `restore()`, log rotation, `completing()` detection, `paneExit()` crash fallback, and non-TTY signal forwarding).
  - Existing `test/cli.test.ts` fixtures and helpers: `setup`, `pausedSoloIssue`, `fakeLoop`, `successfulStartGit`, `claimRunner`, `openRunnerLog`, `defaultTerminalBackend`, `TmuxController`, and `PassThrough` TTY streams (`TerminalInput` / `TerminalOutput`).
  - Existing `test/runLoop.runner.test.ts` fixtures: `fixture`, `ownerViews`, `CoordinatorRunLoop`, `TmuxController`.
- **Scope boundaries**:
  - No new files, dependencies, CLI flags, or runtime state fields are added.
  - `src/tmux.ts`, `src/terminal.ts`, `src/xtermDaemon.ts`, `src/interactive.ts`, and `coord remote` / `coord remote-host` paths remain untouched.
  - Only the 7 files listed in **Exact File List to be changed or deleted** will be edited.

## Tests

All new tests use lightweight in-process fakes (`TmuxController` stubs, `claimRunner`, `openRunnerLog`, `PassThrough` TTY streams) with no real tmux sessions, browsers, or Git remotes.

1. **`test/runLoop.runner.test.ts`** (extend existing suite):
   - Update line 530 (`it.each(["unsupported", "failed", "unlisted", "already-open"])`) to assert `restoreTerminals()` resolves to the matching `OpenOwnerAgentClientsResult` shape instead of `undefined`.
   - Assert `restoreTerminals()` returns `null` when `skipOwnerViews: true` and `{ status: "opened", count: 2, viewer: "xterm" }` when `browserBatch` succeeds.
2. **`test/cli.test.ts`** (extend existing suite):
   - **Fresh local `xterm` start (`coord <N>`)**: TTY streams, `ownerUi: "xterm"`, `startEffects` / `defaultStartEffects` returning `{ status: "opened", count: 1, viewer: "xterm" }`, `hostConsole` claiming ownership -> exits `0`, prints handoff message naming the browser **Coord** tab (`coord attach 1` / `coord detach 1`), does **not** call `followConsole`. (Fails before change because `runIssue` calls `followConsole`.)
   - **Resume stopped (`coord run --issue 1` and `coord resume --issue 1 --run`)**: paused/stopped `xterm` issue, TTY streams, `restoreTerminals` returning `{ status: "opened", count: 1, viewer: "xterm" }`, `hostConsole` claiming ownership -> exits `0`, prints handoff message, does **not** call `followConsole`. (Fails before change.)
   - **Rejoin live coordinator (`coord 1` and `coord run --issue 1`)**: live coordinator claim + open runner log containing prior log lines and hotkey banner, TTY streams, `restoreTerminals` returning `{ status: "opened", count: 1, viewer: "xterm" }` -> calls `restoreTerminals`, exits `0`, prints handoff message, does **not** call `followConsole` and does **not** print log tail or `"Coordinator still running"`. (Fails before change.)
   - **Rejoin live concurrent completion / exit / already-completed teardown**:
     - Coordinator exits non-zero or completes (`StateConflictError` + `[coord exit N]` / teardown) during `restoreTerminals` -> does **not** call `followConsole`, does **not** print handoff message, drains final output and returns coordinator exit code (including when a successor replaces the log during `restore`).
     - Rejoining when `state.completed` is already `true` while coordinator is still finishing teardown -> calls `followRunner` without `attach` (`followConsole` not called), streams teardown output, returns exit code.
   - **Browser-failure fallback (`failed` and `unsupported`)**: local TTY `xterm` on fresh start, resume, and live rejoin when `openOwnerAgentClients` / `restoreTerminals` returns `{ status: "failed", ... }` or `{ status: "unsupported", ... }` -> falls back to calling `followConsole`.
   - **Explicit `--owner-ui none` / `--owner-ui terminal` override on an `xterm` workspace**: local TTY -> calls `followConsole` instead of returning early.
   - **Non-TTY / redirected I/O in `xterm` mode**: `isTTY = false` -> skips handoff exit, does **not** call `followConsole`, streams coordinator log via `followRunner` and propagates coordinator exit code.
   - **Immediate hosted-coordinator crash before claim handover**: `consoleExit` returns non-zero failure before coordinator claims ownership -> writes diagnostic to stderr, returns failure exit code, does **not** print handoff message or call `followConsole`.

During implementation, run `pnpm vitest run test/runLoop.runner.test.ts test/cli.test.ts` (full execution of every modified test file, matching the clone test-run limits).

## Alternatives Rejected

1. **Awaiting `restore()` in `src/cli.ts` before calling `followRunner` (avoiding any edit to `src/coordinatorRunner.ts`)**:
   - Rejected because `src/cli.ts` deliberately opens the joined run's log file descriptors inside `followRunner` *before* asynchronous `restore()`. Awaiting `restore()` first would break the race invariant where a joined coordinator finishes and is wiped or replaced by a successor during the up-to-5-second browser open check, causing `followRunner` to fail with `"Coordinator changed"` or `ENOENT` instead of reporting the joined run's exit code.
2. **Passing a no-op `attach` callback to an unmodified `followRunner` in `xterm` mode**:
   - Rejected because `followRunner` unconditionally calls `printTail()` (up to 100 lines, including the interactive hotkey banner) and prints `"Coordinator still running. Rejoin with coord N."` whenever `attach` returns while the coordinator is live.
3. **Keeping the launching CLI attached as a non-attach log follower (`attach: undefined`) in local `xterm` mode**:
   - Rejected because streaming the hosted coordinator log prints the interactive hotkey banner into a non-interactive terminal and installs `SIGINT`/`SIGTERM` forwarders where `Ctrl-C` kills the running coordinator.
4. **Skipping `openOwnerAgentClients` verification and exiting solely based on `ownerUi === "xterm"`**:
   - Rejected because a headless or SSH-only host whose workspace config sets `ownerUi: "xterm"` would fail to open a browser and still exit `0`, stranding the operator without any console.

## Risks and Mitigations

- **Risk**: Widening `restoreTerminals` / `startEffects` return types could break existing unit-test mocks or `InteractiveCommands.attach(): Promise<void>`.
  - **Mitigation**: Keep `CliRunLoop.restoreTerminals` returning `Promise<OpenOwnerAgentClientsResult | null | void>`, keep `ownerViews` optional on `CliDependencies.startEffects`, and wrap `commands.attach` in `src/cli.ts` as `async () => { await attachIssue(paths); }`.
- **Risk**: A live coordinator exits, completes into teardown, or is replaced during asynchronous `restore()` on local `xterm` rejoin, leading to a false "running in Coord tab" message or dropped exit status.
  - **Mitigation**: Run `restore()` inside `followRunner` after opening the run's log descriptors, skip `attach` when `exitLine`, unlinked log, or `completing()` is observed, and gate `output(handoff)` on `!exitLine.test(tail) && await alive() && !completing()`.
- **Risk**: Browser fails to open on a headless host configured with `ownerUi: "xterm"` (or a test double omits `followConsole`).
  - **Mitigation**: Only take the handoff exit when `isXtermBrowserOpened(ownerViews)` confirms `{ status: "opened", viewer: "xterm" }`; otherwise fall back to `terminal.followConsole` (or live log following via `result === false` if no console attach adapter/pane exists).
- **Risk**: Non-TTY scripts or explicit `--owner-ui none`/`terminal` overrides lose existing log streaming or console attachment.
  - **Mitigation**: Gate early handoff strictly on `tty && isXterm && isXtermBrowserOpened(ownerViews)` so non-TTY calls always pass `attach = undefined` and non-`xterm` invocations always attach via `followConsole`.

## Conclusion

Returning `OpenOwnerAgentClientsResult | null` from `restoreTerminals` and `defaultStartEffects`, adding minimal handoff support to `followRunner`, and gating local TTY `xterm` handoff in `runIssue` on confirmed `{ status: "opened", viewer: "xterm" }` cleanly eliminates the duplicate tmux console in the launching terminal while preserving every startup diagnostic, rejoin race guarantee, browser-failure fallback, non-TTY pipe behavior, and non-`xterm`/remote path.
