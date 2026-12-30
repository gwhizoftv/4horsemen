# Plan: issue 374, owner input before and during a run

Revised after the plan ballots and the first verification round. The selected plan was
`6bc3aebfd21effa260364f2deb586e9c65313de7`; its first revision was
`2ddd9bad8d6c7c945449ab0037d2f985f77368c2`.

## Evidence and Diagnosis

Checked against baseline `551f7dc8` and the saved runtime of issues 328 and 340
(Antigravity CLI 1.6.5).

**1. The startup suggestion is mistaken for a draft.** Both runs journaled
`antigravity-composer-not-ready` for the first action (328 sequence 27, 340 sequence
17). 328 did so again when the CLI restarted for the final review (sequence 369). The
terminal logs show:

```text
ESC[94m>ESC[m ESC[90mAccept-edits mode: file edits auto-approved (shift+tab to cycle)ESC[m
```

`composerLineEmpty` (`src/tmux.ts:125`) recognizes this hint only in colour
`38;5;103`. It is now painted in `90`. A check of the built 0.0.139 `nudge` with a fake
terminal sent the action for `38;5;103` and refused the same text in `90`.

The logs also show the first typed key followed by `ESC[K`, which erases the hint, and
typed text in the default colour. Only printable keys were observed, not a lone Space.

**2. `n` can send nothing.**

- It skips an agent that has no outstanding action. The owner has ruled this out: "we
  shouldn't require an outstanding action on a forced nudge".
- The first copy of a final review to a restarted Antigravity uses `nudge`, with its
  screen checks (`src/runLoop.ts:1383`). In 328 the owner's `n` was refused there
  (sequence 370).
- Grok reminders use `deliverGrok`, with every automatic check (`src/tmux.ts:2622`).

**3. `/steer` cannot be forced.** It only queues text for the next cohort.

**4. The owner cannot reserve time before the first send.** `startIssue` runs its first
tick before the owner's controls open (`src/cli.ts:1826`). A prompt that looks ready is
sent its action before the owner can pause. My first plan wrongly said no hold was needed.

## Proposed Behaviour

### A. Recognize the current hint

`composerLineEmpty` records `90` as the foreground instead of clearing it. For
Antigravity, `5;103` and `90` are placeholder colours. Other vendors compare against
their own values and are unaffected. `idleScreenProblem` uses the same function, so the
restart before a final review is fixed too.

### B. Test unknown text with one Space

In `TmuxController.nudge`, act only if all of these hold:

- the agent is Antigravity, and the first check refused with
  `antigravity-composer-not-ready`;
- `ruledComposer` finds the closed box, so the turn, trust, verify and dialog checks have
  already passed;
- the first row of the box is not empty by `composerLineEmpty`. A draft that starts on a
  lower row gets no key;
- this text has not already been tested for this target.

Then:

1. Run `injectionGate` again and send `Space` through `sendKey`, passing
   `options.review` so a review pane keeps its identity check.
2. Once the Space is sent, remember the box text from before it for the target, with
   trailing whitespace removed. A refused gate does not count as a test.
3. Wait `NUDGE_AFTER_TEXT_MS` and recapture, up to three times, until `proofRefusal`
   passes. If it does, continue into the existing 2.5-second wait, recapture and send.
   The Space stays. `wholePromptPending` ignores whitespace, so later checks still match.
4. Otherwise return the original refusal. Leave the Space and send no other key. There is
   no `BSpace`, because the owner may have typed since.

The memory is a private `Map`, cleared for a target once its box reads as empty. The
trailing whitespace rule stops the leftover Space from making an old draft look new. The
test never calls `reserveSend`, so it cannot spend a send or raise a hold.

A suggestion that first appears during the 2.5-second wait is refused as today, and
tested on the next poll.

### C. `n` always types

Screen contents never veto `n`, for any agent.

- **An action is verifiably owed:** resend it, as now. The agent is active, its cursor is
  `ordered`, no completion is present, and `action.md` matches the cursor.
