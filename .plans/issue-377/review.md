# Issue 377 Plan Review

Reviewed bound peer plans:
- `codex` (`b5ac31e8b8164c86443f6cec4dc7d9ca9702b866`)
- `grok` (`3d83ff972357abf6ad95d1b7f223ad3e6da80f9a`)
- `muse` (`fe270eee98f8ed0eb55d17fb610dc42a481e4ce6`)
- `claude` (`d8b8638fbcd1aad7ebe978307a7719739977a621`)
- `antigravity` (`fc42b2341c2164fb7e24ce3370e723853093db39`)

## Findings

### Plan from `muse` (`fe270eee98f8ed0eb55d17fb610dc42a481e4ce6`)

1. **Core handoff design (`Fix in one sentence`, `Exact File List`, `Alternatives Rejected`)**
   - **Rule**: Issue #377 ("See the comment for full details") requires local interactive TTY `xterm` invocations (`coord <N>`, `coord run --issue <N>`, `coord resume --issue <N> --run`) to exit `0` after printing a concise status line pointing to the browser **Coord** tab (`coord attach` / `coord detach`) once the browser viewer is confirmed open/reused and the hosted coordinator has claimed ownership; the specification explicitly rejects keeping the launching CLI attached as a plain log follower (`followRunner` with `attach: undefined`).
   - **Failure**: Following `muse`'s plan keeps the launching shell blocked on `followRunner(..., attach: undefined)` in `xterm` mode, streaming the interactive hotkey banner (`Controls: s status · p/Space ... · q quit`) into a non-interactive terminal and forwarding `Ctrl-C` (`SIGINT`/`SIGTERM`) to kill the running coordinator.
   - **Correction**: Propagate `OpenOwnerAgentClientsResult` from start and restore into `runIssue` and exit `0` with a brief Coord-tab handoff message once `{ status: "opened", viewer: "xterm" }` and hosted coordinator ownership are confirmed.

2. **Missing browser-failure fallback (`Exact File List`, `Reuse and Scope`, `Risks and Mitigations`)**
   - **Rule**: When `openOwnerAgentClients` does not confirm `xterm` (e.g., `status: "failed"` or `"unsupported"` on a headless SSH host whose workspace config sets `ownerUi: "xterm"`), `runIssue` must fall back to `followRunner` + `terminal.followConsole` so the operator is not stranded without an interactive coordinator console.
   - **Failure**: Gating console attachment solely on `settings.kind !== "xterm"` without returning or inspecting the `openOwnerAgentClients` result from `defaultStartEffects` and `CoordinatorRunLoop.restoreTerminals` suppresses `followConsole` even when browser launch fails, leaving the operator with no interactive console for hotkeys or owner questions.
   - **Correction**: Return `OpenOwnerAgentClientsResult | null` from `CoordinatorRunLoop.restoreTerminals` and `defaultStartEffects`, and suppress `followConsole` only when `{ status: "opened", viewer: "xterm" }` is confirmed.

3. **Invalid test command and missing required test/doc scope (`Exact File List`, `Tests`)**
   - **Rule**: Every test command named in a plan must actually execute the modified test file, and test/doc coverage must address the issue's required matrix (start, resume, live rejoin, concurrent completion/exit on rejoin, browser-failure fallback, `--owner-ui` override, non-TTY log following, startup crash, `test/runLoop.runner.test.ts`, `docs/coord-driver.md`, and `docs/setup-workspace.md`).
   - **Failure**: `vitest.config.ts` explicitly excludes `test/cli.test.ts` (it runs under `vitest.system.config.ts`), so `pnpm exec vitest run --config vitest.config.ts test/cli.test.ts` fails to run the planned CLI tests; additionally, only two CLI cases and one doc file are planned, leaving `resume --run`, live rejoin races, fallback, overrides, non-TTY, startup crash, and `docs/setup-workspace.md` untested/undocumented.
   - **Correction**: Run `test/cli.test.ts` with `vitest.system.config.ts`, cover the full required scenario matrix in `test/cli.test.ts` and `test/runLoop.runner.test.ts`, and update `docs/setup-workspace.md`.

### Plan from `grok` (`3d83ff972357abf6ad95d1b7f223ad3e6da80f9a`)

