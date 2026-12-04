## Comparison

This comparison inspects the three bound implementation pins for issue #279 (`postComplete` owner hook scripts) directly from their coordinator-exported worktrees:

- `antigravity`: `173d2ee867cfc88b0947bb6f86c9b984c6b13e67`
- `claude`: `3fa0b7720a21465a6de638e405f77ae05f675222`
- `codex`: `bc1041d20d0e840418e0877e05c38dbb6178f0c9`

Review basis: static inspection of all changed source, documentation, and test files in the three bound worktrees. No peer test suites were executed during this comparison.

### Scope, reuse, structure, and test focus

All three pins stay strictly within the 14 approved product paths (`docs/coord-driver.md`, `docs/setup-workspace.md`, `src/cli.ts`, `src/doctor.ts`, `src/hookPolicy.ts`, `src/install.ts`, `src/postComplete.ts`, `src/runLoop.ts`, `src/setupWorkspace.ts`, `src/state.ts`, `test/cli.test.ts`, `test/doctor.test.ts`, `test/install.test.ts`, `test/runLoop.test.ts`). None create unapproved files, modify unrelated subsystems, or introduce new dependencies. All three reuse existing coordinator primitives (`runArgv`, `tryAcquireLock`/`releaseLock`, `mutateCursorsState`, `appendJournal`, `containedPath`/`assertNoSymlink`, executable resolution from `src/hookPolicy.ts`, `worktreeRoot`/`sameRemote` in `src/setupWorkspace.ts`) and extend the four existing test files instead of creating new test files.

| Dimension | `antigravity` (`173d2ee867cfc88b0947bb6f86c9b984c6b13e67`) | `claude` (`3fa0b7720a21465a6de638e405f77ae05f675222`) | `codex` (`bc1041d20d0e840418e0877e05c38dbb6178f0c9`) |
| --- | --- | --- | --- |
| `src/postComplete.ts` size | 561 lines (most verbose; repeats `mutateCursorsState` + `appendJournal` boilerplate across 4 call sites) | 215 lines (clean helpers `update`/`journal`/`outcome`) | 173 lines (most concise; single `save`/`journal` helper) |
| Headless / unstamped `coord start` | Allowed (`productRoot` omitted, `COORD_PRODUCT_ROOT=""`, safe `cwd` fallback) | Refused with exit 2 (`src/cli.ts:1201-1206`) | Allowed (`productRoot` omitted, `COORD_PRODUCT_ROOT=""`, falls back to `dirname(start.configPath)`) |
| Agent-clone exclusion (`cwd` fallback) | Uses `realpathSync` (`src/setupWorkspace.ts:304-328`) | Uses `realpathSync` (`src/setupWorkspace.ts:315-316`) | Uses `resolve()` without `realpathSync` (`src/setupWorkspace.ts:308`) — breaks on macOS `/var` → `/private/var` |
| `coord doctor` active-issue frozen hooks | Inspects frozen `start.postComplete` + `start.productRoot`, deduplicates missing binaries, guards `readStartState` | Always inspects live `config.postComplete`; ignores active issue `start.json` | Inspects frozen `start.postComplete` + `start.productRoot`; does not deduplicate missing binaries or guard `readStartState` |
| Legacy `owner-only` (`not-required`) | Supported via accepted `R7.finalize` `productPin` | Skipped (`eligible()` requires `publication.status === "completed"`) | Supported via accepted `R7.finalize` `productPin` |
| Surviving detached child PID on crash | Persists PID via `onSpawn`; checks `processGroupAlive` (halts without launching hook 2, though exits `run()` early) | No PID recorded; launches hook 2 while detached hook 1 may still be running | Persists PID via `onSpawn`; waits for live group, but throws uncaught `Error` if `pid === null` |
| Live lock contention in `runTick()` vs `run()` | Both wait on lock (no `wait: false` for single-tick callers) | Clean split (`wait` only in `run()`, `runTick()` yields immediately) | Both wait on lock (no `wait: false` for single-tick callers) |
| Log streaming + injected runner capture | Streams directly via `outputFd` + writes injected runner `stdout`/`stderr`; unique attempt filenames (`"wx"`) | Streams via `logFd` (`writeSync` in `runArgv`); drops injected runner `stdout`/`stderr`; fixed `${index + 1}.log` (`"w"`) | Streams directly via `outputFd` + writes injected runner `stdout`/`stderr`; fixed `${index + 1}.log` (`"wx"`) |
| Test focus & additions | Broad real-child + edge-case coverage, but verbose (~440 lines added in `test/runLoop.test.ts` plus larger additions in `install`/`doctor`/`cli`) | Focused (~160 lines in `test/runLoop.test.ts`), covers real-child >100 KiB streaming, timeout, lock wait, journal recovery | Most concise (~135 lines in `test/runLoop.test.ts`), covers real-child >64 KiB streaming, timeout, ENOENT, live lock, live process group, active-issue doctor |

