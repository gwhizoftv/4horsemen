# Implementation comparison for issue 294

All three pins change the same nine approved product files and follow the approved plan's design. I built each pin in a scratch copy and ran the same probes through its real `nudge`: 1,604 Antigravity, 603 Codex and 1,904 Claude frames captured from finished issues, 42,240 generated permission screens, and hand-made drift, dialog and race cases. "With hook evidence" below means the `hookIdle` option returned true.

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `c83974133e6b9ed84d621c2d42e7969954b7b340` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| claude | `39cc07169931d69158b00c45a7ad3fb111e1f7aa` | 3 | 3 | 4 | 3 | 3 | 4 | 80 | 0 | 80 | none |
| antigravity | `99055d87885f9b829ea7cc78d253cfb95a597423` | 2 | 3 | 4 | 3 | 2 | 4 | 68.75 | 0 | 68.75 | none |

- selected-plan from claude: `7a5146ee71135e6c60b6211d618e74505e278286`

### codex

- codex / Correctness / observed: src/tmux.ts:271
  Finding: A question below the prompt must block the hook-evidence path. `interactiveTail` accepts a question mark only at the end of the row and `y/n` only in square brackets, so an empty Codex prompt above `Continue? (y/n)` or `Proceed (y/n)` gets the full message and Enter, with one charge.
- codex / Correctness / risk: src/tmux.ts:271
  Finding: Footer drift should not block an idle agent with an empty prompt. Any row containing `tab`, `ctrl` or `press` counts as a dialog, so a drifted Claude or Codex screen whose status line says `(shift+tab to cycle)` stays refused with hook evidence. The plan asks for key names to be refused, and the owner still gets the warning.
- codex / Correctness / observed: src/tmux.ts:184
  Finding: Strength. A running turn must never be typed into. All 1,510 captured spinner frames are `antigravity-turn-chrome` and also report busy to the watchdog, including frames where the box is only partly painted.
- codex / Coverage / observed: src/runLoop.ts:1481
  Finding: Strength. The warning starts one minute after the first refusal seen with evidence, restarts when the code changes, and names the code and version. A single refused frame after five minutes in scrollback did not warn.
- codex / Regression / observed: src/tmux.ts:2168
  Finding: Strength. The keys chosen from the first capture must still fit the last one. This pin extends the Muse-only recheck to Claude and Codex, so a prompt that appears between captures is deferred with no keys and no charge, where the original source types it a second time.
- codex / Test quality / observed: test/tmux.test.ts:1345
  Finding: The tests should fail when a stated guard is missing. The only drift questions tried are `Confirm?` and `Allow command?`, so the suite passes although `(y/n)` questions are answered. Removing the healthy-session requirement from `hookIdleSince` also leaves the new tests passing.

### claude

- claude / Correctness / observed: src/tmux.ts:198
  Finding: A question or key names below the prompt must block the hook-evidence path. `dialogBelow` knows only a question mark, `enter`, `esc` and arrows, so an empty Codex prompt above `Proceed [Y/n]`, `Proceed (y/n)`, `Approve this command` or `Press any key to continue` gets the full message and Enter, with one charge.
- claude / Correctness / observed: src/tmux.ts:327
  Finding: Strength. All 1,510 captured spinner frames are `antigravity-turn-chrome` and also report busy to the watchdog, including partly painted boxes.
- claude / Coverage / observed: src/runLoop.ts:1578
  Finding: The plan requires a refusal to last one minute before the warning. The wait is measured from the idle time and the order time, not from the first refusal, so one refused frame after five minutes in scrollback warned at once. The three-minute limit at line 1579 is also keyed without the code, so a new refusal code 90 seconds later got no warning of its own.
- claude / Regression / observed: src/tmux.ts:2172
  Finding: No regression found. The last-capture recheck is still Muse-only, so a Claude or Codex prompt that appears between captures is typed twice, exactly as on the original source.
- claude / Test quality / observed: test/tmux.test.ts:1760
  Finding: The tests should fail when a stated guard is missing. Every drift question tried has a question mark, so the suite passes although `Proceed [Y/n]` and `Press any key` are answered. Removing the healthy-session requirement from `hookIdleSince` also leaves the new tests passing. On the positive side, these cases do expose the `(y/n)` gap in codex and the Enter-only send in antigravity.
