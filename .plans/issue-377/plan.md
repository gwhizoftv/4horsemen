# Plan: return to the shell when the browser already shows the coordinator (issue 377)

## Problem and approach

`runIssue` in `src/cli.ts` ends by calling `followRunner(...)`. For any TTY caller it
passes an `attach` callback that runs `terminal.followConsole`, which opens
`tmux attach-session` in the calling terminal. In `xterm` mode the browser's **Coord**
tab already shows that `control` window, so the owner gets a second copy.

The launcher discards the one fact it needs: whether the browser page was confirmed.
`openOwnerAgentClients` returns `{ status: "opened", viewer: "xterm" }` only after the
daemon has verified every agent view, for both new and reused pages. The plan is to carry
that result to `runIssue` and, when it is present, hand off instead of attaching.

The process exits; it does not `exec` and does not keep running. The hosted coordinator
and the viewer daemon are already independent of it, and everything written after the
handoff goes to the `control` pane.

`followRunner` still runs in the handoff case. It already holds the exact run's log open
across restoration, detects an exit or finishing teardown, prints the tail and returns
the coordinator's exit code. Only its `attach` step changes.

## Exact File List to be changed or deleted

No files are deleted.

1. `src/runLoop.ts`
   - `restoreTerminals` returns `Promise<OpenOwnerAgentClientsResult | null>`: the value
     it already holds in `opened`, or `null` when there is no terminal or owner views are
     skipped. Its order of effects, authority checks and log lines stay the same.
2. `src/coordinatorRunner.ts`
   - `followRunner`'s `attach` type becomes `() => Promise<string | void>`. A returned
     string is a handoff message. If the coordinator is still running after `attach`,
     `followRunner` prints that message instead of the recent log tail and the
     "Coordinator still running" hint, then returns 0.
   - If the run has exited or is completing, the message is dropped and the existing
     code reports the tail and exit code. `restore` keeps its `Promise<void>` type.
3. `src/cli.ts`
   - `CliRunLoop.restoreTerminals` returns
     `Promise<OpenOwnerAgentClientsResult | null | void>`. `void` keeps existing
     embedders and test fakes valid.
   - The `startEffects` result gains optional `opened?: OpenOwnerAgentClientsResult`.
     `defaultStartEffects` keeps the result it currently only reports, and returns it.
   - `startIssue` returns `opened` with `paths` and `loop`. The numeric command passes it
     to `runIssue` as a new optional last parameter. `coord start` ignores it.
   - `attachIssue` returns the `restoreTerminals` result. The `a` hotkey and
     `coord attach` ignore it.
   - In `runIssue`:
     - Keep the `issueTerminalWorkspace(paths, ownerUi)` value already computed for
       `terminalBackend.create`, and derive `browser = settings?.kind === "xterm"`.
       This covers the flag, `start.json` and the workspace config.
     - `restore` stores the `attachIssue` result in `opened`, for resume and rejoin.
     - The existing condition for attaching stays (`tty`, `followConsole`, `record.pane`),
       with one addition: a caller that joined an already completed `xterm` issue passes
       `attach: undefined`, so it follows teardown output without tmux.
     - The `attach` callback then does the first of these that applies:
       1. `opened` is `opened` with viewer `xterm`: return the handoff message.
       2. `browser` is set and the issue has completed: return without attaching.
       3. Otherwise: call `terminal.followConsole` exactly as now.
     - For a local TTY rejoin in `xterm` mode, an error from `restore` is ignored only if
       `currentState()` shows that this same run completed. Today `restoreTerminals`
       throws "Issue finished" in that race, and `followRunner` rethrows it when
       post-completion hooks are still outstanding, so the command would exit 2 for a
       successful issue. All other errors propagate.
   - Handoff message, one line:
     `Coordinator running in the browser Coord tab. Reopen the page with coord attach N. Stop with coord detach N.`
4. `test/cli.test.ts`: cases listed under Tests.
5. `test/runLoop.runner.test.ts`: return-value assertions listed under Tests.
6. `docs/coord-driver.md`
   - *Browser views and attention*: a local `xterm` launch, resume or rejoin returns to
     the shell once the page is confirmed. If the page cannot be confirmed, the console
     attaches in the calling terminal.
   - *Foreground interactive controls*: limit "attach to the same prompt" to `terminal`,
     `none` and the browser fallback. Note that exit 0 from a handoff means the
     coordinator is running, not that the issue finished. Redirected callers still
     follow the log and get the coordinator's exit code.
7. `docs/setup-workspace.md`, *Browser terminals*: one sentence saying that `coord 42`
   returns to the shell once the page is up.

## Exact file list to be created

None. All code and tests fit in existing files.

## Reuse and Scope

Reused as they are:

- `OpenOwnerAgentClientsResult` and its `viewer: "xterm"` marker. No new status type.
- `browserBatch` verification in `src/xtermOwnerUi.ts`, including reused pages.
- `followRunner`'s drain, `completing()`, `paneExit` and exit-code handling.
- The `hostConsole` claim loop in `runIssue`, which already prints a crash before
  ownership and returns its code.
- `issueTerminalWorkspace` for effective settings and `currentState()` for checking that
  the run was not abandoned or replaced.
- Test helpers `pausedSoloIssue`, `setup`, `fakeLoop`, `successfulStartGit`,
  `claimRunner`, `openRunnerLog`, and the `PassThrough` TTY pattern through
  `dependencies.terminal`.