- **Anything else:** send a neutral wake-up instead of skipping. This covers the time
  before the first action, waiting for peers, a submission awaiting validation, a dropped
  agent, pauses and holds. The text is a constant beside `renderNudgeText`:

  > Owner check-in from the coordinator: there is no action for you to start now. Do not
  > start or repeat an earlier action. Wait for the next coordinator assignment.

  It names no file. A dropped agent can still have an unfinished `action.md`, so the
  file's existence is not proof that its work is wanted. The wake-up does not call
  `markActionInjected`, spend credit, create an action or touch `complete`. It is
  journaled with `messageKind: "wake-up"` and no `actionId`.
- **A mismatched or unreadable `action.md`** also gets the wake-up. Today
  `ownerReminderMessage` throws, so `n` sends nothing. It will return `null` instead. An
  owed resend whose assignment changes during delivery is still stopped, because the
  authority check compares the message again.
- **Grok:** `remind` stops using `deliverGrok` and takes the common path. It keeps two
  conveniences that are not vetoes: Space first if `grokAwaitsFocus`, and Enter alone if
  `grokComposerHolds` this exact text. Automatic Grok sends keep every check.
- **First review copy:** `sendOwnerReminder` calls `remind` with the review pane instead of
  `nudge`. It still calls `orderAgentAction` first, and `begin` still records `firstSend`
  through `reserveReviewPrompt`, so coord never repeats that copy by itself.

`reviewSendProblem`, `reviewTerminalProblem` and the pane identity check in `sendKey`
stay. They decide which session may receive a review, not whether a prompt is safe.

### D. `/steer! <text>` sends now

`/steer <text>` still only queues. `/steer! <text>` opens the menu that `n` uses (each
agent, or all) and types the text on the next poll, including during turns, pauses and
holds. It never queues, so no text arrives twice.

- `reminders()` items become `request(text?: string)`. `n` and `/steer!` share the
  existing `ownerReminders` queue, so requests keep the owner's order.
- The text needs no owed action and changes no action, credit or guidance state. It is
  journaled with `messageKind: "guidance"` and no `actionId`.

For a wake-up or steering text, the authority check covers the issue session, the agent's
configuration and that the issue is open. It does not compare the assignment, because the
message does not depend on it. Analytics skip events without an `actionId`.

**One refusal.** A wake-up or steering text is not sent to an agent whose assigned final
review has not been sent yet. It would mark the new session as used and block the review.
Coord logs the reason and still sends to the other selected agents. After the review has
been sent, `reviewSendProblem` and `reviewTerminalProblem` apply.

### E. `--pause` holds a fresh start

`coord <issue> --pause` and `coord start <issue> --pause` start the issue under the
existing manual pause:

1. `startIssue` calls `setOwnerPause(paths, true)` after the state and lifecycle files are
   initialized and before `startEffects`, inside the existing rollback.
2. Agents launch and their windows open as usual. `reportStartup` runs, but the first
   `runTick` is skipped, so nothing is ordered or typed.
3. Coord prints that the owner can type in any agent window, then press `p` or Space.
   For `coord start`, it prints the `coord resume --issue N --run` command.

For an issue that already exists, the flag is refused with a pointer to `coord pause`.
Without the flag, starts stay automatic. Paused ticks stay observation-only, and `n` and
`/steer!` work during the hold because `runTick` handles them before it checks the pause.

## Exact File List to be changed or deleted

- `src/tmux.ts`: hint colour (A), Space test (B), wake-up text and Grok owner path (C).
- `src/runLoop.ts`: wake-up and first review copy (C), optional text (D).
- `src/interactive.ts`: parse `/steer!`, share the agent menu with `n`, update help.
- `src/cli.ts`: `--pause`, the `reminders` type and help text.
- `src/terminal.ts`: the `nudge` and `remind` contract comments.
- `test/tmux.test.ts`
- `test/runLoop.runner.test.ts`
- `test/runLoop.decisions.test.ts`
- `test/runLoop.workflow.test.ts`
- `test/interactive.test.ts`
- `test/cli.test.ts`
- `docs/readiness-policy.md`: the hint colours, Space test, wake-up, `--pause`, and the
  removed Grok and first-review exceptions.
- `docs/coord-driver.md`: start options, controls table and the `n` and `/steer` sections.

No file is deleted.

## Exact file list to be created

None.

## Reuse and Scope