---

### Findings for `claude` (`3fa0b7720a21465a6de638e405f77ae05f675222`)

#### C1. `src/cli.ts:1199-1206` and `src/doctor.ts:488-493`
- **Rule:** Headless or unstamped `--config` / `--coord-runtime` workspaces without an install stamp or separate local owner checkout must still be allowed to start and validate `postComplete` hooks (freezing `productRoot` as absent / `COORD_PRODUCT_ROOT=""` and resolving relative executables from a safe fallback directory), because grading and CI harnesses invoke `coord` with absolute hook scripts that inspect `$COORD_MIRROR_PATH` and `$COORD_FINAL_SHA`.
- **Concrete failure:** When `config.postComplete` is non-empty and `resolveProductCheckout(...)` returns `null` (for example, running `coord start 1 --config /runtime/config.json --coord-runtime /runtime` from a non-repo container directory or from an agent clone), `startIssue` throws `postComplete hooks are declared in ..., but no product checkout is recorded or identifiable` and exits 2 before creating the issue; `coord doctor` likewise reports a `startCompatibility` failure (exit 15).
- **Illustrative test:** Create an unstamped `config.json` declaring `postComplete: [{ name: "grade", argv: ["/bin/true"] }]`, invoke `runCli(["start", "1", "--profile", "solo", "--config", configPath, "--coord-runtime", runtime], { io: { cwd: nonRepoDir, stdout: () => undefined, stderr: () => undefined }, ... })`, and assert exit code `0` with `readStartState(...).postComplete` frozen and `productRoot` `undefined` (currently returns exit `2`).

#### C2. `src/doctor.ts:485-499` and `src/doctor.ts:568`
- **Rule:** When an active issue is bound on the workspace clones, `coord doctor` must check that active issue's frozen `start.postComplete` from `start.productRoot` (consistent with how `declarations` at `src/doctor.ts:554-559` inspect frozen active-issue policies) rather than live `config.json`.
- **Concrete failure:** `checkPostComplete` always reads `config.postComplete` from live `config.json`. If an active issue froze a broken `postComplete` executable in `start.json` and the owner later cleared or changed `config.postComplete`, `doctor` reports zero findings even though the in-flight issue will still fail at completion; conversely, editing `config.postComplete` for future issues causes false findings against an active issue that will never execute them.
- **Illustrative test:** Seed an active issue whose `start.json` freezes `postComplete: [{ name: "audit", argv: ["./missing-frozen-hook"] }]` and `productRoot: fixture.productRoot`, clear `postComplete` in `config.json`, run `doctor({ coordRoot, productRoot })`, and assert a `toolchain` finding with `subject: "./missing-frozen-hook"` (currently reports 0 toolchain findings).

