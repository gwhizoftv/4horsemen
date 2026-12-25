# Issue 304 plan review

Reviewed bound plans:

- grok `e4345b8a09053d6853a587806c2bd368e9ef5fe0`
- claude `4c57d61b3ebfb22443ff733c3ae4dc7a267d59e4`
- codex `d3b6fec51b904d6a7a4403a61327c9a72ecdd665`

Issue 304 asks for a terminal/multiplexer adapter so a later issue can add
node.pty and xterm.js. This issue should keep tmux and Terminal.app as the
working backend, reuse the current launch, delivery, and teardown mechanisms,
and make every coordinator choice of those operations go through the adapter.

## Findings

### Grok `e4345b8a09053d6853a587806c2bd368e9ef5fe0`

The grok plan stays inside the issue, reuses `TmuxController`, and justifies
`src/terminalAdapter.ts` and `test/terminalAdapter.test.ts`. Its factory and
pane-wrapper tests are focused. The file map is incomplete for the coordinator
paths that still talk to tmux directly, and the planned tests do not prove
those paths use the adapter.

1. Plan claim: `src/cli.ts` replaces production `new TmuxController(...)` sites
   in start effects, manual UI, and leftover-session naming with
   `createTerminalAdapter`.
   Rule: every coordinator decision that a later backend must own, including
   whether a named session is live, has to go through the selected adapter.
   Failure: `src/cli.ts` still defaults `sessionExists` to
   `tmux has-session`. Manual-mode conflict checks, attach recovery, and
   leftover-session confirmation would keep probing tmux after launch and the
   run loop had switched to another backend. A later pty session could be
   running while those checks reported the name free, or a live tmux session
   could block a pty workspace.
   Smallest correction: put the current `has-session` probe, including its
   Vitest default, on the adapter or factory, and use that probe from
   `src/cli.ts`. Add `src/cli.ts` coverage that a substituted backend's probe
   decides the conflict.

2. Plan claim: `src/detachIssue.ts` builds the teardown controller through
   `createTerminalAdapter` and keeps close-before-kill order.
   Rule: uninstall and other workspace teardown must use the same selected
   backend as issue detach.
   Failure: `coord uninstall` calls `detachAllOwnerUiSync`, which lists and
   kills sessions with `spawnSync("tmux", ...)`. The plan changes only
   `detachIssue`. After a later backend owned the sessions, uninstall would
   still search for tmux sessions and could miss the live UI or act on another
   workspace's tmux names.
   Smallest correction: route `detachAllOwnerUiSync` through the adapter as
   well, keeping the current Vitest empty-list guard, close-before-kill order,
   and flat-workspace discovery rules.

3. Plan claim: the focused tests are factory `sessionName` checks, a `"pty"`
   refusal, and `inspectAgentPane` / `captureAgentPane` target checks.
   Rule: the planned tests must fail on the baseline and fail again if the
   coordinator still constructs `TmuxController` or probes tmux directly.
   Failure: those tests can pass after adding the factory and pane wrappers
   even if `src/cli.ts`, `src/runLoop.ts`, and uninstall still bypass the
   adapter. The issue would remain unsolved while the new tests were green.
   Smallest correction: add one coordinator-level test that a substituted
   backend is used for launch or conflict detection, and keep the current
   factory tests.

### Claude `4c57d61b3ebfb22443ff733c3ae4dc7a267d59e4`

The claude plan stays inside the issue, covers the CLI liveness probe and
`detachAllOwnerUiSync`, and justifies `src/terminal.ts` and
`src/terminalBackend.ts`. Extracting shared delivery is a reasonable way to
keep a later backend from copying vendor gates. The move as written is not
safe: the plan says the delivery methods move without edits, but those methods
still speak tmux.

1. Plan claim: `src/terminal.ts` receives `nudge`, `remind`, `injectionGate`,
   `grokRefusal`, `deliverGrok`, and `typeAndSubmit`, and "nearly all of it is
   moved from the tmux module without edits." `sendInput` is the new tmux
   mapping.
   Rule: shared delivery code must not call `TmuxRunner` or emit `send-keys` /
   `run-shell` arguments. A second backend has to reuse the vendor gates
   without implementing tmux.
   Failure: current `remind` cancels copy-mode with
   `this.runner(["send-keys", "-t", target, "-X", "cancel"])`. Current
   `typeAndSubmit` builds `send-keys` and, for Claude/Codex/Muse, one joined
   `run-shell sleep` batch; Antigravity and Grok send keys separately and wait
   with `this.sleep`, and Grok rechecks the composer between text and Enter.
   An unedited move leaves the abstract controller dependent on tmux. A
   node-pty backend would have to accept tmux argv or copy `nudge`/`remind`,
   which is the drift this split is meant to prevent. Joining every wait into
   one tmux invocation would also change Antigravity and Grok delivery.
   Smallest correction: rewrite the moved methods to call `leaveScrollback`
   and `sendInput`, keep the current vendor split, and keep the existing
   exact-argument tmux tests as the parity check.

2. Plan claim: new tests live only in `test/tmux.test.ts`, and a source search
   should find `new TmuxController` only in the factory.
   Rule: a planned test must fail if production CLI, run-loop, or detach code
   still constructs `TmuxController` or probes tmux directly.
   Failure: the in-memory `TerminalController` case and the `sessionExists`
   argument check can pass while `src/cli.ts` still runs `tmux has-session`
   and still constructs `TmuxController`. A source search is not a test that
   fails on the baseline.
   Smallest correction: add one CLI or detach test that a substituted
   controller is used for conflict detection or teardown.

### Codex `d3b6fec51b904d6a7a4403a61327c9a72ecdd665`

The codex plan stays inside the issue. It routes launch, conflict probes,
recovery, detach, wipe, and uninstall through one backend selection, keeps
tmux and Terminal.app as the only shipped implementation, and leaves
node-pty/xterm.js for the later issue. It reuses `TmuxController`,
`detachIssue`, `detachAllOwnerUiSync`, `resolveAgentLauncher`, and the
existing profile-host seam. `src/terminal.ts` is justified as the shared
entry point. The CLI, run-loop, wipe, and uninstall tests fail on the
baseline because those callers currently ignore a substituted backend. No
blocking defect was found in that plan.

The plan keeps `nudge` and `remind` on each backend rather than extracting
them. That is acceptable for this issue: the later backend can implement the
same adapter methods, and the vendor screen helpers remain reusable through
the terminal entry point.

## Conclusion

The grok plan is not ready: it leaves the CLI liveness probe and uninstall
teardown on tmux, and its tests would not catch that. The claude plan is not
ready: moving `nudge`, `remind`, and `typeAndSubmit` without rewriting their
tmux runner calls would not produce a backend-neutral adapter, and the planned
tests do not prove production wiring. The codex plan is the one that can be
implemented as written.
