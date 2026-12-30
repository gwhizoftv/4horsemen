## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `68234bcd82c5cc35091ed4ca866bf000c39f928e` | 3 | 4 | 4 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| codex | `888c97b5d00c789a8fdd2b0bd7835ed1c1dd4b22` | 4 | 4 | 4 | 3 | 3 | 4 | 93.75 | 0 | 93.75 | none |
| antigravity | `270b44062da2b778014a8fa6f377b01363a5cc7c` | 3 | 4 | 4 | 4 | 2 | 4 | 86.25 | 0 | 86.25 | none |
| grok | `e8366666ed989b71a27b967508d0ab1961c40d2f` | 2 | 4 | 3 | 3 | 4 | 4 | 75 | 0 | 75 | none |

- selected-plan from codex: `37a1d3915805a56f575299c6c1ef7759a913b149`

All four pins carry the actual viewer result from fresh startup and restoration, restrict browser handoff to interactive local xterm, and keep the selected logs open across rejoin. They retain the hosted coordinator, remote link path and existing claim lifecycle. Each stays within the same seven approved product, test and documentation files. All reuse the existing CLI and runner fixtures without new dependencies or test entry points. The operator guides cover shell return, console fallback and redirection.

The action supplies no recorded check results for these pins. The ratings reflect code and test inspection. No implementation suites were run for this comparison.

- claude / Correctness / risk: src/coordinatorRunner.ts:419
  Finding: A live browser rejoin must preserve unrelated restoration errors even after completion. With no outstanding hooks, completing() short-circuits the error check before completedConflict examines the error. A disk write failure coinciding with completion can disappear behind a successful teardown. The disk-full case at test/cli.test.ts:1263 specifically installs a pending hook, which prevents that shortcut.
- claude / Test quality / observed: test/cli.test.ts:1247
  Finding: Loss of ownership can precede the exit trailer. The released case separates those events while the process stays alive, alongside exit and replacement cases. This exercises the ownership guard independently of process liveness. The shared localBrowser fixture also tests both stopped and joined fallback.
- codex / Correctness / observed: src/coordinatorRunner.ts:406
  Finding: A live restore must distinguish a completion conflict from other errors. The catch drains again after the asynchronous liveness check, checks linkage and ownership, and requires both StateConflictError and saved completion before suppressing a live owner's error. The decision at line 426 also gates fallback attachment on successful restoration and current ownership.
- codex / Test quality / observed: test/cli.test.ts:1187
  Finding: The ownership check needs a case where the original process and logs remain live after the claim is released. The browser row passes a record with a mismatched command and finishes the old log before replacing it. Removing the ownership check still passes that case because the trailer already prevents handoff. The fresh default-effects test and zero-count numeric reuse case do exercise their respective real decision boundaries.
- codex / Simplicity / observed: test/cli.test.ts:542
  Finding: Each scenario should make its setup and expected result easy to trace. The single 17-mode test distributes which runs are hosted, which schedule a trailer and which expect success across separate string lists. Adding a streaming case requires synchronizing those lists or the fixture can wait indefinitely for a missing trailer.
- antigravity / Correctness / risk: src/coordinatorRunner.ts:450
  Finding: A live unrelated restore error must remain visible. The unconditional completing() alternative accepts any error once the saved issue has completed without remaining hooks. A failed repair can therefore return the successful coordinator code instead of reporting the repair failure.
- antigravity / Simplicity / observed: src/coordinatorRunner.ts:422
  Finding: Browser fallback should reuse the existing attachment and exit handling. Separate branches repeat the attach catch, drain, tail, rejoin hint and signal setup at lines 473–487. A change to ordinary attachment diagnostics at lines 425–438 would leave browser fallback with different diagnostics unless repeated.
- antigravity / Test quality / observed: test/cli.test.ts:4420
  Finding: The continuation cases isolate saved, configured and explicit xterm selection, including reuse with zero new views. The separate runner test at test/runLoop.runner.test.ts:522 checks that the browser result retains the viewer discriminator.
- grok / Correctness / risk: src/coordinatorRunner.ts:449
  Finding: Losing the selected claim during restore must prevent both fallback attachment and a live success hint. When owned() fails at line 440 with an attach callback available, attached remains true. A released owner with a live PID and linked log can reach attach and then the still-running return at line 458 before its delayed exit 7. Even if the terminal guard declines attachment, that return can lose the exit code.
- grok / Regression / risk: src/cli.ts:1647
  Finding: Redirected and non-browser callers must keep their existing log access during teardown. The extra currentState() call runs before opening the logs even for redirected output. If the issue becomes abandoned between the initial read and this call, the identity guard throws and the caller loses the selected run's final output and status.
- grok / Test quality / observed: test/runLoop.runner.test.ts:535
  Finding: The unlisted case must establish that an indeterminate client listing returns failed. Comparing status to opened?.status accepts any non-null result with the same logging, including a mistaken opened result. The successful restore assertion at line 117 also omits the xterm viewer, so dropping that discriminator can escape the runner tests.
- grok / Coverage / observed: test/cli.test.ts:4614
  Finding: The replacement case exercises the numeric CLI with a real claim and two log generations. It distinguishes the old exit 7 and diagnostic from the successor's zero result and rejects an erroneous handoff or attachment.