#### C3. `src/postComplete.ts:150-165`, `src/state.ts:294-304`, and `src/runLoop.ts:149-155`
- **Rule:** Because `runArgv` spawns timed hooks with `detached: true` (a separate POSIX process group), recovering a `running` hook after a coordinator crash must verify that the prior attempt's detached process group is no longer running before launching subsequent hooks in the ordered sequence.
- **Concrete failure:** `postCompleteHookStateSchema` records no child PID and `runPostCompleteHooks` performs no liveness check. If a coordinator crashes while hook 1 (e.g., an evaluator writing results) is still running in its detached process group, a restarted coordinator acquires the stale lock, marks hook 1 `failed`, and immediately launches hook 2 (e.g., cleanup or notification) concurrently with hook 1.
- **Illustrative test:** Spawn a live detached child process representing an interrupted hook 1, seed `cursors.postComplete` with hook 1 `running` and hook 2 `pending`, invoke `new CoordinatorRunLoop(paths, ...).run()`, and assert hook 2 is not launched while the detached child process group is still alive (currently hook 2 executes immediately).

#### C4. `src/postComplete.ts:42-44` and `src/postComplete.ts:146`
- **Rule:** Completed, non-abandoned issues that have an accepted `R7.finalize` final pin under legacy `owner-only` (`publication.status === "not-required"`) must still be eligible for `postComplete` hooks rather than silently skipped.
- **Concrete failure:** `eligible()` requires `cursors.publication.status === "completed" && cursors.publication.finalSha !== null`, so any legacy completed `owner-only` runtime with `publication.status === "not-required"` silently runs zero hooks.
- **Illustrative test:** Seed a completed `owner-only` issue with `publication.status === "not-required"`, an accepted `R7.finalize` entry carrying `productPin`, and frozen `start.postComplete`; call `runPostCompleteHooks` and assert the hook executes with `COORD_FINAL_SHA === productPin` (currently returns unchanged without running any hook).

#### C5. `src/postComplete.ts:196-205`
- **Rule:** Private hook logs must record command output regardless of whether `input.runner` streams directly via `logFd` or returns `{ stdout, stderr }`, and hook execution must fall back to an existing directory if `start.productRoot` was removed after `coord start`.
- **Concrete failure:** (1) `postComplete.ts` writes only the `# post-completion hook` header and `# finished:` footer to `fd`, discarding `result.stdout` and `result.stderr` from any injected `ProcessRunner` that does not write to `options.logFd`. (2) Line 196 passes `start.productRoot ?? paths.issueRoot` as `cwd` without checking `existsSync(start.productRoot)`, so moving or deleting the product checkout mid-issue causes `spawn` to fail with `ENOENT` on `cwd` for every hook even when hooks use absolute paths and `$COORD_MIRROR_PATH`.
- **Illustrative test:** Run `runPostCompleteHooks` with an injected `runner` returning `{ exitCode: 0, stdout: "grade=100\n", stderr: "diag\n" }` and assert the log file at `postComplete.hooks[0].logPath` contains `"grade=100"` and `"diag"` (currently absent); separately remove `start.productRoot` before running an absolute `/bin/true` hook and assert exit `0` instead of `ENOENT`.

#### C6. `src/runLoop.ts:3612`, `src/runLoop.ts:3666`, and `src/postComplete.ts:107-111, 144`
- **Rule:** Aborting `CoordinatorRunLoop.run(signal)` (e.g., pressing `q` or Ctrl-C) must stop starting subsequent hooks after the current hook finishes, and waiting on another coordinator's lock must interrupt promptly on `signal` abort even when an injected `sleep` ignores `signal`.
- **Concrete failure:** `run()` invokes `this.runTick({ observeOnly: !initialized })` without passing `signal`, `runTick()` invokes `this.servicePostComplete(start)` without `wait` or `signal`, and the hook loop at `src/postComplete.ts:144` never checks `input.wait?.signal?.aborted`. Pressing `q` or Ctrl-C during hook 1 of a multi-hook run on the completing tick still launches hooks 2..N before `run()` exits.
- **Illustrative test:** Configure two hooks on a completing tick, abort `controller.signal` while hook 1 is executing inside `loop.run(controller.signal)`, and assert hook 2 is never invoked before `run()` returns (currently hook 2 starts and completes).

