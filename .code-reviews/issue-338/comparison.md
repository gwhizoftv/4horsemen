## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `5b5f7fe9d0de51ec3f08fbb6be1c63eea69a6ca7` | 1 | 4 | 3 | 4 | 3 | 4 | 67.5 | 0 | 67.5 | Correctness |
| codex | `654a7abf77e316f4fc50484a71620f0312b3d23b` | 1 | 4 | 4 | 2 | 3 | 4 | 63.75 | 0 | 63.75 | Correctness |

- selected-plan from antigravity: `574c184861ff8eadc61d4ff5ebd2f8eaa02eae94`
- approved-amendment-request from codex: `970f6ba49353707385903169ae84af801f468445`
- amendment-approval from codex: `0e9f64a4a53ff1828d3c421eea800fd8ac24bbdb`
- amendment-approval from antigravity: `0e9f64a4a53ff1828d3c421eea800fd8ac24bbdb`

I exercised both pinned TmuxController.nudge implementations with the same fake runner. It reported a live foreground copilot process, a ruled ❯ composer and a stable capture until typing, then echoed the intended action. Both sent text then Enter on the empty Interactive · Manual Approval screen and sent no keys on an ordinary draft. The next two cases expose independent automatic delivery failures. Explicit owner steering is outside this check.

- antigravity / Correctness / critical: src/tmux.ts:373
  Finding: Submit-only recovery must match the current action exactly. With one space inserted inside the single-line action path, changing /runtime/action.md to /run time/action.md, the whitespace removal in wholePromptPending made the edited draft match. The runner received Enter alone through line 2697, submitting the owner's change.
  Repair: Preserve spaces within each row and account only for confirmed visual wrapping. Reject the edited path before any key and again before Enter.
- codex / Correctness / critical: src/tmux.ts:357
  Finding: Submit-only recovery must match the current action exactly. Changing /runtime/action.md to /run time/action.md in the single-line prompt survived both checks at lines 2609 and 2589 because copilotMatches strips every space. The runner received Enter alone and submitted the edited draft.
  Repair: Compare row contents without discarding interior spaces, allowing only verified wrap boundaries. Test this edit on initial and mid-send captures.
- antigravity / Correctness / critical: src/tmux.ts:505
  Finding: Unknown screens must receive no keys. Replacing the entire footer with “Plan migration failed” matched the lone Plan token at line 512. The runner received the action text and Enter.
  Repair: Require a recognized combination of mode and controls and reject unrelated trailing lines. Include this footer as a negative fixture.
- codex / Correctness / critical: src/tmux.ts:350
  Finding: Unknown screens must receive no keys. The one-line footer “Plan migration failed” satisfied the token check for every footer row. The runner received the action text and Enter.
  Repair: Recognize the measured footer structure as a whole and test that this unrelated sentence blocks typing.
- antigravity / Regression / observed: src/tmux.ts:810
  Finding: Copilot quota evidence must preserve other agents' status. Calling ownerPaneFacts with “Plan: 100% used for the migration” and agent codex returned exhausted true. The shared prefix pattern turns ordinary progress text into an allowance alert.
- codex / Regression / observed: src/tmux.ts:819
  Finding: Vendor-specific quota text should stay scoped to Copilot. The same ownerPaneFacts call for codex returned exhausted false. The additional patterns require the Copilot id and a complete line.
- antigravity / Simplicity / risk: src/tmux.ts:2642
  Finding: Split sends should share the ordering of authority, process and capture checks. copilotRefusal repeats the retry and gate loop at line 2595, so a future gate correction in grokRefusal can leave Copilot with a stale check.
- codex / Simplicity / risk: src/cli.ts:773
  Finding: Reused launch validation should isolate vendor environment inputs. The shared function reads COORD_GROK_RUNTIME even for Copilot. Inheriting just that variable takes the incomplete Grok location error path before Copilot can resolve its own issue.
- codex / Test quality / observed: test/install.launchers.test.ts:400
  Finding: Fresh start must demonstrate how the version and model get frozen. This fixture supplies both in start state and test/cli.test.ts exercises --protocol without a Copilot start case. Dropping the missing-version rejection at src/cli.ts:1808 would leave that launch fixture green.
- antigravity / Test quality / observed: test/hookSync.test.ts:491
  Finding: Hiding cursors must preserve Git verification. The fixture exercises the frozen gates and stale seat evidence. The removal fixture in test/install.uninstall.test.ts:366 also checks a retained non-Copilot clone, changed home and edited wrapper.
- codex / Coverage / observed: test/hookSync.test.ts:355
  Finding: The approved hook amendment requires verification without exposing full cursors. The real Git fixture exercises product and review commits against the seat view. The launcher fixture at test/install.launchers.test.ts:417 also checks denied writes to inputs and enforcement files.
- antigravity / Coverage / observed: src/cli.ts:276
  Finding: Each issue needs a concrete model and recorded version. The start path rejects a missing version and resolves the model at line 1848. The launch test at test/cli.test.ts:4650 changes local settings after freezing the issue.

Both pins stay within the approved product areas, including the two hook amendment files. Both reuse the roster, existing trust and hook installation paths, recovery and terminal infrastructure, extend existing test files and add the separately discovered Terminal profile. Neither adds a dependency or changes the scheduler. Both implement opt-in setup, sign-in diagnostics, scoped shell access, native guard and shim, status reporting, recovery, removal and documentation. Coverage reflects implemented surfaces. The delivery defects are counted under Correctness.

No coordinator check results or live macOS and Ubuntu 24.04 consensus PR records were supplied. Live acceptance remains unknown pending both runs with refusal, draft, permission and kill/relaunch observations. I ran only independent probes and reviewed the pinned source and fixtures.