`src/coordinatorRunner.ts` is not in the issue's proposed file list. It is included
because returning from `runIssue` before `followRunner` would need a second copy of its
exit and completion race handling. A no-op `attach` alone would also print up to 100 log
lines into the terminal the issue asks us to leave alone.

Out of scope: `TmuxController.followConsole`, the viewer daemon, the hosted coordinator,
`coord remote` and `remote-host` (they return through `link()` before this code),
`coord manual`, `coord attach`, and redirected callers.

## Tests

`test/cli.test.ts`: add one small fixture near `remoteRejoin`. It builds on
`pausedSoloIssue` with a stub adapter (`hostConsole` claims the runner in-process and
opens its log, `followConsole` is a spy), TTY `PassThrough` streams and a
`restoreTerminals` that returns a chosen result. It needs no real tmux, browser or Git
remote.

| Case | Expected | At baseline |
| --- | --- | --- |
| Resume a stopped issue, for `coord N`, `run --issue N` and `resume --issue N --run`, page confirmed | exit 0, handoff line, no `followConsole`, coordinator still owns its claim | fails |
| Rejoin a live coordinator, page confirmed | `restoreTerminals` called once, exit 0, handoff line, no log tail, no `followConsole` | fails |
| Coordinator exits with code 7 while the page is restored | exit 7 with its log tail, no handoff line, no `followConsole` | passes, guard |
| Issue completes during restoration with a hook outstanding, and restoration throws | exit 0, no `followConsole` | fails |
| Rejoin a completed issue while its coordinator finishes teardown | follows output to the final exit code, no `followConsole` | fails |
| Page `failed` or `unsupported` | `followConsole` called once | passes, guard |
| `--owner-ui none` or `terminal` on an `xterm` issue | `followConsole` called once | passes, guard |
| Redirected output with the page confirmed | log streamed, coordinator's exit code returned, no handoff line | passes, guard |
| Hosted coordinator crashes before claiming | its output on stderr, its nonzero code, no handoff line | passes, guard |

One more case covers a fresh start. It runs `coord 1 --pause --owner-ui xterm` through the
real `defaultStartEffects` and run loop, with `BareMirror.prototype.initialize` and the
terminal adapter stubbed and `openOwnerAgentClients` returning a confirmed page. It expects
the handoff line and no `followConsole`. Injecting `startEffects` would miss a dropped
return value, because the new field is optional. This case fails at baseline.

`test/runLoop.runner.test.ts`: extend existing cases only.

- The `unsupported`/`failed`/`unlisted`/`already-open` case replaces
  `resolves.toBeUndefined()` with the matching returned status.
- The adapter-restoration case asserts `null` with `skipOwnerViews: true`, and the
  adapter's own result without it.

Commands the implementer runs:

```sh
pnpm vitest run --config vitest.system.config.ts test/cli.test.ts
pnpm vitest run --config vitest.config.ts test/runLoop.runner.test.ts
pnpm typecheck
pnpm lint
```

The existing `followRunner` tests in `test/cli.test.ts` must pass unedited. They show that
callers which return no message behave as before.

## Alternatives Rejected

- **Keep the launcher running as a log follower.** It would print hotkey help in a terminal
  that cannot use it, and Ctrl-C would be forwarded and stop the coordinator.
- **`exec` into another process.** There is nothing left for the terminal to show.
- **Decide from `ownerUi === "xterm"` alone.** On a headless server, or when the browser
  fails to open, the owner would be left with no console.
- **Return from `runIssue` before `followRunner`.** A coordinator that exits during
  restoration would be reported as running, unless its race handling were duplicated.
- **Skip the attach inside `TmuxController.followConsole`.** That layer does not know
  whether the page was confirmed, and the fallback needs it to attach.
- **Wait for the Coord tab itself to connect.** This needs a new daemon status and startup
  delay. The daemon already connects that tab when the coordinator claims the pane.

## Risks and Mitigations

- **An interactive script relies on `coord N` blocking.** In `xterm` mode on a TTY it now
  returns 0 at handoff, as the issue asks. Redirected callers are unchanged, and the docs
  state what exit 0 means.
- **The page closes just after it is confirmed.** The coordinator keeps running, and the
  handoff line names `coord attach N`.
- **The coordinator crashes just after claiming ownership.** If it has already exited,
  `followRunner` reports the output and code. A later crash shows in the Coord tab with a
  resume command.
- **A real restoration failure is hidden.** The error is ignored only for an `xterm` TTY
  rejoin whose same run is recorded as completed. Active, abandoned, replaced or
  unreadable runs still fail.
- **A browser failure coincides with outstanding hooks.** The caller prints the recent log
  and the existing rejoin hint and exits 0. Rejoining then follows teardown.
- **Ctrl-C while following teardown of a completed `xterm` issue** is forwarded to the
  coordinator, as it is for redirected callers. The issue specifies this mode
  (`attach: undefined`). Teardown state is saved, so `coord N` can resume it.

## Conclusion

Carry the existing browser confirmation to `runIssue`, and let `followRunner` finish with
a handoff line instead of a tmux attach. The launching terminal is then left alone only
when the browser is known to be showing the issue. The browser-failure fallback, other UI
modes, redirected callers and remote mode keep their current behavior. The change touches
three source files, two test files and two docs, with no new files or dependencies.