#### C7. `src/postComplete.ts:173-175`
- **Rule:** Private hook logs should avoid truncating or overwriting prior log files at the same path.
- **Concrete failure:** `openSync(logPath, "w", 0o600)` on fixed filename `${index + 1}.log` silently overwrites any pre-existing log at that path if hooks ever run for a different `finalSha`.
- **Illustrative test:** Pre-populate `post-complete/1.log` with prior audit output, run `runPostCompleteHooks` for a new `finalSha`, and assert the earlier log bytes are preserved (currently truncated by `"w"`).

---

### Findings for `codex` (`bc1041d20d0e840418e0877e05c38dbb6178f0c9`)

#### X1. `src/postComplete.ts:49-54` and `src/runLoop.ts:3623-3626, 3639, 3669, 3674`
- **Rule:** Post-completion hook errors and interrupted-run uncertainties must stay isolated to hook state, logs, journal entries, and owner warnings; they must never throw an unhandled exception out of `runTick()` or `CoordinatorRunLoop.run()` that crashes the coordinator before reporting completion.
- **Concrete failure:** If the coordinator dies between saving `status: "running"` (`src/postComplete.ts:132`) and `onSpawn` saving `pid` (`src/postComplete.ts:142`), or if a custom `ProcessRunner` does not invoke `onSpawn`, `recoverAttempt` throws `Error("Post-completion hook '...' was interrupted before its PID was saved...")`. Neither `runTick()` (which catches only `StateConflictError` at `src/runLoop.ts:3625`) nor `run()` (`src/runLoop.ts:3639, 3669, 3674`) catches it, so `coord run` / `coord N` crashes before printing the issue report until the owner manually creates an undocumented magic marker file `issue-<n>/post-complete-<pos>.stopped`.
- **Illustrative test:** Seed a completed issue with `postComplete: [{ name: "grade", status: "running", pid: null, exitCode: null, error: null, logPath: null }]` and call `await new CoordinatorRunLoop(paths, ...).run()`; assert it completes reporting and records an owner warning instead of rejecting (currently `test/runLoop.test.ts:3337` verifies that `runTick()` rejects with `"before its PID was saved"`).

#### X2. `src/setupWorkspace.ts:304-311`
- **Rule:** When resolving an unstamped workspace config's owner product checkout from `cwd`, agent-clone exclusion must canonicalize both the detected worktree root and each configured `agent.root` with `realpathSync` so symlinked paths (notably macOS `/var` → `/private/var`, used by `os.tmpdir()`) cannot disguise a registered agent clone as the owner checkout.
- **Concrete failure:** `worktreeRoot(cwd)` calls `git rev-parse --show-toplevel`, which returns the canonical realpath (e.g., `/private/var/folders/.../app-codex`), while line 308 compares `resolve(dirname(configPath), agent.root) === root` without `realpathSync`. When `configPath` or `agent.root` passes through a symlink (such as `/var/folders/...` on macOS), the strings differ, agent-clone exclusion fails, and `postCompleteProductRoot` freezes the **agent clone** as `start.productRoot` / `COORD_PRODUCT_ROOT`.
- **Illustrative test:** Place an unstamped `config.json` and a real git agent clone under a directory reached via a symlink `linkDir -> realDir`, call `postCompleteProductRoot(config, join(linkDir, "config.json"), join(linkDir, "clone-codex"))`, and assert `undefined` (currently returns `realpathSync(join(realDir, "clone-codex"))`).