1. **Running live-rejoin `restore()` before `followRunner` (`Exact File List` → `src/cli.ts` item 4, `Risks and Mitigations`)**
   - **Rule**: When joining a live coordinator locally, the caller must open the selected run's `coordinator.log` and `coordinator.log.1` file descriptors *before* asynchronous terminal/browser restoration (preserving `src/cli.ts:1601-1602` and the successor-replacement guarantee in `test/cli.test.ts:1066`), and must never emit the "running in browser Coord tab" handoff message if the joined coordinator exited during `restore()`.
   - **Failure**: Omitting `src/coordinatorRunner.ts` and awaiting `restore()` in `runIssue` before calling `followRunner` fails in two concrete ways: (a) if the joined coordinator finishes and is wiped or replaced by a successor during the up-to-5-second `openOwnerAgentClients` call, `followRunner` later opens a deleted or replaced log and throws `ENOENT` or `"Coordinator changed"` instead of returning the original run's exit code; (b) if the joined coordinator crashes non-zero without setting `completed: true` while `openOwnerAgentClients` succeeds, `restore()` does not throw, so `runIssue` prints the browser handoff message and exits `0` for an already-dead coordinator.
   - **Correction**: Keep `restore` inside `followRunner` in `src/coordinatorRunner.ts` (so both log descriptors are pinned first) and support clean handoff output there only when `!exitLine.test(tail) && await alive() && !completing()`.

2. **Type mismatch on `InteractiveCommands.attach` and unnecessary churn on `CliRunLoop.restoreTerminals` (`Exact File List` → `src/cli.ts`, `test/cli.test.ts`)**
   - **Rule**: `InteractiveCommands.attach` (`src/interactive.ts:13`) has signature `() => Promise<void>`, and existing `CliRunLoop` test doubles return `Promise<void>`.
   - **Failure**: Changing `attachIssue` to return `Promise<OpenOwnerAgentClientsResult | null>` without wrapping `attach: () => attachIssue(paths)` at `src/cli.ts:1439` breaks `pnpm typecheck` (`Promise<OpenOwnerAgentClientsResult | null>` is not assignable to `Promise<void>`). Narrowing `CliRunLoop.restoreTerminals` to `Promise<OpenOwnerAgentClientsResult | null>` without `| void` also forces unrelated edits across existing `test/cli.test.ts` doubles.
   - **Correction**: Wrap `src/cli.ts:1439` as `attach: async () => { await attachIssue(paths); }` and type `CliRunLoop.restoreTerminals` as `Promise<OpenOwnerAgentClientsResult | null | void>`.

3. **Minor file-list precision (`Exact file list to be created`)**
   - **Rule**: The file creation list should identify product/test files to be created by implementation, not the coordination plan artifact itself.
   - **Failure**: Listing `.plans/issue-377/plan.md` under files to be created can confuse automated scope checks when no product file is being created.
   - **Correction**: State "None" under files to be created.

### Plan from `claude` (`d8b8638fbcd1aad7ebe978307a7719739977a621`)

1. **Missing explicit `void` wrapper for `InteractiveCommands.attach` (`Exact File List` → `src/cli.ts`)**
   - **Rule**: `InteractiveCommands.attach` (`src/interactive.ts:13`) requires `() => Promise<void>`; in `src/cli.ts:1439`, `attach: () => attachIssue(paths)` directly returns `attachIssue`'s promise.
   - **Failure**: Changing `attachIssue` to return `Promise<OpenOwnerAgentClientsResult | null>` while leaving `src/cli.ts:1439` unchanged ("The `a` hotkey and `coord attach` ignore it") fails `pnpm typecheck` at `src/cli.ts:1439`.
   - **Correction**: Explicitly wrap `src/cli.ts:1439` as `attach: async () => { await attachIssue(paths); }`.

2. **Swallowing arbitrary `restore` errors and printing log tail when completion races with outstanding hooks (`Exact File List` → `src/cli.ts`, `Tests` row 4)**
   - **Rule**: Only a `StateConflictError` caused by the joined run transitioning to `completed` may be treated as non-fatal during `restore`; real operational errors (e.g., manual-session conflict, GitHub preflight failure, or unexpected I/O error) must still fail, and an `xterm` handoff/rejoin must not dump up to 100 lines of log tail (including the interactive hotkey banner) into the launching terminal when hooks are still running.
   - **Failure**: Ignoring *any* error from `restore` whenever `currentState().completed` is true masks unrelated restore failures that coincide with completion, and falling through to `attach` rule 2 ("`browser` is set and the issue has completed: return without attaching", i.e. `undefined`) causes `followRunner` (where `completing()` is `false` while `outstandingHooks` is true) to execute `if (tail) printTail()` and `"Coordinator still running..."`, dumping the hotkey banner into the calling terminal.
   - **Correction**: Narrow any completion-during-restore guard to `StateConflictError` (or check `completing()` cleanly in `followRunner`), and return a concise status/handoff message (or stream teardown when `!outstandingHooks`) rather than triggering `printTail()`.

