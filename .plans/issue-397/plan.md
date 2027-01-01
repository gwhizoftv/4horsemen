# Plan: tests own, stop and verify every tmux server they start (#397)

## Cause

One leak path is now confirmed. On this Linux host, two servers from
`test/cli.test.ts` ("hosts a paused run on an isolated tmux server") were still
running while their `/tmp/coord-console-*` directories were gone. That test puts
the socket directory in `roots`. When the test times out, Vitest runs `afterEach`
while the body is still waiting. `afterEach` deletes the socket, so the body's
later `tmux kill-server` cannot connect, and its exit code is ignored.

So two rules drive the design: cleanup must run from a Vitest hook, not only from
the body's `finally`, and a socket must never be deleted before its server has exited.

Checked while planning with real tmux 3.6 and Vitest 4.1.12, using throwaway files outside the repository:

- `onTestFinished` runs after a failure, `ctx.skip()` and a timeout, and after a
  throwing `afterEach`. An error it throws fails the test and is reported beside the original error.
- `globalSetup` teardown runs after a worker is killed with SIGKILL. An error there makes the run exit 1.
- `kill-server` returns 0 but leaves a pane that ignores SIGHUP running.
- A server started only through `TMUX=<socket>,1,0` has no socket path in its command line.
- With a missing `TMUX_TMPDIR`, `tmux -L` silently uses the shared `/tmp/tmux-<uid>`. With a missing parent directory, `tmux -S` starts nothing.

## Exact File List to be changed or deleted

- `test/tmux.test.ts`: move its six real-server fixtures to the helper and add the regression tests.
- `test/xtermDaemon.test.ts`: move its two real-server fixtures to the helper.
- `test/cli.test.ts`: move the isolated-server test to the helper.
- `vitest.config.ts`, `vitest.system.config.ts`: add the helper's `globalSetup` file.
- `CONTRIBUTING.md`: one sentence telling new tests to start tmux through the helper.

Nothing is deleted and nothing in `src/` changes. `vitest.e2e.config.ts` stays as it is, because
`test/integration.test.ts` only uses an injected runner.

### Audit: where real servers start today

| Creation path | Servers | Cleanup today | After |
| --- | --- | --- | --- |
| `tmux.test.ts` owner text, review token and process replacement tests | one `-L` server each | `finally`, result ignored | helper |
| `tmux.test.ts` `realOwnerViews` (all its callers) | main and `-pty`; also the `tmux` wrapper in `slowShellTabs` and `-S` clients in generated scripts | `stop()`, results ignored; a throw on the first skips the second | helper |
| `tmux.test.ts` cleared startup output test | one `-L` server | `finally`, result ignored | helper |
| `tmux.test.ts` clipboard drag test | main and `-pty` | two calls in sequence, results ignored | helper |
| `xtermDaemon.test.ts` "preserves the original panes" | one `-L` server; node-pty clients | `serve()` runs before `try` | helper |
| `xtermDaemon.test.ts` "retires a missing primary" | one `-L` server | `serve()` runs before `try` | helper |
| `cli.test.ts` "hosts a paused run" | one `-S` server; CLI children reach it through `TMUX` | `finally`, after `afterEach` may have deleted the socket | helper |

By reading, the other tests that mention tmux use injected runners, stubbed methods, fake binaries,
or production code that does nothing under `VITEST`. The traced run under Tests must confirm this,
and the final table goes in the PR.

### Changes at each site

- Replace each `-L <name>` runner with `servers.runner("main", env)` or `servers.runner("pty", env)`.
  Keep each fixture's current environment (`LC_ALL`, removed `TMUX`, and so on) and its argument rewriting.
- `slowShellTabs` takes a socket path and its wrapper uses `-S '<path>'`.
- Keep the existing `finally` blocks for ordering, but call `await servers.stop()` in place of `kill-server`.
  This avoids re-indenting long tests. The xterm tests still stop their daemon first.