#### X3. `src/postComplete.ts:68, 110, 124` and `src/state.ts:893`
- **Rule:** Post-completion hook servicing must verify that every declared hook `0..hooks.length - 1` has a terminal state before returning early, rather than relying on `Array.prototype.every` over a possibly empty or truncated `cursors.postComplete` array.
- **Concrete failure:** Because `[].every(terminal)` is `true` in JavaScript and `cursorsStateSchema` allows `postComplete: []` (`src/state.ts:893`), any cursor with `postComplete: []` causes line 68 to return immediately without running any hooks. Similarly, a truncated `postComplete` array containing only terminal rows skips the remaining hooks, and a truncated array with a non-terminal row crashes at line 124 (`state.postComplete![index]!` is `undefined`, throwing `TypeError` on `terminal(row)`).
- **Illustrative test:** Seed a completed issue with `start.postComplete = [{ name: "grade", argv: ["true"] }]` and `cursors.postComplete = []`, call `runPostComplete`, and assert `"grade"` runs (currently returns immediately with zero invocations).

#### X4. `src/postComplete.ts:55-59, 73-77` and `src/runLoop.ts:3360-3365, 3623`
- **Rule:** Single-tick callers (`runTick()` without an `AbortSignal`, such as `coord drop` or `coord answer`) must not block indefinitely behind another live coordinator's `post-complete.lock` or a hung orphaned process group, and `signal` aborts should interrupt waits even when an injected `sleep` ignores `signal`.
- **Concrete failure:** `runTick()` invokes the exact same unbounded `while` loops as `run()` (`while (!effects.signal?.aborted && !(token = tryAcquireLock(...)))` at line 74 and `while (!effects.signal?.aborted && groupAlive(row.pid))` at line 57). If another live coordinator holds `post-complete.lock` or an orphaned process group stays alive, `runTick()` hangs indefinitely; line 74 also never checks whether the other runner already finished the hooks before reacquiring the lock.
- **Illustrative test:** Acquire `post-complete.lock` with a live owner token and call `new CoordinatorRunLoop(paths, ...).runTick()` on a completed issue; assert `runTick()` returns promptly without waiting for lock release (currently hangs until the lock is released).

#### X5. `src/postComplete.ts:135-138`
- **Rule:** Log setup must verify symlink safety after creating the log directory, must not fail permanently on a pre-existing file at `${index + 1}.log`, and hook execution must fall back to an existing directory if `start.productRoot` was removed after `coord start`.
- **Concrete failure:** (1) Line 138 passes `start.productRoot ?? dirname(start.configPath)` without checking `existsSync`, so if `start.productRoot` is deleted or moved while the issue runs, every hook fails with `ENOENT` on `cwd` even for absolute commands. (2) Line 135 checks `assertNoSymlink(paths.coordRoot, logPath)` before `mkdirSync(logs)` on line 136 rather than after directory creation, and line 137 opens fixed `${index + 1}.log` with `"wx"`, which permanently fails the hook with `EEXIST` if any file already sits at that path.
- **Illustrative test:** Remove `start.productRoot` after freezing `start.json` with `postComplete: [{ name: "grade", argv: ["/bin/true"] }]`, run `runPostComplete`, and assert hook 1 succeeds using a fallback `cwd` instead of failing with `ENOENT`.

#### X6. `src/postComplete.ts:147-148` and `src/postComplete.ts:158-161`
- **Rule:** A timed-out hook's durable `error` field and owner warning should state that the command timed out, and a failure during `closeSync(fd)` after a completed child exit must not corrupt the hook record to `{ status: "failed", exitCode: 0 }`.
- **Concrete failure:** (1) Line 148 unconditionally formats non-zero exits as `` `Command exited with code ${result.exitCode}.` ``, so a timed-out hook records `"Command exited with code 124."` in `cursors.json`, `journal.jsonl`, and owner terminal output instead of indicating a timeout. (2) Line 160 in `finally` overwrites `row.status` to `"failed"` on a `closeSync` error while leaving `row.exitCode: 0` intact.
- **Illustrative test:** Run a hanging hook with `timeoutMs: 50`; assert `cursors.postComplete[0].error` and the logged warning mention timeout (currently both say `"Command exited with code 124."`).