- claude / Simplicity / observed: src/tmux.ts:423
  Finding: The end of Codex's input should be defined once. `pendingPromptInComposer` splits the pane again to find the blank row, beside `codexInput`, which finds the other two boundaries. A layout change needs edits in both places. `nudge` also carries two mutable values, `overridden` and `codexDrift`, that must describe the latest capture.

### antigravity

- antigravity / Correctness / observed: src/tmux.ts:193
  Finding: Key names below the prompt must block the hook-evidence path. The pattern has `esc to cancel` but not `esc to interrupt`, so six captured Codex frames whose footer reads `esc to interrupt` are sent the message with hook evidence. The other two pins refuse them. `Press any key to continue` is also answered.
- antigravity / Correctness / observed: src/tmux.ts:2317
  Finding: An action ID shown only in a status line was not typed. On a drifted, empty Claude prompt with the current ID in the status line, `promptPending` still matches the rows below the marker, so coord sends Escape and Enter alone, spends the charge and never types the action. The other two pins type the full message.
- antigravity / Correctness / observed: src/tmux.ts:237
  Finding: A visible spinner must be reported as a running turn. When the box is only partly painted, rows after the last `>` line are skipped, so 37 of the 1,510 captured spinner frames are not reported busy to the watchdog, and 30 of those also get `antigravity-no-prompt`. None was sent. The original source also reported all 37 as not busy.
- antigravity / Coverage / observed: src/runLoop.ts:1606
  Finding: The plan requires a refusal to last one minute before the warning. The wait is measured from the idle time and the order time, so one refused frame after five minutes in scrollback warned at once. A changed code does restart the warning here.
- antigravity / Regression / observed: src/tmux.ts:2339
  Finding: No regression found. The last-capture recheck now also covers Claude's box. A Codex prompt that appears between captures is still typed twice, as on the original source.
- antigravity / Test quality / observed: test/tmux.test.ts:1994
  Finding: The tests should fail when a stated guard is missing. The drift cases never put the action ID below a Claude prompt or `esc to interrupt` below a Codex one, so both wrong sends pass. Removing the healthy-session requirement from `hookIdleSince` also leaves the new tests passing. Twelve long tests hold all the cases, so one failure hides the rest of its group.
- antigravity / Simplicity / observed: src/tmux.ts:303
  Finding: The change should reuse one parser per layout. It adds 343 lines to `src/tmux.ts`, against 181 and 169 in the other pins. `codexInput` returns two versions of the input rows (`composer` and `pendingRows`), `pendingPromptInComposer` then reconciles them with `codexTail` by comparing lengths, and `relaxedMarkerReady` repeats most of `antigravityPrompt` inside `nudge`.

### Shared results

- The issue 290 pane is ready on every pin, and the next action is sent once in each pin's own run-loop test.
- On every pin, no spinner frame was typed into and none of the 42,240 permission screens was ready. The 35 empty Antigravity prompts were sent. The 111 Claude frames holding text other than the probe's own message were refused as drafts.
- A Claude or Codex draft that quotes the current action ID still gets Enter on every pin, as the plan keeps. So does a Claude draft without the measured box when the ID is in the status line. I did not deduct for these.
- I applied nine identical faults to each pin. Each pin's new tests caught the same six. The other three removed the health, open-tool and digest checks. The open-tool check looks redundant, because a tool start already clears the Stop evidence.

### Checks I ran

In scratch copies of each pin: TypeScript compiled, `test/tmux.test.ts` passed (codex 199, claude 246, antigravity 197 tests), and `test/agentLifecycle.test.ts`, `test/runLoop.recovery.test.ts`, `test/runLoop.delivery.test.ts` and `test/ownerAttention.test.ts` passed together (codex 143, claude 154, antigravity 134 tests, including two timing probes I added). I did not run the full suites, the build or the end-to-end tests, and the action lists no recorded results for these pins. Apart from the issue's own 1.6.1 pane, every Antigravity frame came from version 1.6.4.