- The xterm `serve()` calls can stay where they are: the cleanup hook is registered before tmux starts.
- In the CLI test, the socket and the fake `gh` live in `servers.dir`, which is **not** added to `roots`.
  Its synchronous `tmux()` function stays.

## Exact file list to be created

- `test/support/tmuxServers.ts`: the helper below. Three test files need it, so it cannot live in one of them.
- `test/support/reclaimTmuxServers.ts`: the `globalSetup` entry point. It is separate because
  Vitest loads it in the main process, where test hooks such as `onTestFinished` must not be used.
  It holds `closeServers` and `reclaimServers`, and `tmuxServers.ts` imports them.

### Ownership

`tmuxServers(owner = process.pid)` creates a private directory,
`<tmpdir>/coord-tmux-<pid namespace>-<owner pid>-XXXXXX`, and immediately registers
`onTestFinished(close, 20_000)`. No server can start before both exist. Every socket is a
`-S` path directly inside the directory. It returns:

- `dir`, for tests that need a path;
- `runner(name, env)`, a `TmuxRunner` that rejects once cleanup has started, so a timed-out body cannot start another server;
- `stop()`, which shares one cleanup promise with the hook and does not throw. The hook reports
  any failure, so a cleanup error never replaces the test's own assertion error.

The directory name is the whole ownership record. The PID namespace is the number in
`/proc/self/ns/pid`, or `0` where that does not exist (macOS). Agent sandboxes can share `/tmp`
but have their own PIDs, and without this part a live run in a sandbox would look dead.

### `closeServers(dir)`

1. Find servers. Match `ps` rows that are tmux processes whose command names a socket in `dir`.
   For each socket with no match, ask it for `#{pid}` with a one-second limit. A refused connection means already stopped.
2. From one `ps` snapshot, record each server and all its descendants by PID and start time.
   This covers panes, their children and the log recorders.
3. Run `kill-server` on every socket in parallel, each with a one-second limit. One failure does not affect the others.
4. Wait up to one second for the recorded processes to exit. Send SIGKILL to those that remain,
   after checking PID and start time again, and wait up to one more second.
5. Scan again. If nothing is found, remove `dir`. Otherwise repeat once, which also catches a server that was still starting.
6. If a server or recorded process is still alive, or a socket neither refuses nor gives a PID, keep `dir`
   and throw an error that lists every survivor's PID (or "unknown") and socket.

A missing `dir` counts as already clean. An unavailable `ps` is an error, never proof of exit.

### Interrupted workers

`reclaimServers()` looks in `tmpdir()` only for directories with the exact name pattern. It acts on one only if it is
a real directory (not a link), belongs to this user, carries this PID namespace, and its owner PID does not exist
(`ESRCH`). It then calls `closeServers`. Any doubt means it is skipped.

The `globalSetup` function runs this at the start, which recovers from a whole run being killed, and again in
teardown, which recovers from a worker killed during this run. At the start, a failure is a warning, so an old leftover
cannot block testing. In teardown it throws and fails the run.

## Reuse and Scope

- Reuse `runTmux` and `TmuxRunner` from `src/tmux.ts`, including its `AbortSignal` argument for the time limits.
- Reuse the existing `realOwnerViews`, `slowShellTabs`, `roots` and `ensureBuilt` fixtures, and the `globalSetup` and
  `onTestFinished` features of Vitest. No new dependency.
- `processIdentity` in `src/postComplete.ts` is private and runs `ps` once per PID. The helper needs the whole process tree
  in one snapshot, so it does not export or reuse that function.
- Test bodies, assertions and production behaviour do not change. I reviewed the loops in the tests being moved: each covers
  a distinct agent, mode or wait, so their counts stay.
- Cleaning up servers and socket files left by older versions is out of scope: nothing proves who owns them. #394 covers real runs.

## Tests