- **Screen parsing:** `composerLineEmpty`, `ruledComposer`, `harnessPromptReadiness`,
  `proofRefusal`, `grokAwaitsFocus`, `grokComposerHolds`.
- **Sending:** `injectionGate`, `sendKey`, `typeAndSubmit`, `resolveNudgeKeys`,
  `renderNudgeText`, `NUDGE_AFTER_TEXT_MS`.
- **Owner requests:** the `ownerReminders` queue, `ownerAttemptsThisTick`,
  `orderAgentAction`, `reserveReviewPrompt`, `reviewSendProblem`,
  `reviewTerminalProblem`, and the `n` menu with its "All agents" entry.
- **Start hold:** `setOwnerPause`, `booleanFlags`, and the existing paused path in `run`.
- **Test helpers:** `agyPane`, the issue 294 `nudge` helper, the Grok `deliver` helper,
  `safetyFixture`, `restartedAgy`, the console `fixture`, and the injected `startEffects`
  and `makeRunLoop` in the CLI tests.

There are no new files, dependencies, saved fields, configuration or journal event types.
`initialCursors`, polling, send budgets, holds, reservations and queued guidance are
unchanged. `coord remote` options and `@agent` parsing are out of scope.

## Tests

All cases join existing files and use fake terminals. None needs a new Git fixture.

`test/tmux.test.ts`

1. The measured `90` hint sends with no Space, and typed text after it is still refused.
   Add the hint to the idle panes that `restartPane` may replace. Both fail today.
2. An unknown suggestion that clears on Space gives `Space`, the text, `Enter` and one
   reservation. Fails today. Repeat for a first review send.
3. A real draft gets one `Space`, the original refusal and no reservation. A second poll
   showing the same draft plus the Space sends nothing. If the owner types between the
   Space and the recapture, no further key is sent.
4. Existing cases for trust, verify, running turns, menus and drafts with an empty first
   row still send no keys. Existing single-line draft cases now expect one `Space`. The
   review `if-shell` mock must tell `Space` from `Enter`.
5. Grok: a draft, a running turn and a permission screen no longer stop `remind`. Keep the
   unfocused and already-waiting cases. The automatic cases stay as they are.

`test/runLoop.runner.test.ts`

6. Change the three existing "sends nothing" tests to expect the wake-up: before the first
   action, for all agents while paused with one pane dead, and for a missing action, an
   accepted action and a pending completion. Add a mismatched `action.md` to that last
   group. Keep their checks that cursors, lifecycle, credit and `complete` do not change.
   The first action still follows automatically.
7. In the paused all-agents test, the dropped agent also has an unfinished stale
   `action.md`. It receives exactly the wake-up, with no path or action ID, and the file is
   unchanged.
8. Add one paused all-agents case with two live panes in the same poll: one agent has an
   owed action, and the other has submitted and is waiting for peers with its completion
   file present. Expect one resend carrying the owed action ID and digest, and one wake-up.
   Their journal entries are `messageKind: "action"` with the `actionId`, and `"wake-up"`
   without one. The wake-up leaves that agent's lifecycle entry unchanged. Automatic credit
   for both agents and the completion bytes are unchanged.
9. Steering text is typed once while paused and with no owed action, without changing
   credit, holds or delivery state. A steer followed by `n` keeps that order.

`test/runLoop.decisions.test.ts`

10. Change "guards the first owner copy": while automatic `nudge` refuses, the owner's `n`
    goes through `remind`, records `firstSend`, spends no credit and is not repeated. The
    `remind` stub must call `onBegin`. The "blocks an unproven or used Antigravity launch"
    cases must still pass unchanged.
11. A wake-up and steering text are refused for a reviewer whose review is unsent, its
    session stays unused, and another selected agent still receives the message.

`test/runLoop.workflow.test.ts`

12. The case near line 882 expects "nothing sent" when a completion arrives first. It has
    no terminal, so it now expects the `terminal-unavailable` report.

`test/interactive.test.ts`

13. `/steer! text` opens the menu and passes the text to one agent or all, without calling
    `steer`. A blank `/steer!` shows usage. `/steer text` still only queues.

`test/cli.test.ts`

