# Issue 335: implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `7c4f8a991cb7b5d5b141dbab0f978ccc12677d91` | 3 | 4 | 2 | 3 | 4 | 4 | 80 | 0 | 80 | none |
| claude | `e697c4c920dbfd0362846210fdaf7a75573bc1c4` | 3 | 4 | 2 | 3 | 3 | 4 | 77.5 | 0 | 77.5 | none |
| antigravity | `7775135e79862e3af61c7f2159c76c2b108ed444` | 0 | 4 | 2 | 1 | 2 | 4 | 41.25 | 0 | 41.25 | Correctness |

- selected-plan from claude: `8f63857a5b58fde0bf04d4ed9a5ee261877f0564`

No implementation includes a check proposal, and the action lists no coordinator
check results for any pin.

### How the evidence was gathered

I read each product diff against the issue baseline
`d25b48856799e95ee6921c501a7a6bc6f83ea1fc`. I then built the three pins in scratch
and ran the same scripts against each, with a private home, tmux server and
onboarded one-agent workspace, a stand-in `gh` and agent, and the real page in a
private headless Chrome. I ran no implementation's own tests.

Limits that apply equally to all three:

- Everything ran on one Mac with tmux 3.7b. Nothing ran on Ubuntu, on tmux 3.4 or
  over a real SSH connection, so the Mac-to-Ubuntu acceptance criterion is
  unconfirmed for every pin.
- I did not exercise pasting, header questions, or reconnecting a dropped tunnel.
  Those I only read.

### What works in all three

- Three overlapping first starts leave one coordinator, and all three callers follow
  it. Hanging up during a first start through `remote-host` also leaves one.
- A second terminal takes over the console. Switching windows on the primary session
  does not move the terminal running `coord N`, which is the first fix the owner
  required.
- Closing the `control` window, `kill -9` of the coordinator, starting inside tmux,
  and `coord detach` all behave as planned. The agent keeps its process, and the
  caller gets exit code 137 after the kill.
- `wipe-issue` and `uninstall` refuse beside a live coordinator and change nothing.
- In the page, the Coord tab is live, accepts keys, survives a reload, moves to a
  second remote page, and shows the stopped state with a resume command.
- After completion the page keeps the report and a working pull request link, also
  after a reload with the session gone, until an explicit detach. This is the second
  fix the owner required. I counted neither fix against scope.
- A pinned Node that nvm lacks is reported by `coord doctor` and stops
  `coord manual` before launch, with the `nvm install` command.

### codex

- codex / Correctness / observed: repro start `coord remote` with a server `coord` that prints a line and then takes 4 seconds | after 2.5 seconds codex had shown nothing, the other two had shown the line
  Finding: src/remote.ts:69-71 must pass on the server's messages as they arrive.
  It collects stderr and prints it only when the server command ends, so a first
  start that prepares clones and installs dependencies looks hung. Separately,
  src/tmux.ts:1453 sends the environment through a tmux script that strips the
  indentation of continuation lines, so a multi-line value reaches the coordinator
  changed. The plan requires it intact. claude has the same second defect.
- codex / Regression / observed: repro `SHELL=/bin/tcsh coord 1` exits 2 with "Cannot host coordinator in coord-1:control (tcsh)"; the baseline runs
  Finding: src/tmux.ts:1437 must accept any idle login shell in the control window.
  Its list leaves out tcsh and csh, so those owners cannot start any issue, and the
  advice to leave the window at an idle shell cannot help them. Separately,
  src/verificationEnvironment.ts:9 throws when `.nvmrc` is a symlink and
  src/doctor.ts:529 does not catch it, so `coord doctor` exits 2 with one line and
  no report. The baseline printed its full report.
- codex / Test quality / observed: test/tmux.test.ts:3037
  Finding: a test of a multi-line value must be able to fail when tmux changes it.
  This value has no indented line, so it passes although an indented value is
  altered. No test starts from another login shell or a symlinked `.nvmrc`. A
  decisive strength is the CLI test that runs the built program on a real, isolated
  tmux server through quit, detach and completion, and resumes between them. It
  exercises the boundary where antigravity fails.
- codex / Simplicity / observed: requirement smallest change that fully solves the issue
  Finding: a strength, not a deduction. It adds about 1,050 lines under `src` and
  `templates`, against about 1,500 for claude and 3,640 for antigravity. The server
  half of `coord remote` reuses the normal `coord N` and `coord manual` paths.

### claude

- claude / Correctness / observed: repro host a process with a multi-line environment value whose second line is indented | the value arrives without the indentation
  Finding: src/tmux.ts:2282 must deliver the caller's environment unchanged, as the
  plan requires. tmux strips leading blanks from continuation lines in the script it
  reads, so an indented multi-line value, such as formatted JSON, reaches the
  coordinator changed.
