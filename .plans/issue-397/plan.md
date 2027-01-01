# Plan: tests own, stop and verify every tmux server they start (#397)

Revised from `2d72ee3381833ba459363d9663232b3163e38659` after the first verification round. The original plan was `414a227287629fe61aa57f431d3f626cc165d7f6`.

## Cause

One leak path is confirmed. On this Linux host, two servers from `test/cli.test.ts` ("hosts a paused run on an
isolated tmux server") were still running while their `/tmp/coord-console-*` directories were gone. That test puts its socket
directory in `roots`. When the test times out, Vitest runs `afterEach` while the body is still waiting. `afterEach`
deletes the socket, so the body's later `tmux kill-server` cannot connect, and its exit code is ignored.

So cleanup must run from Vitest hooks, not only from the body's `finally`, and a socket must never be deleted
before its server has exited.

Checked with real tmux 3.6, Vitest 4.1.12 and Node 26, using throwaway files outside the repository:

- `onTestFinished` runs after a failure, a skip, a timeout and a throwing `afterEach`. An error it throws fails the test
  and appears beside the original error. An `afterEach` in a setup file does not run if the test file's own `afterEach` throws.
- `globalSetup` teardown runs after a worker is killed with SIGKILL. An error there makes the run exit 1.
- `kill-server` can return 0 while a pane process that ignores SIGHUP survives. If its shell exits first, that process gets a new parent.
- A server started only through `TMUX=<socket>,1,0` has no socket path in its command line.
- With a missing directory, `tmux -L` with `TMUX_TMPDIR` silently uses the shared `/tmp/tmux-<uid>`. `tmux -S` starts nothing.
- A variable in the starting client's environment can be read back with `show-environment -g`. Later clients do not change it.
- A plain socket connection tells a hung server from an exited one: a server stopped with SIGSTOP still accepts it, an exited server's
  leftover socket gives `ECONNREFUSED`, and a missing one gives `ENOENT`. Each answer took a few milliseconds.
- A nested Vitest run with one throwing and one timed-out test takes about a second and runs both cleanup hooks. Its JSON report
  hides the timeout message, but the console output shows it.

## Exact File List to be changed or deleted

- `test/tmux.test.ts`: move its six real-server fixtures to the helper, drain servers before `roots` removal, add the regression tests.
- `test/xtermDaemon.test.ts`: move its two real-server fixtures to the helper, register daemon shutdown, drain before `roots` removal.
- `test/cli.test.ts`: move the isolated-server test to the helper, register its CLI child, drain before `roots` removal.
- `test/verify-config.test.ts`: assert that the fast and system configs load the reclaim file.
- `vitest.config.ts`, `vitest.system.config.ts`: add `globalSetup: ["./test/support/reclaimTmuxServers.ts"]`.
- `package.json`: add the script `"test:reclaim-tmux": "node test/support/reclaimTmuxServers.ts"`.

Nothing is deleted and nothing in `src/` changes. `vitest.e2e.config.ts` stays as it is, because that tier starts no real server.

### Audit: tests that start real servers

| Creation path | Servers | Cleanup today | After |
| --- | --- | --- | --- |
| `tmux.test.ts` "types owner text exactly", "scopes Antigravity's review token", "replaces exactly the process it saw" | one `-L` server each | `finally`, result ignored | helper |
| `tmux.test.ts` `realOwnerViews`, all its callers | main and `-pty`; also pasted shell commands through the `tmux` wrapper in `slowShellTabs`, and `-S` clients in generated scripts | `stop()`, results ignored; a throw on the first skips the second | helper |
| `tmux.test.ts` "keeps cleared startup output" | one `-L` server | `finally`, result ignored | helper |
| `tmux.test.ts` "copies real drags" (clipboard) | main and `-pty` | two calls in sequence, results ignored | helper |
| `xtermDaemon.test.ts` "preserves the original panes" | one `-L` server; node-pty clients through `serve()` | `serve()` runs before `try` | helper |
| `xtermDaemon.test.ts` "retires a missing primary" | one `-L` server | `serve()` runs before `try` | helper |
| `cli.test.ts` "hosts a paused run" | one `-S` server; CLI children reach it through `TMUX` with `VITEST` removed | `finally`, possibly after `afterEach` deleted the socket | helper |

### Audit: tests that mention tmux but start no server

Established by reading. The traced run under Tests must confirm it, and the final tables go in the PR.

| Tests | Why no server starts |
| --- | --- |
| Other `tmux.test.ts` tests | injected runners or the in-memory server; `runTmux` runs against a fake binary or `-V` |
| Other `xtermDaemon.test.ts` tests | mock runner and fake PTY; the daemon tests register no real primary; two controllers only format titles |
| Other `cli.test.ts` tests | stubbed controller methods, injected backends, or production code that does nothing under `VITEST` |
| `detachIssue`, `ownerAttention`, `integration`, `runLoop.*` tests and `runLoopFixture.ts` | injected runners; omitted runners do nothing under `VITEST` |
| `bootstrap`, `remoteView` | fake `tmux` binaries |
| `doctor`, `install.*`, `onboard`, `wipeIssue`, `wrapper`, `agentLanguage` and the rest | version probes, text or names only |

### Changes at each site

- Replace each `-L <name>` runner with `servers.runner("main", env)` or `servers.runner("pty", env)`. Keep each fixture's
  environment and argument rewriting. `slowShellTabs` takes a socket path, and its wrapper uses `-S '<path>'`.
- Keep the existing `finally` blocks, but call `await servers.stop()` in place of `kill-server`.
- In each of the three files, the existing `afterEach` first awaits `stopTmuxServers()` and then removes `roots`, with a 20-second limit.
  Hooks in the shared fixture modules are registered earlier, so they already run later.
- In the xterm tests, call `servers.defer(...)` with the daemon's `stop()` as soon as `serve()` returns.
- In the CLI test, call `servers.defer(...)` right after each `spawn`. It sends SIGTERM, then SIGKILL after one second, and awaits exit.
  The fake `gh` stays in its own `roots` directory; only the socket moves. The synchronous `tmux()` function stays, and the
  test calls `await servers.observe("main")` after starting `sentinel`.

## Exact file list to be created

- `test/support/reclaimTmuxServers.ts`: ownership record, `closeServers`, `reclaimServers`, the `globalSetup` function and the direct entry point.
  It imports only `node:` modules, so Vitest's main process and plain `node` can both load it without a build.
- `test/support/tmuxServers.ts`: the per-test fixture. It is separate because it needs Vitest's `onTestFinished` and `runTmux` from `src/`, neither of which
  the first file can import. Three test files share it.

### Fixture: `tmuxServers()`

It creates a mode-0700 directory `/tmp/coord-tmux-<pid namespace>-<owner pid>-XXXXXX`, using the real path of `/tmp`. Before returning, it
writes the record and registers `onTestFinished(close, 20_000)`, so both exist before any server can start. The PID namespace is the
number in `/proc/self/ns/pid`, or `0` on macOS. Agent sandboxes may have their own PIDs, which would make a live owner look dead.

`record.json`, replaced atomically, holds a random token, the allowed socket names (`main` and `pty`), and each observed server's PID and start time. `observe` adds an identity only after that server has returned the token.

It returns:

- `path(name)`, the absolute socket path;
- `runner(name, env)`, a `TmuxRunner` that adds `COORD_TEST_TMUX_TOKEN` to the environment. After a command containing `new-session` it observes the server again,
  which covers recreated servers. It tracks unfinished commands and rejects new ones once cleanup starts;
- `env(name)`, the token and `TMUX` value for CLI children, and `observe(name)`, which records the server's PID and start time;
- `defer(fn)`, a callback to run before tmux is stopped. If cleanup has already started, it runs at once, which covers a `serve()` that finishes late;
- `stop()`, which shares one cleanup promise with the hook and does not throw.

Cleanup runs the deferred callbacks in reverse order, each isolated and limited to two seconds. It then waits up to one second for unfinished commands and aborts the rest,
and calls `closeServers`. Errors from every step are collected, and only the `onTestFinished` hook throws them, so they never replace the test's own error.
`stopTmuxServers()` runs `stop()` for every active fixture. `onTestFinished` remains the backstop if `afterEach` throws.

### `closeServers(dir)`

1. Check the directory: a real directory, owned by this user, mode 0700, containing only the record, its temporary file and declared names
   that `lstat` reports as sockets. Otherwise change nothing and report it.
2. Classify each declared socket by opening a plain `node:net` connection with a one-second limit. `ENOENT` or `ECONNREFUSED` means **closed**. A successful
   connection means **open**, even if the server is hung. A timeout or any other error means **unresolved**.
3. Decide which servers may be stopped. Only two proofs count:
   - the server answers a tmux query, which has a one-second limit, with its PID and the record's token; or
   - the server does not answer, but a recorded PID for that socket is still running with the same start time. Records are written only after the token was verified.

   A tmux command line that names the socket is evidence that a server is alive, never permission to stop it. An open or unresolved socket without either proof is left
   alone and reported, with its PID if the query or `ps` gives one and "PID unknown" otherwise. Its directory, socket and record are kept.
4. From one `ps` snapshot, record each proven server and all its descendants by PID and start time. This is done before shutdown, so a child that outlives its shell is still tracked.
5. Run `kill-server` on each proven server's socket in parallel, each with a one-second limit, so one failure cannot affect another. Wait up to one second for exit. Send SIGKILL to recorded
   processes that remain, after checking identity again, and wait up to one more second.
6. Scan again. Exit needs positive evidence, and all three must hold: every recorded process is gone, no tmux process in `ps` names a declared socket, and every declared socket is **closed**.
   An unanswered query, a timeout or an unresolved socket is not evidence of exit. Repeat steps 2 to 5 once if anything is left, which also catches a server that was still starting.
7. Only with that evidence, unlink the sockets and record, then `rmdir`. There is no recursive delete. Otherwise keep the directory and report every survivor's PID and socket.

If the directory is missing, any identities the fixture still holds in memory are checked and reported the same way; with none still running, it is already clean. An unavailable `ps` is an error, never proof of exit.

### Interrupted workers: `reclaimServers(base = "/tmp")`

It looks in `base` only for directories with the exact name pattern and this PID namespace, whose owner PID does not exist (`ESRCH`). It calls `closeServers` on each
and returns any problems. A directory without a record is removed only if empty, because no server starts before the record exists.

- At the start of a run, problems are warnings, so an old leftover cannot block testing.
- In teardown, a problem that was not already present at the start fails the run.
- `pnpm test:reclaim-tmux` does the same on demand, without a test run, and exits 1 if anything could not be reclaimed.

## Reuse and Scope

- Reuse `runTmux`, `TmuxRunner` and its `AbortSignal` argument for every test command. The reclaim file has one small `tmux` call of its own,
  because plain Node cannot resolve `src/tmux.js` without a build.
- Reuse `realOwnerViews`, `slowShellTabs`, `roots`, the existing `afterEach` hooks, `ensureBuilt`, the `tmuxInstalled` guard, and the setup-file check in `test/verify-config.test.ts`. No new dependency.
- Follow the `ps` start-time approach of `processIdentity` in `src/postComplete.ts`. It is private and reads one PID at a time; this needs the whole tree in one snapshot.
- Migrated test bodies, assertions and loop counts do not change. I reviewed the loops: each covers a distinct agent, mode or wait.
- Servers and sockets left by older versions are out of scope, because nothing proves who owns them. #394 covers real runs.

## Tests

Add one `describe.skipIf(!tmuxInstalled)` block to `test/tmux.test.ts`. Real tmux is needed because process and socket lifetime is the behaviour under test. No Git repositories are needed.
Each test checks its own results and can run alone.

1. **Failure and timeout after startup.** Run one nested Vitest process on a small generated file, with one test that throws and one that exceeds a 300 ms limit. Each starts `main` and
   `pty` servers, writes their server and process PIDs to a file, then fails. One pane has a child that ignores SIGHUP and outlives its shell. The outer test asserts that
   startup was recorded for both, that the output contains the intended error and the timeout message but no cleanup error, and that every PID, socket and directory is gone. The nested file
   does not call `stopTmuxServers()`, so this proves the hook itself works. One nested run covers both cases.
2. **Several servers.** In one fixture, `main` is stopped with SIGSTOP so its `kill-server` hangs, and `pty` is healthy. A `process.kill` spy drops only SIGKILL for the hung PID and passes every
   other call through, including signal 0. `closeServers` must report the hung PID and socket, keep its socket, and still stop `pty`. After the spy is restored in `finally`, a second call
   must succeed. `pty` has by then exited and left its real socket behind, so this also covers an already stopped server. A server in a separate fixture keeps its PID, session and socket throughout.
3. **Interrupted worker.** Use a private base directory, so other runs never see these fixtures. A `sleep` child stands in for the owner.
   While it lives, `reclaimServers(base)` changes nothing. After it is killed, its server, pane and directory go. A second dead-owner directory has a `main` socket that belongs
   to a server without the token. It is checked twice: first suspended with SIGSTOP, so it cannot answer although its command line names the socket, then resumed, so it answers without the token. Both times its PID must
   stay alive, its socket and record must remain, and the problem must be reported. SIGCONT is sent in `finally`. A fixture owned by the current worker also survives. The test stops the mismatched server itself through a deferred callback.
4. In `test/verify-config.test.ts`, extend the existing "test Git isolation" config check with one assertion that `fastConfig` and `systemConfig` load the reclaim file.

These fail before the change because neither the helper nor the config entry exists.

Commands for the implementer:

- `pnpm lint` and `pnpm typecheck`
- `pnpm vitest run --config vitest.config.ts test/tmux.test.ts test/xtermDaemon.test.ts test/verify-config.test.ts`
- `pnpm vitest run --config vitest.system.config.ts test/cli.test.ts`
- `pnpm test:reclaim-tmux`

This issue is about the tests themselves, so this plan also asks for **one wider run**: `pnpm test:fast`, `pnpm test:system` and `pnpm test:e2e` once each, with a temporary `tmux` wrapper first on
`PATH` that logs its arguments and `TMUX`, then runs the real tmux. Any command that starts a server outside a private fixture directory is a missed fixture. Compare tmux processes and the names in the shared
tmux directory before and after: this run must add none, and existing sessions must survive.

Also once, by hand: kill a Vitest worker with SIGKILL while a fixture server is running, and confirm that teardown reclaims it. Record the results in the PR. Do not commit the wrapper.

## Alternatives Rejected

- **Only fix the `finally` blocks.** They run too late on a timeout, which is the confirmed leak.
- **A private `TMUX_TMPDIR` with `-L`.** It falls back to the shared directory when its own is gone. `-S` fails safely.
- **Cleanup in a shared setup file.** It is skipped if a test file's own `afterEach` throws.
- **Match names in the shared tmux directory.** This cannot prove ownership and could hit a concurrent run.
- **A watchdog process per fixture, or signal and exit handlers.** They add processes or shutdown paths that can fail themselves. Teardown, the next run and the direct command cover the same cases.
- **A separate registry of leases.** A second location must be kept consistent. The record lives in the directory it describes.
- **Use the owner's start time to detect PID reuse.** A clock change could make a live owner look dead. Checking only that the PID exists can delay reclaiming but cannot stop a live run.

## Risks and Mitigations

- **Stopping something that is not ours.** Cleanup needs the private directory checks plus a matching token, or an identity recorded after the token matched. A command line is never enough. Anything ambiguous is kept and reported.
- **Clock changes altering a reported start time.** A mismatch stops a signal from being sent, but does not count as exit: the command and socket checks must also show that nothing is left.
- **A server that hangs before it was ever observed.** It cannot be proven, so it is left running and reported rather than stopped. The run fails in teardown, and a person can decide. Each fixture observes its
  server right after starting it, so this window is short.
- **PID reuse or another PID namespace.** Leftovers may stay longer. This is the safe direction.
- **A pane process detached from its server before cleanup starts.** It can no longer be linked to the server. No current fixture does this, and the before-and-after process comparison checks it.
- **Cleanup that takes too long.** The step limits add up to about nine seconds in the usual worst case of one deferred callback, within the 20-second hook limit. Normal cleanup adds a few `ps` calls.
- **Overlapping reclaimers.** Two runs may clean the same dead owner's directory. Every step accepts a process or file that is already gone.
- **Nested Vitest in a test.** It uses only its own temporary directory and config, and its process is stopped in `finally`.

## Conclusion

Each fixture gets a private, recorded socket directory and a cleanup hook before its first server starts. Cleanup stops related processes first, proves that servers and their children have exited, and only then removes
sockets. Directories whose worker is dead are reclaimed by teardown, the next run or a direct command. This fixes the confirmed timeout leak and the visible gaps with two support files and no production change.

## Review Dispositions

### Claude review `06d3d2b790daaf3e32235b341f9ab5eca2f321aa`

- L1, `/tmp` instead of `tmpdir()`: incorporated in Fixture and Interrupted workers.
- L2, stop the CLI child: incorporated in Changes at each site.
- L3, test the `globalSetup` wiring: incorporated as test 4.
- Findings A1 to A4 and C1 to C4 concern the other plans. This design avoids the same problems.

### Codex review `cc96420119d63e9ea459de044818a8c264aa7b6e`

- Claude 1, ownership before recovery: incorporated through the record, token, entry checks and non-recursive removal. Test 3 covers a mismatched live server.
- Claude 2, unknown PIDs and refused connections: incorporated through `observe`, the recorded identities and the positive exit evidence in `closeServers` step 6.
- Claude 3, tests that depend on a later test: incorporated as the nested run in test 1.
- Its Antigravity findings concern that plan. The child that outlives its shell and the real timeout are in test 1 here, and the failed server is the first declared in test 2.

### Antigravity review `a970756517b7b243e374e82ca438bfe8c16afaac`

- Claude 1, CLI child, `gh` and socket filter: incorporated in Changes at each site and `closeServers` step 1.
- Claude 2, daemon shutdown and hook order: incorporated through `defer` and draining in `afterEach` before `roots` removal.
- Claude 3, macOS path length and real paths: incorporated in Fixture.
- Claude 4, direct command, narrow fault injection, independent tests and no `CONTRIBUTING.md` edit: all incorporated.
- Its Codex and Antigravity findings concern those plans. Commands are rejected once cleanup starts, `-S` is used throughout, and the traced run stays.

### Verification round 1, ballots at `d96e159909e6296cb995eae80bda5cd017c514d2`

- [verification-1:codex#1] Incorporated: `closeServers` step 3 no longer accepts a command line as proof. An unresponsive server needs an identity recorded after its token was verified. Test 3 suspends the mismatched server, with SIGCONT in `finally`.
- [verification-1:codex#2] Incorporated: step 2 separates closed, open and unresolved sockets, and step 6 requires positive evidence before anything is unlinked. A hung server that was never observed still accepts a connection, so it counts as open, is reported and keeps its files. Test 3's suspended server has no recorded identity, so it covers this path too.
- Claude's approval noted that a missing directory must not hide a live recorded PID: incorporated after `closeServers` step 7.
- Antigravity approved without changes.

### Required changes

- [ballot:claude#1] Incorporated: Fixture and Interrupted workers use the real path of `/tmp`.
- [ballot:claude#2] Incorporated: `defer`, with isolated callbacks, for the CLI child and the daemon.
- [ballot:claude#3] Incorporated: `lstat` socket check; `gh` stays in `roots`.
- [ballot:claude#4] Incorporated: `observe`, refreshed after each `new-session`.
- [ballot:claude#5] Incorporated: test 1 is self-contained and uses a real Vitest timeout.
- [ballot:claude#6] Incorporated: test 2's spy drops one signal for one PID. The unrelated server has its own fixture.
- [ballot:claude#7] Incorporated with one change: the directory may also hold the record that the other ballots require. Test 3's skipped case uses a mismatched server, the more dangerous case. The mode and entry checks share the same "change nothing and report" path.
- [ballot:claude#8] Incorporated: test 4 and the file list.
- [ballot:codex#1] Incorporated: `/tmp` for creation and discovery; `gh` stays outside.
- [ballot:codex#2] Incorporated: the record, token, and owner, namespace, link and entry checks. Recovery needs a verified token or an identity recorded after verification. Test 3 covers the mismatch, both suspended and responsive.
- [ballot:codex#3] Incorporated: recorded identities are checked independently of sockets and command lines, and silence never counts as exit.
- [ballot:codex#4] Incorporated: callbacks and unfinished commands drain before servers stop and before `roots` removal, with `onTestFinished` as the fallback.
- [ballot:codex#5] Incorporated: test 1.
- [ballot:codex#6] Incorporated: test 2, with the spy restored in `finally`.
- [ballot:antigravity#1] Incorporated: Fixture and Interrupted workers.
- [ballot:antigravity#2] Incorporated: the record with declared names, token and identities, and `closeServers` steps 1 to 3.
- [ballot:antigravity#3] Incorporated: `defer`, the separate `gh` directory and the socket check.
- [ballot:antigravity#4] Incorporated: `stopTmuxServers()` runs first in each file's `afterEach`.
- [ballot:antigravity#5] Incorporated: the direct entry point, the `package.json` script and test 4.
- [ballot:antigravity#6] Incorporated: tests 1 to 3, including the child that outlives its shell. Servers shut down in parallel, so there is no cleanup order to skip; test 2 fails the first declared server.
- [ballot:antigravity#7] Incorporated: the `CONTRIBUTING.md` edit is gone, and both audit tables are in this plan.