14. Both start forms with `--pause` are paused before `startEffects` runs, skip the first
    tick and print how to continue. After release, the normal loop runs. An existing issue
    refuses the flag. The existing unflagged tests cover the automatic start.

Run every changed file in full, then lint and types:

```sh
pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/interactive.test.ts test/runLoop.runner.test.ts test/runLoop.decisions.test.ts test/runLoop.workflow.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts
pnpm lint
pnpm typecheck
```

## Alternatives Rejected

- **Colour fix only.** The next colour change would stop the first action again.
- **Space test only.** It adds a key to every normal start, and the check before a review
  restart may not type.
- **Match the hint's words.** An owner can type the same words. An existing test protects
  that case.
- **Pause every fresh start.** Unattended starts would wait forever, and many fixtures
  expect a running issue.
- **Publish the first action during the pause.** It breaks the observation-only pause, and
  the wake-up removes the reason for it.
- **Make plain `/steer` immediate.** It would interrupt working agents, and each would get
  the text twice.
- **Use `renderNudgeText` as the wake-up.** Its text tells the agent to execute a file that
  may be missing, finished or withdrawn. Adding "if it exists and is unfinished" does not
  help a dropped agent.
- **Drop the final-review session checks for `n`.** They protect which session does the
  review.

## Risks and Mitigations

- **A lone Space may not clear a future suggestion.** Coord then refuses as it does today,
  and `n` still works.
- **The Space test touches a real draft.** It adds at most one space per distinct text and
  never presses Enter. The issue accepts this. An owner who pauses while typing can get
  one space for each distinct text a poll sees.
- **`90` could later be used for typed text.** Logs show typed text in the default colour,
  and mixed content is still a draft.
- **A forced send can answer a dialog, join a draft or interrupt a turn.** Claude's submit
  keys include Escape, and Enter can approve a Grok permission. The issue leaves this to
  the owner. Help and docs will say so plainly.
- **A forced first review copy can join a draft or be lost on a splash screen.** The owner
  can press `n` again. `firstSend` only stops automatic repeats.
- **A held start can be forgotten.** It happens only on request, and both the start message
  and `coord status` show the pause.

## Conclusion

Recognize the hint's new colour, test unknown Antigravity text with one harmless Space,
make `n` always type, add `/steer!` for immediate guidance, and add an opt-in `--pause`
for fresh starts. This covers the issue and the owner's correction with no new files or
saved fields, and keeps automatic draft protection and the final-review session checks.

## Review Dispositions

All ballots are from commit `0e2cc250642cb8f2e3b06604360496ba5cf87ff9`.

### Required changes