- claude / Regression / observed: repro `SHELL=/bin/tcsh coord manual` with a healthy agent prints "not confirmed", omits "ready" and exits 1 after 11 seconds; the other two exit 0
  Finding: src/tmux.ts:1210 must not treat a login shell that stays in front of a
  running agent as a launcher that never handed over. The pattern includes tcsh,
  csh and fish, and tcsh does stay in front, so `coord manual` always fails for that
  owner although the agent works. `coord N` still starts, but about 10 seconds later
  and with a false warning. I did not have fish to test.
- claude / Test quality / observed: requirement planned tests for a start inside tmux and for losing the connection during a remote start
  Finding: every case in the approved plan needs a test that would fail without the
  behavior. These two have none, so a regression in either would go unnoticed. Both
  worked in my scripts. No test uses another login shell, so the failure above was
  not caught either.
- claude / Simplicity / observed: src/tmux.ts:2258-2300
  Finding: hosting should do no more than the plan needs. It also reads the tmux
  server's and session's environments and unsets every variable the caller lacks,
  and `src/cli.ts` gains about 460 lines, twice as many as in codex, for the same
  behavior.
- claude / Coverage / observed: repro run the shared scripts for start, join, resume, completion, manual mode and remote-host | every listed requirement was delivered
  Finding: a strength, not a deduction. The failed-launch check reported agents that
  died after 0, 0.6 and 2 seconds with their last output, and Ctrl-C during a remote
  start closed the tunnel and removed the temporary folder. codex did the same.

### antigravity

- antigravity / Correctness / critical: repro stop the coordinator with `q` or `coord detach 1`, then run `coord 1` | it returns at once with exit 1 and the previous run's output; `remote-host` returns exit 143 and no link
  Finding: src/cli.ts:1647-1649 must wait for the coordinator it has just started.
  It reads the log before the new coordinator has replaced it, finds the previous
  run's exit line and reports failure. The new coordinator does start, unannounced.
  Every resume after a clean stop therefore fails the first time, and
  `coord remote` opens no page until it is run again. This is the action that the
  stopped Coord tab tells the owner to take.
  Repair: ignore any log that this run did not open, for example by removing the old
  log before hosting or by relying only on the claim and the pane's exit state, and
  add a test that resumes after a clean stop with a real child process.
- antigravity / Correctness / critical: repro `coord manual` with owner UI none and an agent that dies after 0, 0.6 or 2 seconds | prints "Manual mode ready" and exits 0 each time, without the agent's last output
  Finding: src/cli.ts:2064-2067 must check the adapter that launched the agents. It
  creates a second adapter, which has launched nothing, so it looks once without
  waiting and has no captured output. This is the failure the issue describes, and
  the acceptance criteria say a dead window is never reported as ready. In browser
  mode the same agent was caught, because waiting for the page took long enough.
  Repair: run `confirmLaunch` on the adapter used by `defaultManualUi`, as the
  remote manual path already does, and test it with a launcher that exits after a
  delay.
- antigravity / Regression / observed: repro press Ctrl-C while `coord remote` waits for the server | the SSH master is never told to exit and one temporary folder remains; the other two close and remove both
  Finding: src/remote.ts:379-381 must install the signal handlers before the first
  connection. They are installed only once the tunnel is open, so an earlier Ctrl-C
  skips cleanup and leaves a background SSH connection. The script it replaces
  handled this from the start. Separately, `SHELL=/bin/tcsh coord 1` exits 1 with
  "Pane is dead" where the baseline runs, because src/tmux.ts:2483 gives the login
  shell a wrapper written for POSIX shells. I expect fish to reject it too, but did
  not have fish to test.
- antigravity / Test quality / observed: test/cli.test.ts:3418
  Finding: a test must meet the boundary where the behavior can fail. This stand-in
  runs the hosted coordinator inside the calling process, so it replaces the old log
  before the caller can read it, and the resume-after-detach case expects exit 0 for
  a sequence that really exits 1. The manual case replaces the launch check itself,
  so it cannot see that the wrong adapter is asked. About 2,800 added test lines miss
  both critical failures.
- antigravity / Simplicity / observed: src/coordinatorRunner.ts:237-359
  Finding: one rule should have one implementation. The claim loop is written twice,
  once waiting and once blocking, and `remote-host` repeats the checks and start
  steps of `coord manual` and `coord N` instead of reusing them. The change adds
  about 3,640 lines under `src` and `templates`, roughly 2.4 to 3.5 times the others.
- antigravity / Coverage / observed: repro host a process with an indented multi-line environment value | the value arrives unchanged, unlike in the other two
  Finding: a strength, not a deduction. It is the only one that meets this plan
  requirement. Every issue requirement has code behind it. The two that give wrong
  results are counted once, under Correctness.

### Reuse and scope

All three change only approved paths, delete both remote-view scripts, add the same
two source files, `src/coordinatorRunner.ts` and `src/remote.ts`, add no dependency
or test file, and update the README and both guides. None replaces the run loop,
the prompt or the action workflow.
