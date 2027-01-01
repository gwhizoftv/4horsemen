# Plan review: issue #397

Plans reviewed:

- claude `414a227287629fe61aa57f431d3f626cc165d7f6` (my own, held to the same questions)
- codex `5307b4d68fa7a85b84160c584312d23a4347c702`
- antigravity `182d80554c9eae51a1b5bea992860a251c7c062a`

"Confirmed" means I ran a small probe outside the repository for this review. "By reading" means I did not.
No test suites were run.

## Findings

### Antigravity

**A1 (blocking). Private `TMUX_TMPDIR` with `-L` names such as `main` and `pty`.**
Rule: once a fixture is cleaned up, nothing it started may reach the shared tmux directory.
Failure: when a test times out, its body keeps running after `afterEach` has removed `tmuxTmpDir`. If `TMUX_TMPDIR` is missing,
tmux uses `/tmp/tmux-<uid>` instead. Confirmed: a `new-session` with a removed `TMUX_TMPDIR` created a server in `/tmp/tmux-1000/`.
The late server is outside the lease and is never reclaimed. Because the names are generic, two late bodies, possibly from
different runs, can share one server, and a late `kill-server` can stop the other's. The plan does not say that runners refuse
commands after cleanup, and the `bin/tmux` wrapper could not refuse them anyway.
Correction: use absolute `-S` paths everywhere, including the wrapper, and reject runner calls once cleanup starts.

**A2 (blocking). The cleanup `afterEach` is registered in `test/support/yieldEventLoop.ts`.**
Rule: server cleanup must run even if another cleanup step fails.
Failure: Vitest runs `afterEach` hooks in reverse order, so a setup file's hook runs last, after the test file's own hook
that deletes `roots`. Confirmed: when the file's hook throws, the setup file's hook does not run at all. On a timeout, panes and log recorders
are still writing under `roots`, so the recursive delete can fail with `ENOTEMPTY`. Tmux cleanup is then skipped in the
case it was added for. Even without an error, files are deleted under live servers.
Correction: register cleanup per fixture with `onTestFinished`, which I confirmed still runs after a throwing `afterEach`. This also avoids
loading `src/tmux.ts` in every test file and leaves `yieldEventLoop.ts` unchanged.

**A3 (should change). Lease registry, tokens, signal and exit handlers, and a `package.json` command.**
Rule: make the smallest change that meets the issue, and justify each mechanism.
Failure: reclaiming works from `globalSetup` and needs only a private directory that names its owner. The plan adds a second
directory of JSON leases that must stay consistent with the first, a token inside each server, synchronous copies of the shutdown code, and
process-wide signal handlers. Each is another state to get wrong: for example, the private directory is allocated before its lease is written,
so a worker killed between the two leaves a directory that nothing knows about. The signal and exit handlers cover cases that `globalSetup` teardown and the next run already cover.
Correction: keep the owner record in or on the private directory, and drop the registry, handlers and extra command.

**A4 (should change). Only pane PIDs are checked.**
Rule: all pane processes must exit, and survivors must be reported.
Failure: an interactive shell puts background jobs in their own process groups. Signalling the pane's group misses a job that ignores SIGHUP,
and no check looks for it, so cleanup reports success. The error also names only surviving servers.
Correction: record each server's descendants before shutdown and check all of them.

Strengths: the most complete audit table of the three, a correct explanation of why deleting the socket through `roots` is unsafe,
and explicit handling of the CLI child process.

### Codex

**C1 (blocking). The only new file is `test/support/tmuxFixture.mjs`, in plain JavaScript.**
Rule: the files must pass `pnpm typecheck` and `pnpm lint`.
Failure: confirmed with this repository's strict TypeScript options: importing an `.mjs` file from a `.ts` test fails with TS7016, because it has no
declaration file. Confirmed with this repository's ESLint config: `process` and `setTimeout` in an `.mjs` file fail `no-undef`. The file map includes neither a
declaration file nor a config change, so an implementer following it must ask for an amendment.
Correction: write it in TypeScript. Node 26, which this repository requires, can run a `.ts` file directly if it uses only erasable
syntax and imports no local `.js` path that exists only as `.ts`.

