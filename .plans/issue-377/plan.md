# Issue 377 — Return local xterm launches to the shell after handoff

Local `coord <N>`, `coord run --issue <N>`, and `coord resume --issue <N> --run` currently host the coordinator in tmux `control` and then call `followRunner` with `TmuxController.followConsole`. That creates a linked `<session>-control` session and runs `tmux attach-session` with inherited stdio in the launching terminal. When the effective owner UI is `xterm`, the browser **Coord** tab is already attached to that same `control` window, so the launching terminal gets a second copy of the coordinator console.

After the hosted coordinator claims ownership, the launching process does not need to keep writing to that terminal. Pre-handoff diagnostics already print before `followRunner`. Post-handoff logs, questions, and the completion report already appear in the browser **Coord** tab. The launching command should confirm the xterm viewer, print a short status line, and exit `0`.

## Exact File List to be changed or deleted

- `src/runLoop.ts`
  - Change `CoordinatorRunLoop.restoreTerminals` to return `Promise<OpenOwnerAgentClientsResult | null>`.
  - Return `null` when `this.terminal` is `null` or `skipOwnerViews` skips `openOwnerAgentClients`.
  - Otherwise return the `openOwnerAgentClients` result after the existing restore, launch-confirm, and log steps. Keep the current throw-on-complete/abandoned and authority fences.

- `src/cli.ts`
  - Extend `CliRunLoop.restoreTerminals` to the same return type.
  - Extend `CliDependencies.startEffects` so the resolved value may include `opened?: OpenOwnerAgentClientsResult | null`. Existing test doubles that return only `{ cleanup }` stay valid.
  - `defaultStartEffects`: keep reporting the open result; also return it as `opened`. Headless/`remoteReply` starts that skip opening return `opened: null`.
  - `startIssue`: keep `{ paths, loop }` and add the `opened` value from `startEffects`.
  - `attachIssue`: return the `restoreTerminals` result.
  - `runIssue`: after the hosted coordinator has claimed ownership, decide whether to attach the local console:
    1. Resolve the effective owner UI with `issueTerminalWorkspace(paths, ownerUi)`.
    2. Treat the xterm viewer as confirmed only when the open result from fresh start (`startIssue.opened`) or restore (`attachIssue` / join `restore()`) is `{ status: "opened", viewer: "xterm" }`. `already-open`, `failed`, `unsupported`, `null`, and a missing result are not confirmation. `TmuxController.openOwnerAgentClients` already returns `{ status: "opened", viewer: "xterm" }` for a successful or reused browser batch.
    3. For a local interactive TTY (`stdin` and `stdout` are TTYs), effective `xterm`, confirmed viewer, and no `remoteReply`: do not call `terminal.followConsole` / `tmux attach-session`. Print one status line that the coordinator is running in the browser **Coord** tab and names `coord attach <N>` and `coord detach <N>`, then return `0`.
    4. Local join (`joined`): still run `restore()` before that decision so a closed browser page is reopened or an open page is verified. If restore throws because the issue completed, the roster changed, or the joined coordinator exited, drain the final runner/pane status with `followRunner(..., attach: undefined)` when the coordinator is no longer live or the issue is completing; otherwise rethrow.
    5. If `state.completed && joined`, follow teardown output with `followRunner(..., attach: undefined)` and do not attach tmux.
    6. If the xterm viewer is not confirmed, keep the existing `followRunner` + `followConsole` path so a failed or unsupported browser open still leaves a working console.
    7. Non-TTY / redirected I/O keeps `followRunner(..., attach: undefined)`: log streaming, `SIGINT`/`SIGTERM` forwarding, and coordinator exit-code propagation.
    8. Effective `terminal` or `none`, including `--owner-ui terminal` or `--owner-ui none` on an xterm workspace, keeps the current TTY `followConsole` attach.
    9. `remoteReply` / `coord remote` / `coord remote-host` stay on the existing `link()` path.
    10. Pre-handoff failures stay unchanged: preflight errors, `confirmLaunch` warnings, and a hosted coordinator that exits before claiming ownership still print to the calling terminal and return a non-zero code. The wait loop that already prints `Coordinator exited (...)` remains before any xterm handoff return.

- `test/cli.test.ts`
  - Add hosted-path cases that inject `terminalBackend`, TTY streams, and a live coordinator claim. Cover the behaviors listed under Tests.
  - Update `restoreTerminals` test doubles so they return `null` or an `OpenOwnerAgentClientsResult` and satisfy the new `CliRunLoop` type. `async () => {}` is `Promise<void>` and will fail `tsc` against `Promise<OpenOwnerAgentClientsResult | null>`.

- `test/runLoop.runner.test.ts`
  - Change the existing `restoreTerminals()` assertion from `resolves.toBeUndefined()` to the returned `OpenOwnerAgentClientsResult | null`.
  - Add one assertion that a successful xterm restore returns `{ status: "opened", viewer: "xterm" }`, and that `skipOwnerViews` / a null terminal returns `null`.

- `docs/coord-driver.md`
  - Update **Browser views and attention** and **Foreground interactive controls**: local interactive `xterm` launches return to the shell once the browser page is open and the hosted coordinator has claimed ownership; a failed browser open falls back to terminal attach; redirected I/O still follows the log.

- `docs/setup-workspace.md`
  - In **Browser terminals**, note that local `coord <N>` / `coord run` exits back to the shell once the browser page and **Coord** tab are up.

No files are deleted.

## Exact file list to be created

- `.plans/issue-377/plan.md` (this plan).

No product source files are created.

## Reuse and Scope

Reuse:

