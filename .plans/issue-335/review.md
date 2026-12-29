# Issue 335: review of the three plans

Reviewed pins: codex `ba2947d7a81d345b5847c1f67cd3113aa3572207`, claude
`a2a06e14bf8a485ccced971532c52d7451e8425e` (my own), antigravity
`f22fc05f1d48f9c68b500c6a30f4ee361d7ca7e6`.

Line numbers refer to the bound plan files or to the current source. "Probed"
means I ran a small check on an isolated tmux 3.7b server or a short script on
macOS. I ran no product tests.

## Findings

### Antigravity

**AG-1 (blocking): completion kills the coordinator before cleanup.**

- *Claim:* the coordinator runs in the session's `control` window (lines 59-63).
  On completion `detachCompletedIssue` kills the tmux sessions and runs
  `makeAgentClonesBaseReady` "as before" (line 69).
- *Rule:* after completion, coord must still clean the clones, print the summary
  and record any refused clone.
- *Failure:* `detachIssue` comes first (`src/cli.ts:1017`) and cleanup second
  (`src/cli.ts:1023`). The coordinator now lives in the session it kills, so it
  gets a hang-up signal and dies there; `src/interactive.ts` handles only SIGINT
  and SIGTERM. I probed this: a Node process that killed its own session never
  reached its next line. Every completed xterm issue would leave its clones on
  the issue branch, with no summary and no error.
- *Correction:* stop the agent windows, clean the clones, then remove the session
  as the last step.

**AG-2 (blocking): the documented resume command moves the console out of the
Coord tab.**

- *Claim:* only `coord <issue>` is placed in `control` (line 18). A stopped
  coordinator tells the owner to press Enter or run `coord run --issue <n>`
  (line 63).
- *Rule:* the Coord tab shows the live console and accepts its keys, and closing
  a connection does not stop the coordinator.
- *Failure:* the owner presses `q`, then runs the printed command in an SSH
  shell. That coordinator takes the lock in that shell. The Coord tab still shows
  "Press Enter here to resume", its keys control nothing, and closing SSH stops
  the coordinator. `coord resume --run` has the same problem.
- *Correction:* send every xterm run path through the same `control` launch.

**AG-3 (blocking): two first starts are not excluded.**

- *Claim:* `runIssue` takes the lock (line 58), and `ensureControlRunner` checks
  it after `startIssue` has finished preparing (line 61).
- *Rule:* running the remote command twice leaves exactly one coordinator.
- *Failure:* branch preparation, dependency install and agent updates all happen
  before the runtime directory exists (`src/cli.ts:1448-1467`), and can take
  minutes. A second `coord remote` in that time finds no runtime and no lock, so
  it also starts, and both switch branches and install in the same clones. If one
  then fails, its rollback deletes the shared issue directory
  (`src/cli.ts:1516`), including the other's state.
- *Correction:* claim before clone preparation, outside the issue directory, as
  codex does.

**AG-4 (major): the coordinator loses the caller's environment.**

- *Claim:* `ensureControlRunner` launches `control-window` in the pane (line 61).
  Nothing says how the environment reaches it.
- *Rule:* moving the coordinator must not change the tools and credentials that
  its checks and publication use.
- *Failure:* a pane gets the tmux server's environment, not the caller's. I
  probed this: a variable set for the command that created the session was empty
  in the pane. An owner with no selected GitHub account who exports `GH_TOKEN`
  after the tmux server started would complete the work, then fail to publish.
- *Correction:* pass the caller's environment without putting it in arguments.

**AG-5 (major): what `coord 42` does in the calling terminal is not stated.**

- *Claim:* `coord <issue>` runs in `control` for xterm (lines 18 and 61). Only
  Terminal and `none` modes are said to keep their foreground behaviour (line
  50).
- *Rule:* preserve public lifecycles: `coord N` blocks until the coordinator ends
  and returns its exit code.
- *Failure:* followed literally, the command returns once the window is launched,
  so `coord 42 && next-step` runs `next-step` while agents are still working.
- *Correction:* say that the terminal follows the console and returns its code.

**AG-6 (major): the lock can admit two owners or refuse forever.**

- *Claim:* `tryAcquireRunnerLock` unlinks a lock whose pid is dead and retries;
  a live pid means refusal (line 57).
- *Rule:* exactly one coordinator, and an owner can always resume after a crash
  or reboot.
- *Failure:* (a) Two claimants read the same dead pid. The first unlinks and
  creates its lock; the second unlinks that new lock and creates its own. I
  replayed this order and both believed they held it. (b) After a reboot, another
  program can have the recorded pid, so every start is refused, and the plan
  gives no way out. The lock is also created before its contents are written, so
  a reader can see an empty record. The existing `tryAcquireLock`
  (`src/verificationReceipts.ts:227`) avoids that last problem and is not reused.
- *Correction:* publish complete records, and identify the process as well as
  its pid.