**C2 (should change). A detached watchdog process for every fixture, with "No global registry or scanning".**
Rule: leftovers must be recoverable when the worker cannot clean up, and the fix should not add processes that can leak.
Failure: if the worker and watchdog are both killed, for example when a container or whole process tree is killed, nothing ever looks for the server again, so the leak
is permanent. The plan also adds a detached process, a readiness step and an acknowledgement step to every real-tmux test. Each can hang or fail in tests
that pass today.
Correction: record the owner PID on the private directory and reclaim dead owners in `globalSetup` and its teardown. I confirmed earlier that teardown runs
after a worker is killed with SIGKILL.

**C3 (should change). Test 1 throws "inside the protected scope".**
Rule: the regression test must cover the path that leaks.
Failure: the confirmed leak is a timeout. The hook runs while the body is still waiting, and `finally` comes too late. A throw inside
`try/finally` passes even if the hook is missing or in the wrong order, so the test would not catch a return of this leak.
Correction: add one case that exceeds a short timeout, then check the processes from a later test.

**C4 (minor). The audit is described but not recorded.**
Rule: the issue asks for each creation path and how it is cleaned up.
Failure: the plan names most paths in prose but gives no mapping from path to old and new cleanup, so reviewers cannot see whether one was missed.
Correction: include the table in the plan, or require it as a named PR section.

Strengths: absolute `-S` paths under a short `/tmp` directory, no new commands after teardown begins, cleanup ordered before `roots` removal, and stopping the CLI child first.

### Claude (my own plan)

**L1 (should change). Private directories go in `tmpdir()`, and `reclaimServers()` scans only `tmpdir()`.**
Rule: a later run must be able to find what an interrupted run left.
Failure: `tmpdir()` follows `TMPDIR`. This repository's Copilot launcher sets `TMPDIR` to `<clone>/.coord/tmp` on macOS
(`scripts/lib/launcher.sh:753`). A run killed there leaves servers that a run with another `TMPDIR` never finds.
A deep clone path can also exceed the macOS socket limit, which my length estimate ignored.
Correction: use `/tmp` directly, as both peers do for the socket directory. Antigravity's registry has the same problem, because it also uses `tmpdir()`.

**L2 (should change). The CLI test keeps its spawned `coord` child as it is.**
Rule: cleanup must stop whatever can still start or use a server.
Failure: on a timeout or a failed assertion, the child started at `test/cli.test.ts:825` is not stopped. It normally exits when its server does,
but the plan neither ensures nor checks that, so a `coord` process could outlive the test.
Correction: stop and await the child before server cleanup, as both peers propose.

**L3 (minor). No automated test covers the `globalSetup` wiring.**
Rule: the interrupted-worker criterion depends on that wiring.
Failure: if a config line is later removed, test 3 still passes because it calls `reclaimServers()` directly. The only check is a one-time manual one.
Correction: extend the existing setup-file assertion in `test/verify-config.test.ts`, if the file map is widened to include it. Antigravity's plan has the same gap.

Strengths: covers the timeout path in a regression test, tracks whole process trees, and asks for one traced full run to confirm the audit.

### Scope and reuse

All three leave `src/` unchanged, reuse `runTmux` and the existing fixtures, extend `test/tmux.test.ts`, and add three focused groups of tests.
Claude adds two small files, each justified. Codex adds one, which cannot pass the checks as specified. Antigravity adds two
justified files, but with considerably more machinery than the issue needs.

## Conclusion

Antigravity needs A1 and A2 fixed: as written, a timed-out test can still leak a server, this time into the shared directory. Codex needs C1 fixed before it can
pass typecheck and lint, and C2 and C3 should change. My own plan has no blocking finding, but should adopt L1 and L2 from its peers.

The strongest combined design uses absolute `-S` paths in a private directory under `/tmp`, per-fixture `onTestFinished` cleanup, process-tree checks, and owner-based
reclaiming in `globalSetup`, with Antigravity's audit detail and both peers' handling of the CLI child.
