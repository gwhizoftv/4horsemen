## Comparison

Issue 377 requires a local interactive xterm launch to return the shell after a confirmed browser viewer and a live hosted coordinator, without attaching tmux in the calling terminal. Fallback stays on `followConsole` when the viewer is unconfirmed. Redirected streams keep following the log. Join restore stays inside `followRunner` after the selected log descriptors are open. Completion during restore, including outstanding post-completion hooks, drains teardown and does not print a handoff line.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `68234bcd82c5cc35091ed4ca866bf000c39f928e` | 3 | 3 | 4 | 3 | 4 | 4 | 82.5 | 0 | 82.5 | none |
| codex | `888c97b5d00c789a8fdd2b0bd7835ed1c1dd4b22` | 4 | 3 | 4 | 3 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| antigravity | `270b44062da2b778014a8fa6f377b01363a5cc7c` | 3 | 4 | 3 | 4 | 3 | 4 | 85 | 0 | 85 | none |
| grok | `e8366666ed989b71a27b967508d0ab1961c40d2f` | 4 | 3 | 4 | 4 | 4 | 4 | 95 | 0 | 95 | none |

- selected-plan from codex: `37a1d3915805a56f575299c6c1ef7759a913b149`

- claude / Correctness / observed: src/coordinatorRunner.ts:409
  Finding: Saved-completion suppression must check the linked log and captured runner token before treating a restore `StateConflictError` as teardown. `completedConflict` returns `handoff.completed()` for any `StateConflictError` and never calls `owned()`, so a live roster conflict can be swallowed whenever the CLI reports the issue completed.
- claude / Coverage / observed: test/cli.test.ts:1165
  Finding: The selected plan requires continuation coverage for configured, saved and explicit xterm selection, including a reused viewer. The continuation cases save `ownerUi: "xterm"` and restore `{ status: "opened", count: 1, viewer: "xterm" }`, so configured workspace selection, `--owner-ui xterm` override, and reuse with count 0 are untested.
- claude / Test quality / observed: test/cli.test.ts:1073
  Finding: The successor restoration test must fail if handoff ignores runner ownership. The handoff stub uses `owned: () => true`, so a follower that skipped the ownership check would still pass after the original claim is released.
- claude / Simplicity / observed: src/cli.ts:1646
  Finding: The implementation keeps join restore inside `followRunner` and reuses `defaultStartEffects`, `restoreTerminals` and `followConsole` without a second follower.
- codex / Correctness / observed: src/coordinatorRunner.ts:421
  Finding: After restore, the follower rechecks liveness, linkage, current token and saved completion before printing a handoff line or attaching. Confirmed `{ status: "opened", viewer: "xterm" }` returns 0, and unconfirmed results keep `followConsole`.
- codex / Coverage / observed: test/cli.test.ts:582
  Finding: Continuation tests must assert the launch warning before the Coord-tab and attach/detach hints. The combined continuation case only checks that `browser Coord tab` is present, so a hint printed before startup diagnostics would still pass.
- codex / Test quality / observed: test/cli.test.ts:505
  Finding: Fresh-start and stopped continuation fixtures must seed control-banner text if they claim the launcher will not replay it. `browserConsole.claim` opens the log without writing `Controls:`, and only live modes write that banner later, so a stopped `run` or `resume --run` handoff that replayed buffered controls would still satisfy `not.toContain("Controls:")`.
- codex / Test quality / observed: test/cli.test.ts:1170
  Finding: The successor test is parameterized over finished and browser handoff, but the table omits `{ finished: false, browser: true }`. An unfinished restore replacement with handoff enabled is therefore untested at that follower boundary.
- antigravity / Correctness / observed: src/coordinatorRunner.ts:450
  Finding: The handoff restore catch must preserve unrelated live errors and suppress only a completion `StateConflictError` corroborated by saved completion. The catch also treats `completing()` as done, so a live `disk full` restore failure is swallowed once hooks have finished, and `FollowHandoff` has no ownership callback.
- antigravity / Coverage / observed: test/cli.test.ts:4419
  Finding: Fresh start uses real `defaultStartEffects`, `--pause`, a stubbed `BareMirror.prototype.initialize`, and continuation covers saved, configured and explicit xterm including reuse. Pending-hook, no-console, fallback, redirected and successor cases are present.
- antigravity / Regression / observed: src/coordinatorRunner.ts:422
  Finding: `followRunner` now splits into a full non-handoff path and a separate handoff path. The shared attach, still-running and signal-forwarding lifecycle is duplicated, so a later follower fix can land on only one branch.
- antigravity / Simplicity / observed: src/coordinatorRunner.ts:335
  Finding: Ownership is reimplemented inside the follower with `ownsConsole` instead of the plan's ownership callback, and the two follower branches repeat drain and attach handling.
- grok / Correctness / observed: src/coordinatorRunner.ts:410
  Finding: `savedComplete` requires a linked log and `handoff.owned()` before reading CLI completion, and a confirmed xterm message returns 0 only while that same runner is live. Join restore stays inside `followRunner`.
- grok / Coverage / observed: test/runLoop.runner.test.ts:117
  Finding: The selected plan asks the ownerViews restore case to check a confirmed viewer. The assertion is `{ status: "opened", count: 1 }` and does not require `viewer: "xterm"`. The explicit CLI case also keeps saved xterm and adds `--owner-ui xterm`, so an override from saved `none` is not isolated.
- grok / Test quality / observed: test/cli.test.ts:4444
  Finding: CLI tests seed `Controls:` before handoff, assert warning-before-hints, and cover pending-hook teardown, no-console buffering, fallback and successor replacement with handoff enabled.
- grok / Scope / observed: requirement approved seven-file map
  Finding: Product edits stay on the approved docs, CLI, follower, restore and test files.

No coordinator-recorded check results were listed for these pins. Implementation test files were not run for this comparison.
