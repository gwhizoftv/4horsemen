# Issue 304 — Terminal/multiplexer adapter layer

Issue 304 asks for an adapter so the coordinator can later choose node.pty plus
xterm.js on Windows or Linux. This issue adds that adapter and keeps the current
tmux plus Apple Terminal.app backend as the only working implementation. The
node.pty and xterm.js backend is out of scope and belongs to a later issue.

The coordinator currently constructs `TmuxController` directly in start, manual
UI, resume/attach, leftover-session naming, and detach. Pane observation also
uses tmux target strings. The adapter hides those construction and observation
details behind one coordinator-facing contract. Default behavior stays the
current tmux session launch, nudge, capture, owner-window open/close, and
teardown order.

## Exact File List to be changed or deleted

- `src/tmux.ts`
  - Make `TmuxController` implement `TerminalAdapter`.
  - Add `backend: "tmux"`.
  - Add `inspectAgentPane(key, agentId)` and `captureAgentPane(key, agentId)`
    that resolve the existing `target(key, agentId)` and then call
    `inspectPane` / `capturePane`. Keep the target-based methods for current
    tmux tests.
  - Leave launch, nudge, remind, owner-window, log, and teardown internals
    unchanged.
- `src/runLoop.ts`
  - Type the run-loop terminal dependency as `TerminalAdapter | null`.
  - Keep the dependency field name `tmux` so existing injected
    `TmuxController` fixtures still type-check.
  - Default construction uses `createTerminalAdapter` with the issue
    `tmuxNamespace` and `terminalGroup`.
  - Pane observation and the stall watchdog call `inspectAgentPane` and
    `captureAgentPane` instead of `target` plus `inspectPane` / `capturePane`.
- `src/cli.ts`
  - Replace production `new TmuxController(...)` sites in start effects, manual
    UI, and leftover-session naming with `createTerminalAdapter`.
  - Keep the same namespace, terminal group, and owner-window reporting.
- `src/detachIssue.ts`
  - Build the teardown controller through `createTerminalAdapter`, still
    accepting the current injected tmux runner and Terminal closer.
  - Preserve the current order: close owner windows first, then list and kill
    sessions.
- `test/tmux.test.ts`
  - Add focused cases that `inspectAgentPane` / `captureAgentPane` use the same
    pane target as `target` plus `inspectPane` / `capturePane`.

## Exact file list to be created

- `src/terminalAdapter.ts`
  - `TerminalBackendId` of `"tmux" | "pty"`.
  - `TerminalAdapter` covering the coordinator operations now used on
    `TmuxController`: `sessionName`, `preflight`, `startSession`,
    `ensureSession`, `stopSession`, `inspectAgentPane`, `captureAgentPane`,
    `nudge`, `remind`, `openOwnerAgentClients`, `closeOwnerAgentClients`,
    `listIssueSessions`, `killIssueSessions`, `issueEnvironmentDiagnostic`,
    and `agentPlacementDiagnostics`.
  - `TerminalAdapterOptions` for backend id plus the current tmux injection
    points: runner, namespace, terminal group, owner opener/closer/probe,
    sleep, and clipboard command.
  - `selectTerminalBackend` and `createTerminalAdapter`.
  - Default backend is `"tmux"` on every platform. This issue does not change
    the current non-macOS tmux path or the Darwin-only Terminal.app opener.
  - Requesting `"pty"` throws a clear unimplemented error and does not fall
    back to tmux.
- `test/terminalAdapter.test.ts`
  - Factory and selection tests described below.
- `.plans/issue-304/plan.md`

No product source files are deleted. The package manifest is unchanged: this
issue adds no node-pty or xterm.js dependency.

## Reuse and Scope

- Reuse `TmuxController` as the tmux backend rather than rewriting session
  launch, linked owner views, nudge gates, pane capture, remain-on-exit logs,
  or Terminal.app AppleScript helpers in `src/tmux.ts`.
- Reuse `runTmux`, `TmuxRunner`, `SessionKey`, `PaneState`, `NudgeOutcome`,
  `OwnerReminderOutcome`, `OpenOwnerAgentClientsResult`, `OwnerTerminalOpener`,
  `OwnerTerminalCloser`, `OwnerTerminalTitleProbe`, `TerminalLogDir`, and
  `GrokLaunch`.
- Reuse `resolveAgentLauncher`, `agentRuntimePaths`, and the existing
  `RunLoopDependencies.tmux` injection seam. Tests keep constructing
  `TmuxController` with mock runners.
- Reuse detach helpers `discoverCoordIssues` and `filterSessionsForIssue`.
  Those name parsers stay tmux-specific until a later backend needs its own
  discovery.