3. **Unchecked `browser` guard on `attach` rule 1 and `completing()` race before `attach` (`Exact File List` → `src/cli.ts`, `src/coordinatorRunner.ts`)**
   - **Rule**: Handoff must require *both* effective `ownerUi === "xterm"` (`browser`) and confirmed `{ status: "opened", viewer: "xterm" }`, and `followRunner` must not invoke `terminal.followConsole` if the issue transitioned into `completing()` during `restore`.
   - **Failure**: In `attach` rule 1, omitting the `browser` check allows any injected/override path returning `{ status: "opened", viewer: "xterm" }` to skip `followConsole` even when `--owner-ui none` or `--owner-ui terminal` was requested; and if `restore` finishes just before `completing()` flips to `true` on a non-`xterm` or failed-browser rejoin, `followRunner` still calls `terminal.followConsole` on a tearing-down issue.
   - **Correction**: Require `browser && opened?.status === "opened" && opened.viewer === "xterm"` for handoff, and skip `attach` in `followRunner` when `join === attach && completing()`.

- **Scope, reuse, and tests**: Otherwise very strong — stays strictly within issue #377, reuses `followRunner`, `OpenOwnerAgentClientsResult`, `issueTerminalWorkspace`, and existing test fixtures, creates no new files, and notably includes a fresh-start test through real `defaultStartEffects` (avoiding the test blind spot where `makeRunLoop` bypasses `defaultStartEffects`).

### Plan from `codex` (`b5ac31e8b8164c86443f6cec4dc7d9ca9702b866`)

1. **`followRunner` `drain()` streams log when `handoff` is passed without `attach`, and `completing()` drops `restore` error only when no hooks are outstanding (`Reuse and Scope` item 4, `Risks and Mitigations`)**
   - **Rule**: `followRunner` must not stream the coordinator log or interactive hotkey banner to `output` before the handoff callback is evaluated, and if `handoff` returns `undefined` with no `attach` fallback, it must flush buffered `tail` before switching to live log streaming.
   - **Failure**: In `src/coordinatorRunner.ts:382`, `readRemaining` writes directly to `output` whenever `!attach`. Adding a separate `handoff` callback to `followRunner` without gating `readRemaining` on `!(attach || handoff)` causes any caller with `handoff` set and `attach` undefined (e.g., if `record.pane` is `null` or `followConsole` is absent) to dump the coordinator log and hotkey banner during the initial `drain()` before `restore()` and `handoff()` even run. Conversely, if `readRemaining` is gated on `!(attach || handoff)` and `handoff` returns `undefined` with `attach === undefined`, buffered `tail` is never flushed unless explicitly written before the streaming loop.
   - **Correction**: Track an explicit `buffered`/`attached` flag in `followRunner` (or keep handoff integrated into the `attach` step) so initial `drain()` buffers while handoff is pending and flushes `tail` if degrading to non-attach streaming.

2. **Fresh-start test via `fakeLoop` + injected `startEffects` misses `defaultStartEffects` (`Tests`)**
   - **Rule**: Production code paths modified by the change — specifically `defaultStartEffects` capturing and returning `OpenOwnerAgentClientsResult` from `terminal.openOwnerAgentClients` — must be exercised by tests.
   - **Failure**: In `src/cli.ts:1162-1166`, supplying `makeRunLoop: fakeLoop` replaces `defaultStartEffects` with a stub returning `{ cleanup }` (no `ownerViews`) unless `startEffects` is also injected. Adapting the `joins a start without touching its clones` fixture with `fakeLoop` and an injected `startEffects` spy never executes `defaultStartEffects`, so a regression where `defaultStartEffects` forgets to return its `openOwnerAgentClients` result would still pass all tests.
   - **Correction**: Include one fresh-start case that runs through `defaultStartEffects` (with `BareMirror.prototype.initialize` and the terminal adapter stubbed) so the `openOwnerAgentClients` -> `defaultStartEffects` -> `startIssue` -> `runIssue` handoff chain is verified end-to-end.

