# Plan review: issue 377

Reviewed pins:

- codex `b5ac31e8b8164c86443f6cec4dc7d9ca9702b866`
- grok `3d83ff972357abf6ad95d1b7f223ad3e6da80f9a`
- muse `fe270eee98f8ed0eb55d17fb610dc42a481e4ce6`
- claude `d8b8638fbcd1aad7ebe978307a7719739977a621`
- antigravity `fc42b2341c2164fb7e24ce3370e723853093db39`

Requirement numbers below refer to "Requirements for the Solution" in the owner's comment
on the issue. I read the plans against the baseline source. I ran no tests. I ran
`vitest list --filesOnly` to see which files the proposed test commands select.

## Findings

### muse

**M1 (blocking). Fix summary: "the calling process stays in the terminal as a plain log
follower".**
Rule: once the page is confirmed and the coordinator has claimed ownership, the command
prints a short status line and exits 0 (requirement 1).
Failure: the shell stays occupied for the whole issue. Following without `attach` streams
the hosted log, including the hotkey banner, into a terminal that cannot use the hotkeys.
It also forwards SIGINT, so Ctrl-C there stops the coordinator. The owner's comment rejects
this design for those reasons. The plan relies on the issue body's conditional wording and
does not address the comment, which answers that condition.
Correction: hand off and return 0 on a confirmed page.

**M2 (blocking). `src/cli.ts` change: attach "only when the resolved owner-ui kind is not
xterm".**
Rule: if the browser page is not confirmed, the caller falls back to `followConsole`
(requirement 4).
Failure: on a headless server whose config says `xterm`, `openOwnerAgentClients` returns
`failed`. The terminal then gets a read-only log with no way to answer owner questions, and
no Coord tab exists. The plan lists this risk but offers only the log and `coord attach`,
which retries the same browser.
Correction: decide from the open result, not from the configured kind.

**M3 (blocking). Tests: `--config vitest.config.ts test/cli.test.ts`, and two cases.**
Rule: the assigned command must run the changed file, and tests must cover requirement 7.
Failure: `vitest.config.ts` excludes `test/cli.test.ts`, and listing that command's files
selects none. The new cases never run under it. Rejoin, races, browser failure, redirected
output and startup crash have no planned case.
Correction: use `vitest.system.config.ts` and add the missing cases.

### grok

**G1 (blocking). `runIssue` steps 3 and 4: run `restore()` before the handoff decision, and
drain only "if restore throws".**
Rule: a coordinator that exits while restoration runs must have its final status reported,
even when restoration succeeds (requirement 3).
Failure: a live coordinator crashes with code 7 while the browser page is verified. The
issue is neither complete nor abandoned, so `restoreTerminals` returns a confirmed page.
Step 3 then prints that the coordinator is running and returns 0, and the crash is lost.
Correction: check the run's exit state after restoration in the success path too.

**G2 (blocking). The same steps, with `src/coordinatorRunner.ts` absent from the file list.**
Rule: a joining caller opens the selected run's log before asynchronous restoration. The
baseline comment above `restore` in `runIssue` states this, and an existing test, "never
follows a successor during restoration", covers it.
Failure: with `restore()` moved ahead of `followRunner`, the joined run can finish and be
replaced or wiped while the page opens. `followRunner` then opens the successor's log and
throws "Coordinator changed", or finds no file, instead of returning the first run's code.
Passing `restore` through `followRunner` instead does not work without editing it: a no-op
`attach` prints up to 100 log lines and the generic rejoin hint.
Correction: keep restoration inside `followRunner` and add its file to the map.

**G3 (minor). `CliRunLoop.restoreTerminals` gets "the same return type", so test doubles
must change.**
Rule: make the smallest change that solves the issue.
Failure: every existing double returning `void` needs an unrelated edit to compile.
Correction: allow `void` in the injected interface, as codex, antigravity and claude do.

### antigravity