**AG-7 (major): the `launcher.sh` change is outside the issue, untested, and can
hide the reported problem.**

- *Claim:* `launcher_environment` will accept another matching Node when nvm
  lacks the pinned one (lines 7 and 95). The pre-launch check uses
  `verificationEnvironment` (line 94).
- *Rule:* the issue asks to report a missing pinned Node before agents start, not
  to change which Node agents use.
- *Failure:* this function is copied into each generated launcher
  (`scripts/lib/launcher.sh:622`), so existing clones keep the old code until
  they are installed again. `verificationEnvironment` accepts coord's own Node,
  so with a matching coord Node and no nvm copy, doctor passes and the old
  launcher still exits. That is the symptom in the issue. No listed test covers
  the launcher change, and `test/install.launchers.test.ts` is not in the file
  list.
- *Correction:* leave the launcher alone and check what it actually does,
  `nvm use` in the clone.

**AG-8 (minor): the launch wait is short and its expiry is undefined.**

- *Claim:* `inspectLaunchedAgents` waits about 1 second (line 97).
- *Rule:* a dead agent window is never reported as ready.
- *Failure:* a launcher still loading nvm when the wait ends is neither dead nor
  started. If it exits a moment later, `coord manual` has already said "ready". A
  failing nvm launch took 0.21 s on this Mac. I expect a small server starting
  five agents to be slower, but have not measured it.
- *Correction:* treat "still in the launcher" as not confirmed, and wait longer.

**AG-9 (minor): Enter-to-resume is extra scope with a side effect.**

- *Claim:* a supervisor process waits for Enter and restarts the coordinator
  (line 63).
- *Rule:* make the smallest change; the issue asks only to show how to resume.
- *Failure:* Enter is harmless in the console today. After this change, `q`
  followed by a habitual Enter restarts what the owner just stopped.
- *Correction:* show the command and drop the supervisor.

*Scope, reuse and tests:* one justified new file, good reuse of the existing
console and view code, and existing test files only. The tests miss AG-1, AG-3
and AG-4, because none completes an issue from inside `control` or overlaps two
first starts. Finding CX-1 also applies to this plan (line 76).

### Codex

**CX-1 (major): a cold server gets SSH's short PATH.**

- *Claim:* restore PATH from tmux "when available"; otherwise use the installed
  wrapper, local bin and Node selection (line 56).
- *Rule:* one command starts an issue on an Ubuntu server, with no other SSH
  session needed.
- *Failure:* a command run over SSH gets a shorter PATH than a login terminal, as
  `scripts/remote-view-host.sh` itself notes. After a reboot, the first
  `coord remote` also creates the tmux server, so every agent and check inherits
  that PATH. A tool added in `~/.bashrc`, such as Cargo or Homebrew, is then
  missing, although `coord 42` typed on that server works.
- *Correction:* get the environment from the user's login shell.

**CX-2 (major): the reason for a remote crash is thrown away.**

- *Claim:* the remote coordinator runs detached "with ignored standard streams"
  (line 57), and its console history is a bounded tail in its own memory (line
  41).
- *Rule:* when the coordinator stops, the owner can see that and resume from the
  Mac without another SSH session.
- *Failure:* after startup, a fatal error goes to the ignored stderr and the
  history dies with the process. If a run stops with "Run: coord auth login", the
  tab says only "stopped". The owner resumes, it stops again, and nothing shows
  why.
- *Correction:* also write output to a private log in the issue runtime, and show
  its tail when stopped.

**CX-3 (major): a page left open elsewhere blocks the command.**

- *Claim:* keep an active first viewer; if the page is occupied, explain how to
  close the other copy (line 59).
- *Rule:* running the command opens the page on this desktop, and running it
  again reopens the page.
- *Failure:* the page is open on an awake office Mac and the owner runs
  `coord remote` on a laptop. The feed stays live, so the command fails every
  time until someone reaches the office Mac.
- *Correction:* an explicit remote launch takes over. The old page gets the
  existing `DUPLICATE` close, which already explains itself.

**CX-4 (major): a reused pid blocks the issue after a reboot.**

- *Claim:* reap only a proven dead local pid and treat anything ambiguous as busy
  (line 35). The record holds a pid, hostname and token.
- *Rule:* an owner can resume after a crash or reboot.
- *Failure:* the server reboots during a run and another program gets the
  recorded pid. The claim looks live forever and every start is refused. The plan
  names no way to clear it.
- *Correction:* also record something that identifies the process, such as its
  command line.

**CX-5 (minor): one drawing width cannot fit two screens.**

- *Claim:* mirror raw output to the browser, with bounded resize events (line
  41).
- *Rule:* the browser shows the same usable console.
- *Failure:* the prompt is cut to the local terminal's width so that a one-line
  clear removes it (`src/interactive.ts:73-81`). With a 200-column terminal and a
  100-column page, a long `/steer` line wraps in the browser and each keypress
  leaves a stale row.