3. **Completion-with-outstanding-hooks race during `restore` (`Risks and Mitigations`)**
   - **Rule**: If an issue with configured `postComplete` hooks transitions to `completed: true` while live-rejoin `restore()` is running, `CoordinatorRunLoop.restoreTerminals` throws `StateConflictError` (`src/runLoop.ts:1553`) while `followRunner`'s `completing()` (`src/coordinatorRunner.ts:397`) returns `false` because `outstandingHooks` is still true.
   - **Failure**: Relying solely on `followRunner`'s existing `completing()` check in `catch` causes `followRunner` to rethrow `StateConflictError` and exit `2` on a succeeding issue if completion begins with outstanding hooks during `restore()`.
   - **Correction**: Handle `StateConflictError` on a completed run cleanly without treating it as a fatal error or attaching `followConsole`.

- **Scope, reuse, and tests**: Concise, well-scoped, zero new files, explicitly handles `commands.attach` void wrapping and `CliRunLoop.restoreTerminals` `| void` compatibility, uses the right Vitest configs (`pnpm test:system test/cli.test.ts` and `pnpm test:fast test/runLoop.runner.test.ts`), and keeps `followRunner` owning log descriptors across `restore()`.

### Plan from `antigravity` (`fc42b2341c2164fb7e24ce3370e723853093db39`)

1. **Test runner command omits `vitest.system.config.ts` for `test/cli.test.ts` (`Tests`)**
   - **Rule**: The test command named in the plan must use the Vitest config that actually includes each modified test file (`vitest.config.ts` explicitly excludes `test/cli.test.ts`, which belongs to `vitest.system.config.ts`).
   - **Failure**: Running `pnpm vitest run test/runLoop.runner.test.ts test/cli.test.ts` uses the default `vitest.config.ts`, which skips `test/cli.test.ts` instead of executing it.
   - **Correction**: Run `pnpm test:fast test/runLoop.runner.test.ts` and `pnpm test:system test/cli.test.ts`.

2. **Fresh-start test coverage of `defaultStartEffects` and `StateConflictError` during restore with outstanding hooks (`Tests`, `Risks and Mitigations`)**
   - **Rule**: Fresh-start tests must exercise real `defaultStartEffects` (which `src/cli.ts:1162-1166` skips when `makeRunLoop` is injected without `startEffects`), and a live-rejoin `restore()` that throws `StateConflictError` because the issue completed while `postComplete` hooks are still running must not exit `2`.
   - **Failure**: Relying only on `makeRunLoop: fakeLoop` with injected `startEffects` would miss a bug in `defaultStartEffects` returning `ownerViews`; and if `completed` flips to `true` with outstanding hooks during `restore()`, `followRunner`'s `completing()` returns `false` and rethrows `StateConflictError`.
   - **Correction**: Add a fresh-start case exercising real `defaultStartEffects` (stubbing `BareMirror.prototype.initialize` and the terminal adapter) and handle `StateConflictError` on a completed run cleanly during live-rejoin `restore()`.

## Conclusion

- **`codex` (`b5ac31e8`)** and **`claude` (`d8b8638f`)** both have the right architecture: returning `OpenOwnerAgentClientsResult | null` from `restoreTerminals` and `defaultStartEffects`, keeping `restore` inside `followRunner` (with minimal handoff support in `src/coordinatorRunner.ts`) so log descriptors stay pinned across asynchronous restoration, and gating the clean `0` exit on confirmed `{ status: "opened", viewer: "xterm" }` with fallback to `followConsole`. Both need only minor fixes (`codex`: buffer/flush handling if `handoff` is separate from `attach`, plus exercising `defaultStartEffects` in tests; `claude`: wrapping `commands.attach` at `src/cli.ts:1439`, gating rule 1 on `browser`, narrowing `restore` error suppression to `StateConflictError`, and avoiding `printTail()` / `completing()` attach races).
- **`grok` (`3d83ff97`)** matches the desired user-facing behavior and scope, but awaiting `restore()` before `followRunner` on live rejoin breaks log-descriptor pinning across restoration and misses crashes during `restore()`, and it omits the `commands.attach` void wrapper.
- **`muse` (`fe270eee`)** directly contradicts the owner's specification in the issue comment (keeping the terminal attached as a log follower instead of exiting after browser handoff, omitting browser-failure fallback, and naming the wrong Vitest config for `test/cli.test.ts`) and should not be selected without a complete redesign.
