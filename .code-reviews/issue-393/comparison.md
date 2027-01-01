# Issue 393 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `8c32e0d074ea15c171181f1f543553ea09d882d4` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| antigravity | `37cfeec0ac72c1b0918871f2fe58ff4c88dea40a` | 3 | 4 | 4 | 3 | 3 | 4 | 85 | 0 | 85 | none |
| codex | `f1ba0643a234a8195e048f3b137eae21c5d0c24e` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |

Context:

- selected-plan from claude: `44de1d0157a5ef91596944493dd493a13971e9f5`

No pin has a check proposal or a recorded coordinator check result, so check results
are missing, not passed. The claude row is my own work.

### How I compared them

I read each change against the baseline and ran none of the test files. I built each
pin in a scratch copy and ran the same checks of my own against all three:

- **Server, 18 scenarios.** The real `remote-watch` process, a private tmux server,
  saved state, and claims held by live processes. Covered: paused, detached, reopened
  with a live coordinator, tmux permission error, cleanup that is running and then
  stalls, an old failure during a retry, another workspace claim, failed publication,
  abandoned, replaced, wiped, unreadable state, manual detach, and a desktop that
  disappears before or at the outcome.
- **Desktop, 13 scenarios.** The real `coord remote` with a fake `ssh`. Covered: an
  older server, a finished run, a watch that fails twice on a healthy connection, a run
  that ends during a drop, an outcome sent just before a drop, a silent watch, Ctrl-C
  before and during the final wait, an invalid outcome, the fallback shell, startup
  noise, and three million empty lines.
- **Reports.** `renderIssueReport` for 192 combinations of publication state and policy.

Every pin returned the right exit code in all 31 scenarios, and left no SSH process or
socket folder. My fake `ssh` was wrong in one drop scenario at first, so I corrected it
and reran that scenario for all three. The reports are byte-identical to the baseline for all three. The
differences below are small, and none is critical.

### Notes

- claude / Correctness / observed: src/remote.ts:235
  Finding: An outcome that has already arrived should be reported without depending on
  the lost connection. When the connection check fails just after the outcome arrives,
  this version keeps the outcome but first prints "Lost the connection" and tries to
  reconnect. With an unreachable host it exited after 9.2 s, against 6.2 s for
  antigravity and 3.2 s for codex. A real connection attempt can add up to 10 s. The
  code and text are still right, and the window is short.
- claude / Correctness / observed: src/tmux.ts:47
  Finding: A partial session list must not prove that a session closed. Timed commands
  keep only the last 32 KiB of output. A list cut exactly between two rows is read as
  "gone". It takes hundreds of tmux sessions, and a live claim on the issue still keeps
  the watch open.
- claude / Test quality / risk: test/remoteView.test.ts:40
  Finding: The tests should fail if a failed watch is not restarted while the connection
  is healthy. The fake connection check always fails, although the plan asks for one that
  can succeed. Removing `follow()` from the healthy branch at src/remote.ts:229 should go
  unnoticed. My own scenario shows that the branch works today.
- claude / Test quality / observed: test/cli.test.ts:4440
  Finding: Strength. The lost-desktop case sends the asynchronous stdout error that Node
  really produces, and the same helper covers the last line of both server commands.
- claude / Simplicity / observed: src/remote.ts:98
  Finding: Strength. The watch is a mode of the existing `ssh` helper, and one short
  function decides every ending. It adds about 280 source lines, the fewest of the three.
- antigravity / Correctness / observed: src/issueReport.ts:240
  Finding: The closing text and the exit code must agree. A completed run with a failed
  publication returns code 3, but its first line is "Issue 393: Complete". The error
  appears only further down. The plan calls this state a guard that the run loop does not
  reach today.
- antigravity / Correctness / observed: src/tmux.ts:56
  Finding: The same gap as in claude's version: a list cut exactly between two rows is
  read as "gone".
- antigravity / Test quality / risk: test/cli.test.ts:4700
  Finding: The tests should fail if a watch outlives its desktop. This case throws from
  the output function, but Node reports a lost pipe through the stdout error event. If the
  listener stopped ending the loop, the test should still pass while watches collect on
  the server. The late error is also never sent to `remote-host`. My real-pipe scenarios
  pass today.
- antigravity / Test quality / risk: test/remoteView.test.ts:43
  Finding: The same untested retry on a healthy connection. The fake has a
  `HEALTHY_CHECK` switch, but no test sets it. The Ctrl-C case also skips its process check
  when no watch started, because of the condition at line 193.
- antigravity / Simplicity / observed: src/remote.ts:126
  Finding: The plan asks for a watch mode in the existing `ssh` helper. `sshWatch` repeats
  its spawn, timer, kill and close handling instead. `src/cli.ts:1290` also checks the run
  word by hand, although the repository already uses zod for this. It adds about 450
  source lines and 470 test lines, against about 310 and 230 for codex, for the same
  behavior.
- codex / Correctness / observed: src/tmux.ts:1151
  Finding: Strength. It rejects a tmux list that reaches the 32 KiB limit, so a cut list is
  never read as a closed session. The other two pins miss this.
- codex / Correctness / observed: src/remote.ts:250
  Finding: Strength. An outcome received just before a drop is reported at once, without a
  reconnect attempt: 3.2 s in my scenario.
- codex / Regression / risk: src/remote.ts:27
  Finding: Desktop and server versions can differ, so a desktop should tolerate additions
  it does not know. The outcome format is strict. When I added one field, this desktop
  never saw the end and stayed open, while the other two exited with code 3. No current
  server sends an extra field, so I made no deduction.
- codex / Test quality / risk: test/cli.test.ts:4521
  Finding: As in antigravity's tests, the lost-desktop case throws from the output
  function instead of sending the stdout error event, so a listener that no longer ends
  the loop should go unnoticed. Retry on a healthy connection is untested too: the second
  watch returns its outcome before the next connection check.
- codex / Test quality / observed: test/cli.test.ts:4384
  Finding: Strength. It sends the late stdout error to `remote-host` as well as
  `remote-watch`, and checks that both remove their listeners.

### Requirements and scope

All three meet every acceptance criterion in the issue: the command exits by itself for
issues and manual mode, ends with the outcome and pull request link, uses distinct exit
codes, cleans up, reports a run that ended during a drop, keeps today's behavior with an
older server, and documents all of this.

All three change exactly the 11 approved product files and add no new product files or
dependencies. They share the same design: a claim order fixed in `records`, the run and
session bound when the page is registered, and two full checks before reporting an end.