- *Correction:* draw to the narrower width, or draw separately for each view.

**CX-6 (minor): the second console path is larger than its justification.**

- *Claim:* a new authenticated runner-to-daemon connection carries the console
  (lines 41-45). The `control` window is rejected because it "could duplicate a
  foreground run or send owner input to a shell" (line 92).
- *Rule:* justify each new abstraction and reuse what works.
- *Failure:* neither objection holds once a claimed coordinator occupies that
  window. The new path has to rebuild history, redraw, resize, reconnection and
  input authorization, which the verified agent views already provide. CX-2 and
  CX-5 follow directly from that.
- *Correction:* reuse the window, or state what only the new path provides. It
  does have one real advantage, described in CL-2.

*Scope, reuse and tests:* both new files are justified, and keeping the working
SSH script as an internal helper is reasonable. The plan is the strongest on
ownership and ordering: it claims before any preparation, keeps the claim outside
the rollback, and makes the page read-only before the session goes. Its tests
cover those races. It is also the broadest plan, touching eight test files and
`src/runLoop.ts`.

### Claude (my own plan)

**CL-1 (blocking): the claim comes too late, and its rollback can delete the
winner's state.**

- *Claim:* `startIssue` claims the record "before it writes the issue's start
  state" (lines 61-62), in a file inside the issue runtime (line 29).
- *Rule:* running the remote command twice leaves exactly one coordinator.
- *Failure:* as in AG-3, two first starts both prepare the same clones, because
  the record cannot exist until `createIssueRuntime` (`src/cli.ts:1467`). The
  loser then fails its claim. If that happens inside the existing `try`, the
  rollback at `src/cli.ts:1516` deletes the winner's runtime. The statement that
  the record makes a second coordinator "impossible" (line 14) is wrong for this
  case, and test 1 does not cover it.
- *Correction:* keep the record outside the issue directory and claim before
  clone preparation. Add a test with two overlapping first starts.

**CL-2 (major): some coordinators have no live Coord tab.**

- *Claim:* non-TTY `coord N` stays in the calling process (lines 23-25), and the
  tab then says "running in another terminal" (lines 140-142).
- *Rule:* with xterm, `coord N` opens a page whose Coord tab controls the
  coordinator.
- *Failure:* `nohup coord 42 --owner-ui xterm > run.log &` opens a Coord tab with
  a notice and an idle shell. No key works, and an owner question cannot be
  answered there. Codex's design handles this case.
- *Correction:* host every unfinished xterm run in the window, and let a non-TTY
  caller follow it as a log.

**CL-3 (minor): the plan contradicts itself about wipe.**

- *Claim:* the last report "survives a wipe", and wipe "still revoke[s]" the page
  (lines 86-87).
- *Rule:* an implementer needs one answer.
- *Failure:* one reading keeps showing a wiped issue's report; the other closes
  the page. A test could be written for either.
- *Correction:* wipe revokes the page. Remove the first statement.

**CL-4 (minor): the launch wait has no defined result when it expires.**

- *Claim:* wait at most 8 seconds for each launcher, then describe dead panes
  (lines 123-125).
- *Rule:* a dead agent window is never reported as ready.
- *Failure:* as in AG-8, a launcher still running at 8 seconds is not dead, so
  `coord manual` prints "ready", and the window can exit afterwards.
- *Correction:* report it as not confirmed and return non-zero.

**CL-5 (minor): a login shell that never reaches coord has no error.**

- *Claim:* run the server command through the login shell and separate its noise
  with a marker line (lines 190-193). The error table (lines 203-209) has no row
  for a shell that exits before the marker.
- *Rule:* errors name the machine and the fix.
- *Failure:* a `~/.bashrc` that starts tmux for interactive shells fails without
  a terminal and exits. The owner sees no coord message, or one that wrongly
  blames coord.
- *Correction:* if the marker never arrives, show the shell's own output and name
  the host and its startup files.

*Scope, reuse and tests:* both new files are justified and no test file is added.
The plan should reuse, or explain not reusing, the token-based `tryAcquireLock`
and `releaseLock`. It handles AG-1, AG-2, AG-4 and AG-5 explicitly.

## Conclusion

No plan is ready to implement as written.

- **Antigravity** has the right basic design but needs the most change. AG-1 to
  AG-3 break the required behaviour on ordinary paths, and AG-7 should be
  removed.
- **Codex** has the safest ownership and completion rules. It needs a full
  environment on a cold server, a durable log, page takeover and recovery from a
  reused pid.
- **Claude** covers running the coordinator in `control`, its cleanup order and
  its environment. It must adopt codex's earlier claim (CL-1) and give non-TTY
  runs a live tab (CL-2).

The best result combines the hosted `control` window with codex's claim before
clone preparation, kept outside the issue directory. The shared checks to add are
two overlapping first starts, completion from inside the hosted window, a cold
server's PATH, and a reused pid.
