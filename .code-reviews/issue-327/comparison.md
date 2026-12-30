# Implementation comparison: issue 327

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `d02da874daa6fce6004ab78f47c89955355bf359` | 3 | 3 | 3 | 3 | 2 | 3 | 72.5 | 0 | 72.5 | none |
| codex | `76a9b0ead5f77f5c3d45d82a2bdbb49c1cb71e56` | 3 | 4 | 2 | 3 | 4 | 3 | 78.75 | 0 | 78.75 | none |
| claude | `77cc4e12d884513020bc1d1168123913facb1c13` | 3 | 4 | 3 | 3 | 3 | 4 | 81.25 | 0 | 81.25 | none |

- selected-plan from claude: `81d977f096138449424253a87cb09cb3f7910348`

No pin carries a check proposal. All three stay inside the 12 approved product files and add no new files or dependencies.

I ran no implementation's test files. I compiled each pin in scratch space and gave each one the same input: about 78,000 random hook events
checked against the plan's rules, 43 named scenarios, 13 limit messages (most of them worded as in the installed Claude 2.1.358 and Codex
0.180.0 programs), and the real page in headless Chrome at 1280 and 900 pixels wide. All three pins passed most of it. That includes reread
steps, other sessions, checking, same-ID corrections, late ready files, reset times, failure reasons and the page heading.

Correctness:

- antigravity / Correctness / observed: src/tmux.ts:773
  Finding: An agent that resumes after "stopped" must go back to its step alone. Claude's own spinner glyphs are not treated as newer output, so "You've hit your limit · resets 3pm", then "continue", then "✻ Baking… (2s)" still reads as a live limit. The tab keeps "stopped: usage limit" and its alert until Claude prints a ● line.
- antigravity / Correctness / observed: src/ownerAttention.ts:188
  Finding: A ready receipt newer than the assignment, with the submission queued, must show idle. This line also requires ready to be no older than the latest tool event, and the tool call that wrote ready ends just after it. In that order the tab shows the step instead of idle until coord accepts the work.
- codex / Correctness / observed: src/tmux.ts:788
  Finding: The plan requires "■ You hit your spend cap…" to match when a sentence follows. This pattern needs punctuation directly after "cap", but Codex 0.180.0 prints "You hit your spend cap set in your workspace. Increase your spend cap to continue." and "…set by the owner of your workspace. …". Neither matches, so neither raises the usage-limit alert.
- codex / Correctness / observed: src/tmux.ts:793
  Finding: An agent that resumes after "stopped" must go back to its step alone. Only braille spinners end the search, so Claude's "✻ Baking… (2s)" below an old limit message leaves "stopped: usage limit" showing until a ● line appears.
- claude / Correctness / observed: src/ownerAttention.ts:141
  Finding: "Not started" means there is no sign of work, and the plan gives a queued submission the step alone. This line does not check for a queued submission. An agent without tool hooks, such as Grok, that rereads a step and submits it while coord checks a peer shows "coding · not started" although its work is done. Both peers show "coding". Test: project an unsent action with no tool activity and queued true, and expect the step alone.
- claude / Correctness / risk: src/ownerAttention.ts:73
  Finding: A tool event that names no session must not change the tab. After an Antigravity stop and a status render, such an event clears the only remaining turn-end time, and "stopped" becomes the step alone. codex behaves the same way. I know of no hook that sends one, so I did not count it against either.

Coverage:

- antigravity / Coverage / observed: src/ownerAttention.ts:155
  Finding: An alert must be followed by the step. The step is dropped once a finished agent's action ID clears, so a finished agent with a permission menu, a usage limit or an exited harness shows the alert with no step. Both peers show, for example, "blocked-permission · coding".
- antigravity / Coverage / observed: src/ownerAttention.ts:207
  Finding: The agent's own limit message on screen proves a stop. A finished agent is excluded here, so it shows "usage limit" and never "stopped: usage limit".
- codex / Coverage / observed: src/ownerAttention.ts:101
  Finding: Strength. Every row of the plan's state table is present, and a queued submission from an agent with no hook activity correctly shows the step alone.
- claude / Coverage / observed: templates/xterm/client.css:23
  Finding: Strength. The listed states are buttons that leave the attention bar at 46 px, so terminals kept the unmodified page's row count in all six layouts I measured (42 rows, or 41 with an alert). codex achieves the same with its own padding.

Regression:

