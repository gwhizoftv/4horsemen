# Issue 394 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `d464c843439fc806291279cce02afc61ccfb2885` | 3 | 3 | 2 | 4 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| claude | `c89da063080d05d2dca87e71cf02d5a999155849` | 3 | 3 | 3 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| antigravity | `c1b86fb892761f19b6fef2a7dcf730019b768a7c` | 3 | 3 | 2 | 3 | 2 | 4 | 70 | 0 | 70 | none |

- selected-plan from claude: `cf5ca547497bc58c27137ffabd7f0232dc1530d3`

All three deliver the planned design: abandon, quit, leftover offers, crash notices, merged-work offers, clone refusal, exact session names and the browser server's idle exit. They differ mainly in edge cases.

How this was checked: I read all three diffs against the baseline. I did not run any implementation's tests, and no recorded check results were supplied. I wrote ten scenarios of my own. Eight ran identically against all three pins and the baseline, in scratch copies with the baseline's CLI fixtures. The old-format wipe ran against the three pins only. The tmux name check ran on an isolated server. "Repro" below refers to these.

### codex

- codex / Correctness / observed: src/cli.ts:3105
  Finding: a refused command must not change the run. `resume --run` clears the pause here, and only then does `runIssue` check for shared clones. With issue 2 live on the same clone, the repro exits 2 but leaves issue 1 unpaused, so its next start runs without the owner's pause.
- codex / Coverage / risk: src/githubIssue.ts:391
  Finding: the plan requires the GitHub checks to run in parallel so an offline GitHub costs about 10 seconds. The issue, recorded pull request, list and commit queries are awaited in turn, so a hanging network can delay one paused run by up to about 40 seconds, and each further paused run adds to that.
- codex / Regression / observed: src/cli.ts:2013
  Finding: another product in the same flat runtime root must not block a start on different clones. `workspaceIssues` removes that product's issue, and the live-claim loop then treats it as an unverifiable start. The repro exits 2 with "Issue 1 is starting. Cannot verify clone ownership", although that run's saved state names other clones. The baseline, claude and antigravity exit 0.
- codex / Regression / observed: src/cli.ts:1994
  Finding: one issue's damaged state must not stop unrelated issues. With an unreadable `start.json` for closed issue 1 and no session, `coord start 2` on other clones exits 2 with a parse error. An unreadable `cursors.json` beside an open session does the same at src/cli.ts:2074. The baseline and the other two exit 0 in both repros.
- codex / Regression / observed: src/cli.ts:1973
  Finding: `coord abandon` on a completed run now exits 2 and closes nothing; the baseline exits 0. This protects the finished report, but the plan does not call for it, and agents left open by deferred completion hooks then need `coord detach`.
- codex / Test quality / observed: test/cli.test.ts:5090
  Finding: strength. One compact table covers close, resume, leave, no answer, a resumed run, a replaced session, a live run and disjoint clones, and checks the effects as well as the messages. The real tmux test also runs the printed detach command and keeps `gh` offline.
- codex / Correctness / observed: src/tmux.ts:1986
  Finding: strength. It is the only one that kills sessions by exact tmux target, which closes the race described for the other two.
- codex / Simplicity / observed: src/cli.ts:1326
  Finding: strength. Quit, abandon and completion share the existing teardown through one flag. It has the smallest source change, 341 added lines.

### claude

- claude / Correctness / risk: src/tmux.ts:1986
  Finding: cleanup must never close another workspace's session. Names are listed exactly but killed with a bare `-t name`, which tmux resolves as a prefix. If `coord-2` disappears between the list and the kill, `coord-2-other` is closed. On an isolated server, a bare kill of the missing `coord-2` did close `coord-2-other`; `=coord-2` refused. The window is short and the kill line predates this change.
- claude / Coverage / observed: src/cli.ts:3050
  Finding: the plan and this version's own help say `status` changes nothing. When the lifecycle file is missing, `status` creates it through `readAgentLifecycle`. The repro confirms the new file. The behavior predates this change, but the plan's stated rule is not met.
- claude / Regression / observed: src/wipeIssue.ts:165
  Finding: exact matching must not miss an agent that has left the config. Saved agents are read only with `readStartState`, which rejects older saved formats, and the error becomes an empty list. In the repro, a format 3 run with saved agent `retired` passes no agents to teardown, so that agent's linked session would stay open. The baseline's prefix match covered it. codex and antigravity pass `retired`.
- claude / Test quality / observed: test/wipeIssue.test.ts:164
  Finding: a test should exercise the real reader at the boundary it protects. This one replaces `readStartState` with a fixed value, so it passes while saved runs in the older format lose their agents, which is the defect above.
- claude / Correctness / observed: src/cli.ts:3175
  Finding: strength. It is the only one that checks clones before `resume --run` clears the pause. The repro exits 2 and the run stays paused.
- claude / Regression / observed: src/cli.ts:1964
  Finding: strength. Live claims from another product are recognized, and unreadable neighbors are reported without blocking disjoint clones. An unreadable run with an open session still refuses a start that may share its clones. All five repros gave the safe result.

### antigravity

- antigravity / Correctness / observed: src/cli.ts:3497
  Finding: a refused command must not change the run. As in codex, `resume --run` clears the pause before the clone check. The repro exits 2 and leaves issue 1 unpaused.
- antigravity / Correctness / risk: src/tmux.ts:1986
  Finding: cleanup must never close another workspace's session. It has the same bare `-t name` kill as claude, with the same short race.
- antigravity / Coverage / observed: src/cli.ts:3362
  Finding: the plan says `status` changes nothing. It creates a missing lifecycle file, as in claude.
- antigravity / Regression / observed: src/cli.ts:1777
  Finding: an open session whose saved state cannot be read must still protect its clones. `workspaceIssues` drops any issue with an unreadable `start.json`. With that session open, `coord manual` went on to launch agents in the same clones in the repro, where the baseline, codex and claude refuse. The same omission let `coord start 2` exit 0 without any warning; codex and claude refuse there too, while the baseline does not.
- antigravity / Test quality / risk: test/cli.test.ts:815
  Finding: tests should not depend on the network. The real tmux test starts paused runs in a subprocess without `VITEST` and without a `gh` stub, so the new merged-work check calls the machine's real `gh` for each start. Results and timing then depend on credentials and GitHub, within a 45 second limit. codex and claude both stub `gh`.
- antigravity / Simplicity / observed: src/cli.ts:2765
  Finding: validation should have one home. `coord N` repeats the solo, empty-roster, pause and saved-roster checks ahead of `acquire`, including matching an error by its message text. Changing one copy leaves the two commands inconsistent. Clone comparison is also written twice at src/cli.ts:2158 and src/cli.ts:2183, and `register` is re-indented in full at src/xtermDaemon.ts:452. It adds 869 source lines, against 341 and 438.
- antigravity / Correctness / observed: src/githubIssue.ts:485
  Finding: strength. The GitHub checks run in parallel, with strict schema checks on each reply, so malformed output is never taken as evidence.

### Scope

All three change the same 17 approved source, test and documentation files, add no files or dependencies, and keep the existing claim protocol, terminal backend and saved state formats. None needed a deduction.
