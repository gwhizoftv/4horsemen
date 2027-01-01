## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `398f8698a91654e47b929253b96ab75131458cd6` | 4 | 3 | 4 | 3 | 3 | 4 | 88.75 | 0 | 88.75 | none |
| codex | `58ca8e5c8956c2dcb2f750f8fd898ff3ab3d041f` | 3 | 3 | 3 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| antigravity | `f64de5a5b4d97992c31fb186022d517ef307d2bd` | 3 | 3 | 2 | 2 | 2 | 4 | 66.25 | 0 | 66.25 | none |

- selected-plan from claude: `29220c9da487303f0bf5281859a7a0a2032ad41e`

- claude / Correctness / observed: repro own probe with real tmux and a dead owner; the server and pane were stopped and the directory removed, both normally and with a leftover `main.lock`
  Finding: Decisive strength. Cleanup must still work when tmux was interrupted during startup. `test/support/reclaimTmuxServers.ts:20` accepts tmux's own lock file, so the proven server is stopped.
- claude / Coverage / risk: test/tmux.test.ts:4012
  Finding: Behavior added beyond the plan must have a test. The teardown filter that ignores other runs (`test/support/reclaimTmuxServers.ts:229`) and the accepted lock file have none, so a wrong `run` value would silently hide this run's own leftovers.
- claude / Regression / observed: repro two overlapping `reclaimServers` calls on one dead-owner directory at ten offsets; 0 of 10 reported a false failure and no process survived
  Finding: Decisive strength. One run must not fail because another run is cleaning up. Teardown also throws only for directories created by the same Vitest process.
- claude / Test quality / risk: test/tmux.test.ts:4014
  Finding: A test must not remove the socket of a server that survived cleanup. `base` is in `roots`, and `afterEach` deletes it recursively even if `stopTmuxServers` left a survivor, so a broken cleanup would leave that server unreachable. The test still fails in that case.
- claude / Simplicity / risk: test/support/reclaimTmuxServers.ts:110
  Finding: Cleanup should be easy to follow. `closeServers` combines proof, process tracking, reporting and three passes in one 60-line loop, and the record carries an extra `run` field. The helpers total 322 lines, against 253 for codex.
- codex / Correctness / observed: repro own probe with a leftover `main.lock` beside a live, token-matching server; `reclaimServers` returned "Unexpected entry" and both processes stayed alive
  Finding: At `test/support/reclaimTmuxServers.ts:50`, files that tmux itself creates must not block cleanup. If tmux is killed while starting, its lock file can remain, and the fixture's own proven server is then reported but not stopped.
- codex / Coverage / risk: test/tmux.test.ts:3944
  Finding: The tests must cover interrupted startup and overlapping runs, because both share `/tmp`. The three new tests cover throw, timeout, a hung server and a dead worker, but neither of these cases.
- codex / Regression / risk: test/support/reclaimTmuxServers.ts:164
  Finding: A run must fail only for its own leftovers. Teardown throws for any new problem under `/tmp`, so an unprovable server left by a concurrent run, or a record in another branch's format, fails an otherwise passing run. In the overlap probe, normal concurrent cleanup gave 0 false failures of 10.
- codex / Test quality / risk: test/tmux.test.ts:3961
  Finding: A test must wait for a file written by another process. The nested case reads `child-<mode>` without polling, so on a loaded host a slow pane shell causes ENOENT in place of the intended throw or timeout, and the test fails for the wrong reason.
- codex / Test quality / observed: test/tmux.test.ts:4015
  Finding: Strength. The reclaim test removes its base with `rmdirSync`, so it cannot delete the socket of a surviving server. The other two implementations remove theirs recursively.
- codex / Simplicity / observed: test/support/tmuxServers.ts:22
  Finding: Decisive strength. It delivers the planned design in two helpers of 174 and 79 lines, the smallest of the three, and reuses `runTmux`.
- antigravity / Correctness / observed: repro own probe with a leftover `main.lock` beside a live, token-matching server; `reclaimServers` returned "Refusing to clean" and both processes stayed alive
  Finding: At `test/support/reclaimTmuxServers.ts:345`, files that tmux itself creates must not block cleanup. If tmux is killed while starting, its lock file can remain, and the fixture's own proven server is then reported but not stopped.
- antigravity / Coverage / risk: test/tmux.test.ts:4099
  Finding: The tests must cover interrupted startup and overlapping runs, because both share `/tmp`. The three new tests cover throw, timeout, a hung server and a dead worker, but neither of these cases.
- antigravity / Regression / observed: repro two overlapping `reclaimServers` calls on one dead-owner directory at ten offsets; 10 of 10 reported an ENOENT problem although everything was stopped and removed
  Finding: At `test/support/reclaimTmuxServers.ts:636`, a directory that another run has finished removing must count as clean. The error is recorded without checking whether the directory still exists, and teardown at line 653 throws for it, so two runs finishing together can fail a passing suite. Teardown also throws for other runs' unprovable directories.
- antigravity / Test quality / risk: test/tmux.test.ts:4111
  Finding: A test that starts a server must register its cleanup first. The dead worker's server uses `createFixtureDir` directly, with no fixture hook. If an assertion fails before reclaim, line 4185 deletes its socket recursively and leaves the server running, which is the leak this issue is about.
- antigravity / Test quality / risk: test/tmux.test.ts:3991
  Finding: A test's time limit must leave room for setup. The timeout case starts and observes two servers within 300 ms. Timing the main tmux and ps steps alone on a lightly loaded host took 102 to 121 ms, so on a busy host it can time out before writing the record that the outer test needs.
- antigravity / Simplicity / risk: test/support/reclaimTmuxServers.ts:410
  Finding: Test support should be no larger than its job needs. The two helpers total 882 lines, about three times either alternative, with configurable socket names, a second copy of observed identities and separate before and after scans. Every later change has more state to keep consistent.
- antigravity / Scope / observed: test/cli.test.ts:815
  Finding: Strength. Like the other two, it changes only the planned files and nothing in `src/`, and it moves every real tmux test, including the CLI console test and both browser daemon tests, to private sockets.

Limits: the findings come from reading the three worktrees and from my own small probes. I ran none of the implementations' test files for this comparison, and the coordinator listed no recorded results, so suite results are missing for all three pins. The lock-file probe placed the file by hand; that an interrupted tmux leaves one is an inference.
