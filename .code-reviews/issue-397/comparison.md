## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `398f8698a91654e47b929253b96ab75131458cd6` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| codex | `58ca8e5c8956c2dcb2f750f8fd898ff3ab3d041f` | 3 | 3 | 3 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| antigravity | `f64de5a5b4d97992c31fb186022d517ef307d2bd` | 2 | 4 | 3 | 2 | 3 | 4 | 68.75 | 0 | 68.75 | none |

- selected-plan from claude: `29220c9da487303f0bf5281859a7a0a2032ad41e`

All three use the nine planned product files. They share the existing runTmux runner, owner and clipboard PTY fixtures, both daemon families and CLI sentinel test. Each moves the shell shim to absolute -S paths, drains producers before ordinary roots cleanup, and adds the direct reclaim command and fast/system global setup with a configuration assertion. Two support modules separate Vitest hooks from standalone recovery. All three extend the existing test files with focused real-process scenarios and leave production code and dependencies alone.

- claude / Correctness / risk: test/tmux.test.ts:4014
  Finding: Recovery tests must retain sockets on unconfirmed exit. The isolated reclaim base goes into roots. If the foreign server's deferred kill fails, stop suppresses the cleanup error until onTestFinished, so the recursive deletion at line 222 removes the live socket and record before that error surfaces.
- claude / Test quality / risk: test/tmux.test.ts:3934
  Finding: The process assertion must distinguish a running survivor from a zombie. Signal zero succeeds for an exited child awaiting reaping, so the nested failure and timeout checks can reject successful shutdown on a host with delayed reaping.
- claude / Coverage / observed: test/support/reclaimTmuxServers.ts:128
  Finding: Cleanup retains previously verified generations, tracks descendants before shutdown and checks them again independently of socket replies. This covers a hung recorded server and a child that outlives its parent.
- claude / Regression / observed: test/support/reclaimTmuxServers.ts:229
  Finding: Teardown attributes unresolved directories to the initiating Vitest process, avoiding a failure caused by a concurrent run's abandoned fixture.
- codex / Correctness / risk: test/support/reclaimTmuxServers.ts:89
  Finding: A replacement endpoint must be preserved while the original verified process is still accounted for. If the original socket is unlinked and a foreign server binds there, a token mismatch skips the saved identity lookup entirely. Cleanup reports the stranger while leaving the original live PID unreported.
- codex / Coverage / risk: test/support/tmuxServers.ts:33
  Finding: CLI startup must establish a verified server identity. Unlike the other two CLI fixtures, observe silently returns when identify finds no PID and test/cli.test.ts:825 proceeds without checking. A transient query timeout can leave the entire sentinel run without a saved identity for later recovery if the server hangs.
- codex / Regression / risk: test/support/reclaimTmuxServers.ts:164
  Finding: Concurrent runs should be independent. Comparing complete diagnostic strings makes a changing message for the same pre-existing unresolved directory a new teardown failure, even if this run owned no server there.
- codex / Test quality / risk: test/tmux.test.ts:3961
  Finding: The nested regression must establish that the HUP-resistant child started before testing teardown. Starting the second server does not synchronize the first pane's PID file write. A delayed shell can cause ENOENT instead of the intended exception or timeout.
- codex / Simplicity / observed: test/support/tmuxServers.ts:72
  Finding: The same disposal promise serves explicit stop, file cleanup and the final hook, with a single place to raise collected failures. The reclaim test also uses nonrecursive base removal at test/tmux.test.ts:4015.
- antigravity / Correctness / risk: test/tmux.test.ts:4116
  Finding: Every real launch needs guaranteed cleanup before the first fallible operation. The simulated dead worker's server has no registered fallback. A failure observing it at line 4117 jumps to the finally block at line 4179, which stops only the live fixture and recursively deletes the whole base. The dead server can keep running without its socket or record. The mismatched server also starts before registration, and its cleanup removes the directory without verifying exit.
- antigravity / Regression / risk: test/support/reclaimTmuxServers.ts:652
  Finding: A concurrent run must not make this suite fail. A newly abandoned, unresolved directory from a different worker pool appears in finalProblems but not initialKeys and fails this run even if every local fixture exited.
- antigravity / Test quality / risk: test/tmux.test.ts:3969
  Finding: The nested child must ignore SIGHUP to exercise descendant cleanup. After both template expansions, the outer shell consumes the empty double quotes inside its double-quoted command. A small /bin/sh printf check of that argument produced “trap  HUP” with no empty action. The child can die from ordinary hangup and the test can pass with descendant cleanup disabled.
- antigravity / Simplicity / observed: test/support/reclaimTmuxServers.ts:76
  Finding: The fixed main and pty fixtures use a general socket-name API with separate creation, parsing and declaration checks. This adds validation paths for arbitrary layouts that none of the migrated fixtures needs.
- antigravity / Coverage / observed: test/support/reclaimTmuxServers.ts:526
  Finding: The final scan checks recorded process identities, socket state and command evidence separately. Unresolved ownership retains the directory and the error includes failed shutdown diagnostics.

The action supplies no coordinator check results for these pins. Ratings reflect source and test inspection. No implementation test file or suite was run for this comparison.