**A1 (blocking). Tests: `pnpm vitest run test/runLoop.runner.test.ts test/cli.test.ts`,
described as "full execution of every modified test file".**
Rule: each changed test file must actually run.
Failure: without `--config`, vitest uses `vitest.config.ts`, which excludes
`test/cli.test.ts`. Listing that command's files selects only `test/runLoop.runner.test.ts`.
The command can therefore pass while none of the CLI cases ran, and they hold nearly all of
this issue's coverage.
Correction: run `test/cli.test.ts` with `--config vitest.system.config.ts`.

**A2 (blocking). `followRunner`: skip `attach` when `completing()` is true, but keep the
current handling of restoration errors.**
Rule: if the issue completes during restoration, the caller reports completion or the final
status (requirement 3).
Failure: `completing()` is false while post-completion hooks are outstanding. If the issue
completes during restoration with a hook still running, `restoreTerminals` throws "Issue
finished". `followRunner` sees a live, non-completing run and rethrows, so the command exits
2 for a successful issue.
Correction: treat saved completion of the same run as a reason to follow teardown.

**A3 (minor). The same `completing()` skip, and "when `state.completed` is true ... pass
`attach = undefined`", apply to every UI mode.**
Rule: `terminal` and `none` keep attaching the local console (requirement 6).
Failure: a `terminal` user who rejoins during teardown gets a log follower instead of the
console, and Ctrl-C is forwarded to the coordinator. Requirement 3 could be read as covering
every mode, so this may be intended, but the plan calls non-`xterm` behavior unchanged.
Correction: limit both conditions to `xterm`, or state the change.

**A4 (minor). `attach` may return `false`, which switches `followRunner` to streaming.**
Rule: avoid speculative flexibility.
Failure: this handles a joined coordinator with no control pane. The only coordinator claim
in `src/cli.ts` first requires a valid `TMUX_PANE`, so current code cannot create one. The
extra return value, mutable `attached` state and buffer flush add paths to a function that
is sensitive to races, for a case that does not arise.
Correction: drop `false` and keep the baseline choice when no pane or adapter exists.

### codex

**C1 (minor). Tests: the fresh-start case adapts "joins a start without touching its
clones", which injects `startEffects`.**
Rule: a test must fail if `defaultStartEffects` drops the confirmed result.
Failure: the new field is optional, so omitting it from `defaultStartEffects` still
compiles, and the injected fake still passes. A real `coord 42` would then see no
confirmation and attach tmux, which is the reported bug. Grok's plan has the same gap, and
antigravity's leaves the choice open.
Correction: run one fresh start through the real `defaultStartEffects`, with the mirror and
terminal adapter stubbed.

I found no blocking problem in this plan. It keeps restoration inside `followRunner`, limits
completed-run handling to `xterm`, and drains teardown even when restoration throws. Its
test commands select the right files. The added `followRunner` callback is optional, so
existing callers are unaffected.

### claude (my own plan)

**L1 (blocking). `runIssue`: when the issue completes during restoration, `attach` returns
without a message.**
Rule: that race must report completion or drain the final exit status (requirement 3).
Failure: with a hook outstanding, `completing()` is false, so `followRunner` treats the
return as a voluntary detach. It prints "Coordinator still running", returns 0 and never
reports the later teardown result. If teardown then refuses a clone reset, the caller has
already reported success. My test table expects exit 0 there, so it would lock this in.
Correction: adopt codex's rule. Once this run is saved as completed, skip attachment and
drain through teardown to its exit code.

### Scope and reuse

- No plan adds a product file or dependency. Grok lists its own plan file as created, which
  is harmless.
- Codex, antigravity and claude edit `src/coordinatorRunner.ts`, which the owner's proposed
  file list omits. G1 and G2 show why the edit is justified.
- Codex, grok, antigravity and claude reuse the existing open result and test fixtures. None
  changes the daemon, hosting or claim order.

## Conclusion

Codex's plan is the strongest basis. It meets every requirement as written and handles the
completion race that antigravity's and my own plan get wrong. It should add C1's
fresh-start test through the real `defaultStartEffects`.

Antigravity's plan has the same overall design and needs A1 and A2 fixed. My plan needs L1
fixed. Grok's plan needs restoration kept inside `followRunner`. Muse's plan needs a
different approach, because it keeps the behavior the owner rejected and removes the console
when the browser fails.