#### X7. `src/doctor.ts:543-550`
- **Rule:** `coord doctor` must remain resilient to unreadable active-issue state mid-check and deduplicate missing `argv[0]` executables consistently with `unresolvableCommands`.
- **Concrete failure:** (1) Line 544 calls `readStartState(...)` without a `try/catch`, so a concurrent removal or corruption between `resolveHookBinding` and `readStartState` throws an unhandled error out of `doctor()`. (2) Lines 547-550 map directly over `(hooks ?? [])` without deduplicating executables, emitting duplicate `toolchain` findings with the same `subject` when two hooks share one missing binary.
- **Illustrative test:** Configure two `postComplete` hooks sharing `argv: ["missing-shared-bin"]`, call `doctor(...)`, and assert `findings.filter(f => f.subject === "missing-shared-bin")` has length `1` (currently returns `2`).

---

### Findings for `antigravity` (`173d2ee867cfc88b0947bb6f86c9b984c6b13e67`)

#### A1. `src/postComplete.ts:258-271` and `src/runLoop.ts:3367-3369, 3619-3621`
- **Rule:** Single-tick `runTick()` callers without a wait contract (e.g., an external owner command or one-shot poll) must yield promptly when another live coordinator already holds `post-complete.lock`, while `run()` should wait before tearing down the issue UI.
- **Concrete failure:** Both `runTick()` and `run()` enter the `while (token === null)` wait loop at `src/postComplete.ts:260-271`. Calling `runTick()` without an `AbortSignal` while another live coordinator executes a slow hook blocks for the full hook duration instead of returning immediately.
- **Illustrative test:** Acquire `post-complete.lock` with a live owner token via `tryAcquireLock(paths.coordRoot, containedPath(paths.issueRoot, "post-complete.lock"))`, invoke `new CoordinatorRunLoop(paths, ...).runTick()` on a completed issue with pending hooks, and assert `runTick()` resolves promptly without waiting for lock release (currently hangs until the lock is released).

#### A2. `src/postComplete.ts:181-186` and `src/runLoop.ts:3648-3654, 3685-3691`
- **Rule:** When `CoordinatorRunLoop.run()` encounters a crashed coordinator's `running` hook whose detached process group is still alive (`processGroupAlive(row.pid)`), it should wait (respecting `signal`) for that group to finish before allowing `run()` to exit into completed-issue teardown, rather than returning immediately while hook 1 is still executing and hook 2 remains pending.
- **Concrete failure:** `reconcileRunningRow` logs a `[WARN]` and returns `{ state, halt: true }` (`src/postComplete.ts:185`), causing `runPostCompleteHooks` and then `CoordinatorRunLoop.run()` to return immediately. `cli.ts` then proceeds to post-completion detach/clone cleanup while hook 1 is still running and hook 2 stays `pending` until another manual `coord N`.
- **Illustrative test:** Seed a completed issue with hook 1 `running` holding a live detached child PID and hook 2 `pending`; start `loop.run()`, assert it does not return while the child is alive, terminate the child, and assert `loop.run()` transitions hook 1 to `failed` and executes hook 2 before returning (currently returns immediately with hook 1 still `running` and hook 2 still `pending`).

#### A3. `src/postComplete.ts:181-231` and `src/postComplete.ts:453-465`
- **Rule:** Recovery must account for the narrow crash window between persisting `status: "running"` and persisting `pid` in `onSpawn`, so an interrupted `running` row with `pid: null` cannot cause hook 2 to launch concurrently with a surviving hook 1 child whose PID was not yet written.
- **Concrete failure:** `reconcileRunningRow` checks `row.pid != null && processGroupAlive(row.pid)`. If a coordinator dies right after `spawn()` creates a detached child for hook 1 and before `onSpawn` commits `pid` to `cursors.json`, restarting sees `row.pid === null`, marks hook 1 `failed`, and immediately launches hook 2 while hook 1 may still be executing.
- **Illustrative test:** Seed a completed issue with hook 1 `{ status: "running", pid: null }` and hook 2 `pending`; note that distinguishing a pre-spawn crash from a pre-`onSpawn` crash requires persisting PID before releasing ordering or warning/holding without throwing an uncaught exception (fix sketch: record a spawn-attempted marker or warn and halt remaining hooks in `run()` until reconciled, without throwing out of `runTick()`/`run()`).