- antigravity / Regression / observed: templates/xterm/client.css:24
  Finding: Terminals must keep their row count. The new list buttons raise the attention bar from 46 to 50.6 px, so listing a stopped, quiet or held agent cuts the terminal from 42 rows to 41. The unmodified page and both peers stay at 42. Every such change resizes the terminal.
- antigravity / Regression / risk: src/agentLifecycle.ts:595
  Finding: The plan limits this file's change to the tool activity time. This line also keeps the turn-ended time after a tool event with no session, where the base clears it. hookIdleSince and sessionReplacementProblem read that time, so coord could judge a session idle or replaceable while its turn is still running.
- antigravity / Regression / observed: src/tmux.ts:764
  Finding: Limit messages recognised today must still be recognised. "Usage limit reached again · set to continue automatically…", "You've hit your monthly spend limit. See Usage in Settings…" and "You've hit your channel's monthly spend limit" matched before and no longer do.
- codex / Regression / observed: src/tmux.ts:788
  Finding: Limit messages recognised today must still be recognised. Codex 0.180.0 prints "■ You've hit your usage limit for <model>. Switch to another model now…". The base matched it, and this pattern does not, because it needs punctuation directly after "limit". Without a quota hold the owner loses the alert and notification they get today. Both peers match it.
- codex / Regression / observed: src/tmux.ts:785
  Finding: Cancelling the automatic continue does not lift a limit. The search stops at "Automatic continue cancelled", so "You've hit your limit · resets 3pm" above it no longer counts. The base and both peers still report it.
- codex / Regression / observed: src/tmux.ts:786
  Finding: The three Claude messages listed for antigravity are also lost here.
- claude / Regression / observed: src/tmux.ts:764
  Finding: Two of those three messages are also lost here: "Usage limit reached again · …" and "You've hit your monthly spend limit. See Usage in Settings…". The channel message still matches. An agent showing either would lose today's on-screen alert.

Test quality:

- antigravity / Test quality / observed: test/ownerAttention.test.ts:148
  Finding: A test must fail on wrong output. This one expects a finished agent with a limit on screen to show the bare alert, which locks in the opposite of the plan's third row. The rest of the suite is the broadest of the three: receipts, corrections, reasons, quiet recovery and a check that every step has a label.
- codex / Test quality / observed: test/ownerAttention.test.ts:26
  Finding: Samples should use the wording the programs print. "You hit your spend cap." is shorter than either real message, so this case passes while both real messages fail. No sample names a model. The verification and same-ID correction case at line 70 is a strong one.
- claude / Test quality / observed: test/ownerAttention.test.ts:336
  Finding: The queued-submission case always records tool activity first, so it passes although a queued submission without any shows "not started". Its receipt cases do run through ownerSnapshot with a mailbox outside the default path, and the Antigravity menu is a real capture.

Simplicity:

- antigravity / Simplicity / observed: src/ownerAttention.ts:72
  Finding: The file grows to 350 lines, against 188 and 185 for the peers. usageFromHold and usageFromFailure repeat the same expiry check. Statuses use hyphenated names that the page then turns back into words through a long chain of conditions at templates/xterm/client.js:274.
- codex / Simplicity / observed: src/ownerAttention.ts:63
  Finding: Strength. Turn evidence is worked out in one small function and the state order in another, so each can be read and changed alone.
- claude / Simplicity / observed: src/ownerAttention.ts:49
  Finding: One function of about 95 lines works out turn evidence, usage limits, alerts and the state order together. It is compact, but harder to follow and change than codex's split.

Scope:

- antigravity / Scope / observed: src/issueReport.ts:46
  Finding: stageNames becomes exported although nothing outside its file uses it, and the plan describes it as private.
- codex / Scope / observed: templates/xterm/client.js:200
  Finding: The browser icon is blanked when an issue finishes or its page closes. Neither the issue nor the plan asks for that.
- claude / Scope / observed: requirement only the approved files and behavior change
  Finding: Strength. I found no change outside the plan. The one addition to its wording is that a repeated failure in one turn keeps its reason, which serves the requested stop reasons.

Not counted: in 3 of 10 calm loads at 900 pixels, codex's page settled at 41 rows instead of 42 with the same panel height. My own page did that once,
while many pages were loading together. I could not explain it from either page's code. All three miss real Claude wording, so whichever version is used
should take its samples from the messages the programs print.