- `issueTerminalWorkspace` and `resolveOwnerUi` for the effective owner UI, including a per-invocation `--owner-ui` override.
- `OpenOwnerAgentClientsResult` and `TmuxController.openOwnerAgentClients`, which already returns `{ status: "opened", count, viewer: "xterm" }` when the browser batch succeeds.
- `reportOwnerAgentClients` for the existing “Connected N browser terminal(s).” line on fresh start.
- `followRunner`, including its `attach: undefined` log-follow path, restore-error handling when the coordinator has already exited, and redirected-signal forwarding.
- `currentRunner`, `claimRunner`, `hostConsole`, `consoleExit`, and the existing claim-wait loop in `runIssue`.
- `attachIssue` / `restoreTerminals` for resume and join view repair.
- Existing `test/cli.test.ts` fixtures: `pausedSoloIssue`, `fakeLoop`, injected `terminalBackend` with `hostConsole`, TTY `PassThrough` streams, and `claimRunner` / `openRunnerLog`.
- Existing `test/runLoop.runner.test.ts` restore fixtures and xterm `TmuxController` construction.

`src/tmux.ts` `followConsole` stays as the fallback attach implementation. `coord attach` already restores views and returns without following; this issue does not change that command. `coord start` still starts without hosting. Hosted `run --issue` inside tmux (`COORD_CLAIM_HANDOVER`) still uses `runForeground`.

No new helper module, dependency, or state file. The open result is already produced at start and restore; the CLI only needs to keep it.

## Tests

Implementation runs these files in full: `test/cli.test.ts` and `test/runLoop.runner.test.ts`.

Add or extend cases that fail on the current attach-always behavior and pass after the change:

- `test/cli.test.ts` — fresh local TTY `coord 1` / `coord run --issue 1` with effective `xterm` and a confirmed `{ status: "opened", viewer: "xterm" }` result: `followConsole` is not called, stdout names the browser **Coord** tab plus `coord attach` / `coord detach`, exit code `0`, and the hosted coordinator claim remains live.
- `test/cli.test.ts` — resume of a stopped xterm issue (`coord 1` or `coord resume --issue 1 --run`) restores views, then returns `0` without `followConsole` when the restore result confirms xterm.
- `test/cli.test.ts` — rejoin of a live xterm coordinator still calls `restoreTerminals`, then returns `0` without `followConsole` when the viewer is confirmed.
- `test/cli.test.ts` — rejoin while restore observes completion or coordinator exit: no `followConsole`; the caller drains final status / completion output through `followRunner` with `attach: undefined`.
- `test/cli.test.ts` — `openOwnerAgentClients` returns `failed` or `unsupported` while effective UI is `xterm`: fall back to `followConsole` on a TTY.
- `test/cli.test.ts` — `--owner-ui terminal` and `--owner-ui none` on an otherwise xterm issue still call `followConsole` on a TTY.
- `test/cli.test.ts` — non-TTY xterm launch still uses `followRunner` without attach and returns the coordinator exit code.
- `test/cli.test.ts` — hosted coordinator exits before claim: calling terminal still gets the existing crash output and non-zero code; `followConsole` is not used as a substitute for that diagnostic.
- `test/runLoop.runner.test.ts` — `restoreTerminals()` returns the open result, including xterm `opened`, and returns `null` when views are skipped.

Keep the existing redirected `--owner-ui none` hosted test and the Vitest foreground-TTY guard. Do not add a real-browser e2e; the CLI tests inject the open result and `followConsole`.

## Alternatives Rejected

- Keep the launching process attached as a read-only log follower without `followConsole`. `followRunner` would still print the interactive hotkey banner into a non-interactive terminal, and its non-attach path forwards `SIGINT`/`SIGTERM` to the coordinator, so Ctrl-C in the shell would stop the run.
- Always exit after handoff whenever `start.json` says `xterm`, even if the browser failed to open. A headless SSH session with workspace `ownerUi: "xterm"` would lose the only coordinator console.
- Change `followConsole` itself to no-op for xterm. Resume, join, fallback, and non-xterm launches still need the current attach implementation; the decision belongs in `runIssue` after the open result is known.
- Make `coord attach` the only way to watch an xterm run and leave numeric `coord <N>` attached. That preserves the duplicate tmux client the issue reports.
- Exec or replace the launching process with the browser daemon. The daemon and hosted coordinator already outlive the CLI; a clean exit is enough.

## Risks and Mitigations

- Join restore currently runs inside `followRunner`. Skipping `followRunner` without calling `restore()` first would leave a closed xterm page closed. Mitigation: run restore before the handoff decision and keep the existing completing/exit drain when restore races completion.
- A missing open result from injected `startEffects` or a `restoreTerminals` double could be mistaken for success. Mitigation: require `{ status: "opened", viewer: "xterm" }`; anything else falls back to the current attach/follow path.
- Returning from `restoreTerminals` changes the `CliRunLoop` contract used by tests. Mitigation: update the typed doubles in `test/cli.test.ts` and the runner assertion in the same change.
- Ctrl-C after a successful xterm handoff no longer stops the coordinator. That is intended; the status line points at `coord detach <N>`. Redirected callers keep signal forwarding.
- `coord start` and `coord attach` already return without following. Document the numeric/`run`/`resume --run` change so operators do not expect those commands to occupy the launching terminal in xterm mode.

## Conclusion

After a local interactive xterm launch confirms the browser viewer and the hosted coordinator claims `control`, the CLI should print a short handoff line and exit `0` instead of attaching a second tmux console in the calling terminal. Failed browser opens, non-xterm owner UIs, redirected I/O, remote mode, and pre-handoff crashes keep their current behavior. The change stays in the existing start/restore/run path and reuses the open result those steps already compute.