#### A4. `src/state.ts:923` and `src/postComplete.ts:88-96, 281-304`
- **Rule:** Durable hook state in `cursors.json` should explicitly bind the `finalSha` it ran against (matching the journal's `finalSha` key) so terminal rows from one pin can never mask hooks for a different pin.
- **Concrete failure:** `cursors.postComplete` is a flat array without a `finalSha` field; if `publication.finalSha` ever changes after prior `postComplete` rows were written, `hasActionableWork` sees terminal rows at every index and skips running hooks for the new `finalSha`.
- **Illustrative test:** Write a completed cursor with `publication.finalSha = "a".repeat(40)` and terminal `postComplete` rows, update `publication.finalSha` to `"b".repeat(40)`, call `runPostCompleteHooks`, and assert hooks run for `"b".repeat(40)` (currently skipped).

#### A5. `src/postComplete.ts:1-561` (conciseness / maintainability note)
- **Rule:** Keep new modules as small and factored as practical without duplicating state-transition/journaling boilerplate.
- **Concrete failure:** At 561 lines (vs. 173 in `codex` and 215 in `claude`), `src/postComplete.ts` duplicates `mutateCursorsState` + `appendJournal` + `cursorsStateSchema.parse` across four separate sites, making revision edits more error-prone than a shared transition helper.
- **Fix sketch:** Factor a single `transitionHook` helper (as in `codex`'s `save`/`journal` or `claude`'s `update`/`journal`) and trim redundant test setup in `test/runLoop.test.ts`.

---

### Verdict

1. **`antigravity` (`173d2ee867cfc88b0947bb6f86c9b984c6b13e67`) — strongest current baseline.** It avoids all high-severity defects found in the peer pins: headless/unstamped `coord start` works cleanly, `realpathSync` properly excludes agent clones on macOS `/var` → `/private/var`, `coord doctor` checks active-issue frozen `start.postComplete` with deduplication and error handling, legacy `owner-only` runs are supported, crash recovery checks detached process groups without throwing uncaught exceptions, `AbortSignal` stops launching later hooks, logs capture both real `runArgv` streaming and injected runner output using unique `"wx"` files, and `cwd` falls back safely if `productRoot` disappears. Its revision work is well-scoped: add `wait: false` for single-tick `runTick()` (A1), wait in `run()` while a surviving detached process group is alive (A2), bind `finalSha` in `cursors.postComplete` (A4), and factor out the repeated state-transition boilerplate (A5).
2. **`codex` (`bc1041d20d0e840418e0877e05c38dbb6178f0c9`) — cleanest structure and tests, close second.** Its 173-line `src/postComplete.ts` and compact tests are the clearest and most idiomatic of the three, and it handles headless start, active-issue frozen `doctor`, legacy `owner-only`, and live process-group waiting well. However, it has two high-severity bugs — throwing an uncaught error on `pid === null` that crashes `runTick()`/`run()` (X1) and missing `realpathSync` in agent-clone exclusion on macOS/symlinked paths (X2) — plus medium bugs on empty/truncated `cursors.postComplete` (X3), unbounded `runTick()` wait loops (X4), missing `cwd` existence fallback / `"wx"` log collision (X5), timeout wording and `closeSync` status overwrite (X6), and unguarded/unduplicated `doctor` checks (X7).
3. **`claude` (`3fa0b7720a21465a6de638e405f77ae05f675222`) — third.** Its lock-wait vs non-waiting `runTick()` split, `{ finalSha, hooks }` cursor wrapper, `realpathSync` clone check, and concise error formatting are clean, but it carries three high-severity gaps — refusing headless/unstamped `coord start` and failing `doctor` (C1), ignoring active-issue frozen `start.postComplete` in `doctor` (C2), and lacking any detached process-group liveness check on crash recovery (C3) — alongside C4–C7.