- Reuse pane-text helpers `stripAnsi`, `harnessLooksReady`,
  `harnessPromptReadiness`, `paneActivityDigest`, `paneHasBusyIndicator`, and
  `renderNudgeText`. They are vendor TUI logic, not multiplexer transport.
- Leave `src/terminalProfiles.ts`, install/onboard profile provisioning, and
  doctor Terminal warnings unchanged. Those are macOS Terminal.app setup, not
  the runtime adapter.
- Leave launchers, readiness policy, delivery budgets, and interactive owner
  controls unchanged.
- `src/terminalAdapter.ts` is new because the coordinator needs a backend
  contract and factory that are not tmux types. Putting that contract only on
  `TmuxController` would leave later node.pty work constructing or subclassing
  the tmux class.
- `test/terminalAdapter.test.ts` is new because factory selection and the
  unimplemented `"pty"` refusal are not tmux command tests.
- Out of scope: node.pty, xterm.js, Windows/Linux owner UI, config or CLI
  flags for backend choice, and changing the default away from tmux.

## Tests

Focused tests that fail on the baseline and pass after the change:

- `test/terminalAdapter.test.ts`
  - `createTerminalAdapter()` returns an adapter whose `backend` is `"tmux"`
    and whose `sessionName(42)` matches the current un-namespaced
    `coord-42` form. A namespaced option still yields `coord-42-<namespace>`.
  - `createTerminalAdapter({ backend: "pty" })` throws an error that names
    `"pty"` as unimplemented. It does not return a tmux adapter.
  - `selectTerminalBackend()` returns `"tmux"` when no backend is requested.
- `test/tmux.test.ts`
  - With a mock runner, `inspectAgentPane(issue, agent)` issues the same
    `display-message` target as `inspectPane(controller.target(issue, agent))`.
  - `captureAgentPane(issue, agent)` issues the same `capture-pane` target as
    `capturePane(controller.target(issue, agent))`.

Existing `test/runLoop.test.ts`, `test/cli.test.ts`, and
`test/detachIssue.test.ts` fixtures that inject `TmuxController` or a tmux
runner must keep passing without a product-behavior change. Implementation
runs those files if a type or construction change requires it:

- `pnpm exec vitest run --config vitest.config.ts test/terminalAdapter.test.ts test/tmux.test.ts test/runLoop.test.ts`
- `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts`
- `pnpm exec vitest run --config vitest.config.ts test/detachIssue.test.ts`

The product hook owns `pnpm check:fast` on the implementation commit. The
coordinator owns `pnpm check` at the approved pin. This plan publication does
not run those suites.

## Alternatives Rejected

- Implementing node.pty and xterm.js in this issue. The issue body defers that
  backend to a later issue.
- Leaving coordinator call sites on `new TmuxController(...)` and only adding
  an unused interface. That would not let a later backend be chosen.
- Adding `terminalBackend` to workspace config or a CLI flag now. The second
  backend does not exist yet; a factory argument is enough for the later issue
  to wire a real choice.
- Renaming the run-loop `tmux` field to `terminal`. That would churn tests
  without changing the adapter boundary.
- Moving vendor prompt and nudge-key helpers out of `src/tmux.ts`. Those
  helpers are independent of tmux transport and are already reused by the run
  loop.
- Making `inspectPane(target)` part of the adapter contract. A pty backend
  would then have to invent tmux target strings.

## Risks and Mitigations

- Risk: the adapter still leaks tmux targets into the run loop.
  Mitigation: observation and watchdog use `inspectAgentPane` /
  `captureAgentPane`. Target-based methods remain on `TmuxController` only.
- Risk: detach closes windows after killing tmux and leftover Terminal titles
  no longer match.
  Mitigation: `src/detachIssue.ts` keeps close-then-kill order; the existing
  detach test that records that order stays the regression check.
- Risk: requesting `"pty"` silently starts tmux.
  Mitigation: the factory throws; the new adapter test asserts that refusal.
- Risk: default construction changes macOS launch or owner windows.
  Mitigation: the factory returns the current `TmuxController` with the same
  namespace and terminal group; existing tmux, run-loop, CLI, and detach tests
  remain the behavior suite.
- Risk: a plan path with a space, or an intended file left unquoted, drops out
  of the approved map.
  Mitigation: every intended product path is backticked in the file-list
  sections above.

## Conclusion

Issue 304 is solved by a coordinator-facing terminal adapter, a factory whose
default backend is the current tmux plus Terminal.app controller, and a closed
refusal for the unimplemented pty backend. macOS behavior stays the same.
node.pty and xterm.js remain a later issue.