| Change | Disposition |
| --- | --- |
| [ballot:codex#1] | Incorporated in C with tests 6 and 7: a verified owed action is resent, and anything else gets a wake-up that names no file. |
| [ballot:codex#2] | Incorporated in tests 6, 8 and 12, the file list, and the forced-input warning in help and docs. |
| [ballot:codex#3] | Incorporated in E and test 14. |
| [ballot:codex#4] | Incorporated in B and tests 2 to 4. |
| [ballot:codex#5] | Incorporated in C and D, with tests 10 and 11. |
| [ballot:claude#1] | Incorporated in C and test 6. |
| [ballot:claude#2] | Incorporated in C with tests 6 to 8, with one wording change. It asked for text that runs the file if it exists and is unfinished. That is unsafe for a dropped agent, so the text no longer mentions the file. The journal entry is as requested. |
| [ballot:claude#3] | Incorporated in E, with the flag named `--pause` because two other ballots chose that name. |
| [ballot:claude#4] | Incorporated in B step 4 and test 3. |
| [ballot:claude#5] | Incorporated in B: trimmed text per target, cleared when the box is empty. |
| [ballot:claude#6] | Incorporated in B's conditions and test 4. |
| [ballot:claude#7] | Incorporated in A and test 1. |
| [ballot:claude#8] | Incorporated in C and D, with tests 5, 10 and 11. |
| [ballot:claude#9] | Incorporated in D, with tests 9 and 13. |
| [ballot:claude#10] | Incorporated in the file list and tests 6, 12 and 14. |
| [ballot:claude#11] | Incorporated in tests 2 to 4. |
| [ballot:claude#12] | Incorporated in the test commands. |
| [ballot:claude#13] | Incorporated in the file list, Risks, and Reuse and Scope. |
| [ballot:grok#1] | Incorporated in C and test 6. |
| [ballot:grok#2] | Incorporated in E and test 14. `initialCursors` is unchanged. |
| [ballot:grok#3] | Incorporated in A and B, with tests 1 to 3. |
| [ballot:grok#4] | Incorporated in D, with tests 11 and 13. |
| [ballot:grok#5] | Incorporated in C and D, with test 5. |
| [ballot:grok#6] | Incorporated in the file list and tests 6 and 12. |
| [ballot:antigravity#1] | Incorporated in E and test 14, including the skipped first tick. |
| [ballot:antigravity#2] | Incorporated in C, using its assignment-independent check-in, with tests 6 to 8 and 12. |
| [ballot:antigravity#3] | Incorporated in B and test 3. |
| [ballot:antigravity#4] | Incorporated in B's conditions and test 4. |
| [ballot:muse#1] | Incorporated in C and test 6, except the wording. `renderNudgeText` with `resend` still tells the agent to execute a file that may be missing or withdrawn, so the neutral wake-up is used. |
| [ballot:muse#2] | Incorporated in E and test 14. |
| [ballot:muse#3] | Incorporated in B and test 3. |
| [ballot:muse#4] | Partly incorporated. All the named session checks, `orderAgentAction`, `reserveReviewPrompt` and the steering refusal stay (C, D, tests 10 and 11). The empty-composer check before `n` is rejected: it is the veto that refused the owner in 328 sequence 370, and the issue accepts a damaged prompt. A used session is still blocked by `reviewSendProblem`. Automatic review sends keep the check. |
| [ballot:muse#5] | Incorporated in the test commands, with the workflow file added. |

### Verification round 1

Ballots are from commit `6a0808f334a06e3d68210e372b3ab3e5161fb469`. Antigravity, claude, grok
and muse approved with no required changes. Claude's note about when to record a tested text
is in B step 2.

| Change | Disposition |
| --- | --- |
| [verification-1:codex#1] | Incorporated in C: `n` still always sends, the wake-up is independent of `action.md`, and only verified owed work gets the executable resend. Test 7 covers a dropped agent with an unfinished stale file. The wording change is explained at `ballot:claude#2`. |
| [verification-1:codex#2] | Incorporated in test 8: two live agents in one paused poll, with every requested assertion. |

### Review findings about this plan

- **codex `1efe2e183e65da1c6e53e740df8acb57d50a3f04`:** R1 (forced `n`) is in C. R3 (start
  order) is in E. R5 (`BSpace`) is in B. R2, R4 and R6 concern other plans. Their points on
  a safe fallback text, explicit forcing and the CLI test config are in C, D and Tests.
- **muse `8e5450a09f3c21be24526645dc54bc5c28fa671a`:** Finding 7 (start window) is in E.
  Finding 8 (composer check on the first review copy) is rejected for the reason given at
  `ballot:muse#4`; test 10 covers the boundary. Finding 13 names other plans but also applies
  here. It is rejected because the owner decides when to force a send; the consequence will
  be documented, and automatic Grok sends keep every check (test 5). Finding 14 supports A.
- **claude `7a26f5626f4f7201b1a4bc7fbb39a0a400b30556`:** Finding 1 (forced `n`) is in C.
  Finding 16 (start hold) is in E. The points on steering an unsent reviewer, a safe
  message and repeated tests are in D, C and B.
- **grok `38dfaa287c1ebfd6ea15edc9ee5cde9372b8318f`:** The start window finding is in E as an
  opt-in flag. Holding every start is rejected because unattended starts would stall. The
  finding on `n` without an owed action is in C.
- **antigravity `9463873313aeef125424153273feeb2382d740f3`:** Finding 1 (start hold) is in E for
  the two local commands. The `coord remote` option is deferred: the issue does not ask for
  it, and `coord start N --pause` can be run on the host before connecting. Finding 2 (forced
  `n`) is in C. Finding 3 (`BSpace`) is in B. Finding 4 (review mock and empty first row) is
  in B and test 4.