Add one `describe.skipIf(!tmuxInstalled)` block to `test/tmux.test.ts`, using real tmux because process and socket
lifetime is the behaviour under test. No Git repositories or clones are needed.

1. **Failure after startup.** Two `it.fails` rows, one that throws and one that exceeds a short timeout. Each starts a main
   server, whose pane ignores SIGHUP, and a `pty` server. A following test asserts that all server and pane PIDs are
   dead and both directories are gone. The timeout row covers the confirmed leak.
2. **Several servers.** In one fixture: a server stopped with SIGSTOP so `kill-server` hangs, a healthy one, and one that has already
   exited and left its socket. With `process.kill` mocked to do nothing, cleanup must reject with the hung server's PID and socket
   while the healthy server is gone. With the mock restored, a second cleanup must succeed and remove the directory.
   A server in a separate fixture must keep its PID and session throughout.
3. **Interrupted worker.** A `sleep` child stands in for the worker and owns a fixture. `reclaimServers()` leaves the fixture alone while
   the child lives. After the child is killed, it stops the server and pane and removes the directory, while
   the current worker's server survives.

These fail before the change because the helper does not exist. The timeout row also fails if cleanup moves back into `finally`.

Commands for the implementer:

- `pnpm lint` and `pnpm typecheck`
- `pnpm vitest run --config vitest.config.ts test/tmux.test.ts test/xtermDaemon.test.ts`
- `pnpm vitest run --config vitest.system.config.ts test/cli.test.ts`

This issue is about the tests themselves, so this plan also asks for **one wider run**: `pnpm test:fast`, `pnpm test:system`
and `pnpm test:e2e` once each, with a temporary `tmux` wrapper first on `PATH` that logs its arguments and `TMUX`, then runs the
real tmux. Use the log to complete the audit table. Any server-starting command outside a `coord-tmux-*` directory is a missed
fixture. Compare tmux processes and the names in the shared tmux directory before and after: this run must add none,
and existing sessions must survive.

Also once, by hand: kill a Vitest worker with SIGKILL while a fixture server is running, and confirm that teardown reclaims it.
Record the results in the PR. Do not commit the wrapper.

## Alternatives Rejected

- **Only fix the `finally` blocks.** They run too late on a timeout, which is the confirmed leak.
- **A private `TMUX_TMPDIR` with `-L`.** If the directory is gone, tmux falls back to the shared directory. `-S` fails safely.
- **Put the socket directory in `roots`.** That deletes sockets before their servers exit.
- **Match names in the shared tmux directory.** This cannot prove ownership and could hit a concurrent run.
- **A watchdog process per fixture.** It adds another process that can leak. Setup and teardown cover the same case.
- **Store the owner's start time to detect PID reuse.** Clock changes can alter the reported time and make a live owner
  look dead. Checking only that the PID exists can delay reclaiming, but cannot stop a live run.

## Risks and Mitigations

- **Stopping something that is not ours.** Only sockets inside a private, randomly named directory are used, and SIGKILL goes only to
  recorded processes whose PID and start time still match.
- **PID reuse or a different PID namespace.** Leftovers may stay until a later run. This is the safe direction.
- **A pane process detached from its server before cleanup.** Once it has another parent it cannot be found. No current fixture does this;
  the before-and-after process comparison checks it.
- **Long socket paths on macOS (limit about 104 bytes).** With the usual macOS temporary directory the longest path is about 85 bytes. A longer
  one makes tmux fail visibly.
- **Slower tests.** Normal cleanup adds a few `ps` calls. Only a hung server reaches the time limits, about six seconds in
  the worst case, which is inside the hook's 20-second limit.
- **Overlapping reclaimers.** Two runs may clean the same dead owner's directory. Each step accepts a process or file that is already gone.

## Conclusion

Give each fixture a private socket directory and a cleanup hook before its first server starts, verify process exit before
removing sockets, and reclaim directories whose worker is dead. This fixes the confirmed timeout leak and the
visible cleanup gaps with two small support files and no production change.
