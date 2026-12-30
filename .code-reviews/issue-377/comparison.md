# Issue 377 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `68234bcd82c5cc35091ed4ca866bf000c39f928e` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| codex | `888c97b5d00c789a8fdd2b0bd7835ed1c1dd4b22` | 4 | 4 | 3 | 3 | 4 | 4 | 92.5 | 0 | 92.5 | none |
| antigravity | `270b44062da2b778014a8fa6f377b01363a5cc7c` | 3 | 4 | 4 | 3 | 2 | 4 | 82.5 | 0 | 82.5 | none |
| grok | `e8366666ed989b71a27b967508d0ab1961c40d2f` | 3 | 4 | 2 | 2 | 3 | 4 | 73.75 | 0 | 73.75 | none |

- selected-plan from codex: `37a1d3915805a56f575299c6c1ef7759a913b149`

No implementation includes a check proposal. This action lists no recorded check results, so they are missing, not passing. I ran no implementation's test files for this comparison.

I wrote one probe that drives `runCli` with a stubbed terminal, and ran it unchanged against scratch copies of all four pins and the baseline. Notes cite it as `probe <case>`. In its `live-confirmed` case all four print one handoff line, exit 0 and never attach. The baseline attaches.

- claude / Correctness / observed: repro probe completing-raw-error: exit 0 after teardown, no attach
  Finding: A completing run must report its result even if killing tmux breaks restoration. This pin does, as the baseline does. A strength, with one consequence: an unrelated error raised while the run is completing without pending hooks is also hidden, as at baseline. The plan's wording asks for only the completion conflict to be suppressed.
- claude / Test quality / observed: test/cli.test.ts:1105
  Finding: The plan asks continuation tests to cover configured, saved and explicit xterm selection and a reused viewer. The shared fixture always saves xterm in start.json, so a regression that ignored the workspace fallback or `--owner-ui xterm` on a rejoin would pass. A strength is the "released" case, which loses ownership before the log ends. No other pin tests that.
- codex / Correctness / observed: repro probe redirected-abandoned-while-hosting: exit 5, as at baseline
  Finding: Redirected callers must keep the coordinator's exit code. This pin does, and it checks linkage, liveness, ownership and saved completion before either handoff or fallback. A decisive strength.
- codex / Regression / observed: src/coordinatorRunner.ts:411
  Finding: A run that completes during restoration must report its result. On an xterm rejoin, teardown can kill tmux and make restoration throw an ordinary error. This line rethrows everything except a StateConflictError, so probe completing-raw-error exits 2 with "Missing tmux primary", where the baseline exits 0. The plan's instruction to preserve unrelated errors points this way, but it conflicts with issue requirement 3 and with the baseline comment above `completing()`.
- codex / Test quality / risk: test/cli.test.ts:1187
  Finding: A test should fail if the ownership check is removed. The only case with `isCurrent` false also has a finished log, so the exit trailer blocks the handoff by itself. Removing the check would go unnoticed. The unfinished successor case also runs without the handoff.
- antigravity / Correctness / observed: src/coordinatorRunner.ts:419
  Finding: The handoff line must not announce a run that has been stopped. `savedCompleted` turns the CLI's "abandoned or replaced" error into false, so an issue abandoned as restoration ends still gets the handoff. Probe abandoned-after-restore prints "Coordinator running in the browser Coord tab" and exits 0, although the coordinator then exits 5. The claude and codex pins exit 2 and say the issue was abandoned. The window is short.
- antigravity / Regression / observed: repro probe completing-raw-error: exit 0 after teardown, no attach
  Finding: Baseline handling of a completing run is kept, and callers without a handoff run the original loop unchanged. A strength.
- antigravity / Test quality / risk: test/cli.test.ts:4674
  Finding: Tests should isolate each guard. Three unrelated scenarios share one case here, so the first failure hides the others, and no case loses ownership before the log ends, so removing `isCurrentOwner` would go unnoticed. A strength is full coverage of configured, saved and explicit selection with a reused viewer.
- antigravity / Simplicity / observed: src/coordinatorRunner.ts:472
  Finding: Shared race handling should exist once. The handoff branch repeats the attach, catch, drain and "still running" sequence from lines 422-438, and signal registration appears three times. A later fix to one copy can miss the other. The CLI tests also rebuild the same adapter and streams in most cases, adding about 410 lines.
- grok / Correctness / observed: src/cli.ts:1652
  Finding: The handoff line must not announce a run that has been stopped. The `completed` callback returns false when the issue was abandoned, so probe abandoned-after-restore prints that the coordinator is running and exits 0, although it then exits 5. This is the same defect as in antigravity.
- grok / Regression / observed: src/cli.ts:1647
  Finding: Redirected callers and other UI modes must be unchanged. `currentState()` now runs for every caller before following, and it throws for an abandoned issue. With redirected output, probe redirected-abandoned-while-hosting exits 2 without the coordinator's log, where the baseline and the other three pins print it and exit 5.
- grok / Regression / observed: src/coordinatorRunner.ts:428
  Finding: A run that completes during restoration must report its result. As in codex, only a StateConflictError is accepted, so probe completing-raw-error exits 2 where the baseline exits 0.
- grok / Test quality / observed: test/cli.test.ts:4426
  Finding: Tests must not depend on the developer's terminal. The live fixture claims a coordinator without setting TMUX_PANE, so outside tmux the pane is null and the CLI has no console to attach. Probe no-TMUX_PANE-failed-browser made zero attach calls, but line 4504 expects one. By that result the failed, unsupported, none and terminal cases fail outside tmux.
- grok / Test quality / observed: test/runLoop.runner.test.ts:535
  Finding: An assertion must be able to fail. The "unlisted" case compares `opened?.status` with itself, so any returned status passes.
- grok / Simplicity / observed: src/cli.ts:1643
  Finding: Reuse values already computed. The terminal workspace is resolved a second time instead of keeping the one used to create the backend, saved state is read twice within three lines, and `followRunner` tracks two overlapping flags, `buffering` and `attached`.

Scope and reuse:

- All four change the same seven approved product files, add no files or dependencies, and leave the viewer daemon, hosting, claim order and remote path alone.
- All four return the existing `openOwnerAgentClients` result through startup and restoration, keep the joined run's log open during restoration, limit completed-run handling to `xterm`, and test a fresh start through the real `defaultStartEffects`.
- All four document the return to the shell, the browser fallback and the redirected exception. Claude, codex and antigravity also say that exit 0 confirms only the handoff.
- Claude and codex keep one shared path through `followRunner`. Antigravity separates the handoff path, and grok unrolls the original loop.
- Limits of this evidence: the probe stubs tmux and the browser. Nothing here shows any pin working with a real browser page.
