# Plan: issue 374, Antigravity's startup suggestion and forced owner input

## Evidence and Diagnosis

The issue makes three requests. Each was checked against baseline `551f7dc8` and
the saved runtime of issues 328 and 340 (Antigravity CLI 1.6.5).

**1. The suggestion is mistaken for a draft.** Both runs journaled
`nudge-deferred` with `antigravity-composer-not-ready` for the first action
(328 sequence 27, 340 sequence 17). 328 did so again when the CLI restarted for
the final review (sequence 369). The terminal logs show what was painted:

```text
ESC[94m>ESC[m ESC[90mAccept-edits mode: file edits auto-approved (shift+tab to cycle)ESC[m
```

`composerLineEmpty` (`src/tmux.ts:125`) recognizes this hint only in palette
colour `38;5;103`. The same words are now painted in bright black, `90`, and the
code clears `foreground` for every `90`-`97`. So the hint reads as typed text.

The logs also support the owner's Space idea. The first typed key is followed by
`ESC[K`, which erases the whole hint, and typed text has the default colour.
A lone Space was not observed, only printable keys (`r` and `I`).

**2. `n` is not always forced.** It goes through automatic screen checks in two cases:

- The first copy of a final review to a restarted Antigravity calls `nudge`
  instead of `remind` (`src/runLoop.ts:1383`). In 328 the owner's own `n` was
  refused there with `antigravity-composer-not-ready` (sequence 370).
- Grok reminders use `deliverGrok`, which keeps every automatic check
  (`src/tmux.ts:2622`).

**3. `/steer` cannot be forced.** It only queues text for the next cohort.

Typing directly into an agent's window before its first action already works.
Coord refuses trust dialogs and drafts without charge and retries on later polls.
So no start barrier is needed.

## Proposed Behaviour

### A. Recognize the current hint

In `composerLineEmpty`, record `90` as the foreground instead of clearing it. For
Antigravity, accept `5;103` or `90` as placeholder colours. Other vendors compare
against their own exact values, so they are unaffected. This one function also
serves `idleScreenProblem`, so the final-review restart and its first send are fixed.

### B. Test unknown text with one Space

This covers the next restyling, and a hint that wraps in a narrow window. In
`TmuxController.nudge`, act only if all of these hold:

- the agent is Antigravity;
- the first check refused with `antigravity-composer-not-ready`;
- `ruledComposer` finds the closed box, so the turn, trust, verify and dialog
  checks in `harnessPromptReadiness` have already passed;
- this same box text has not already failed the test.

Then:

1. Run `injectionGate` again and send `Space` through `sendKey`, passing
   `options.review` so a review pane keeps its identity check.
2. Wait `NUDGE_AFTER_TEXT_MS` and recapture, up to three times, until `proofRefusal`
   passes.
3. If it passes, continue into the existing 2.5-second wait, recapture and send.
   The Space stays in the box. `wholePromptPending` ignores whitespace, so
   submit-only recovery and the review's check before Enter still match.
4. Otherwise the text is a real draft. Run the gate again, send `BSpace` to remove
   the Space, remember the box text for that target, and return the original refusal.

The memory is a private `Map` from target to box text. Without it, coord would
press two keys in the owner's draft on every poll. It is not saved: a restarted
coord may test once more. Neither key submits anything, so neither calls
`reserveSend`, like the existing Space that focuses Grok.

If the owner types at that moment, a character may be lost. The issue accepts this.

### C. `n` always reaches the terminal

- **Grok:** `remind` stops using `deliverGrok` and takes the same path as other
  vendors. It keeps two conveniences that are not vetoes: Space first if
  `grokAwaitsFocus`, and Enter alone if `grokComposerHolds` this exact text.
  Automatic Grok sends keep every check.
- **First review copy:** `sendOwnerReminder` drops the `nudge` branch. It still calls
  `orderAgentAction` first, then `remind` with the review pane. `begin` still
  records `firstSend`, so coord never sends that copy again by itself.

`reviewSendProblem` and `reviewTerminalProblem` stay. They do not judge whether the
prompt is safe. They stop a review reaching the wrong or an already used session.

### D. `/steer! <text>` sends now

`/steer <text>` keeps its queue. `/steer! <text>` opens the menu that `n` uses
(each agent, or all) and types the text on the next poll, including during turns,
pauses and holds.

- `reminders()` items become `request(text?: string)`, and queued requests carry the
  optional text.
- With text, `sendOwnerReminder` needs no owed action. Its authority check covers the
  issue session, the agent's configuration, and that the issue is still open. It does
  not compare the assignment, because the text does not depend on it.
- It never calls `markActionInjected` or `reserveReviewPrompt`, and spends no credit.
- The journal reuses `nudged` and `nudge-deferred` with `messageKind: "guidance"` and
  the text, without `actionId`. Analytics skip events that have no `actionId`, so
  response times are unaffected.
- **One refusal:** an agent whose assigned final review has not been sent yet. Text
  would mark that new session as used and block its review. The message says to press
  `n` first. Once the review is sent, the checks kept in C apply.

## Exact File List to be changed or deleted

- `src/tmux.ts`: hint colour (A), Space test (B), Grok owner path (C).
- `src/runLoop.ts`: first review copy (C); optional text in `reminders` and
  `sendOwnerReminder` (D).
- `src/interactive.ts`: parse `/steer!`, share the agent menu with `n`, update help.
- `src/cli.ts`: the `reminders` type and help text.
- `src/terminal.ts`: the `nudge` and `remind` contract comments.
- `test/tmux.test.ts`
- `test/runLoop.runner.test.ts`
- `test/runLoop.decisions.test.ts`
- `test/interactive.test.ts`
- `docs/readiness-policy.md`: hint colours, the Space test, and the removed Grok and
  first-review exceptions.
- `docs/coord-driver.md`: controls table and the `/steer` section.

No file is deleted.

## Exact file list to be created

None.

## Reuse and Scope

- **Screen parsing:** `composerLineEmpty`, `ruledComposer`, `harnessPromptReadiness`,
  `proofRefusal`, `grokAwaitsFocus`, `grokComposerHolds`.
- **Sending:** `injectionGate`, `sendKey`, `typeAndSubmit`, `resolveNudgeKeys`,
  `NUDGE_AFTER_TEXT_MS`.
- **Owner requests:** the `ownerReminders` queue, `ownerAttemptsThisTick`,
  `orderAgentAction`, `reserveReviewPrompt`, `reviewSendProblem`,
  `reviewTerminalProblem`, and the `n` menu with its "All agents" entry.
- **Test helpers:** `agyPane` and the issue 294 `nudge` helper, the Grok `deliver`
  helper, `safetyFixture`, `restartedAgy`, and the console `fixture`.

There are no new files, dependencies, saved state, configuration or journal event
types. Polling, send budgets, holds, reservations and queued guidance keep their
current behaviour.

## Tests

All cases join existing files and use fake terminals. None needs a new Git fixture.

`test/tmux.test.ts`

1. Add the measured `ESC[90m` hint to "handles an Antigravity box holding %s",
   expecting a full send with no Space. Add typed text after that hint, expecting a
   refusal. The first fails today.
2. Unknown suggestion: a stateful pane clears its box on Space. Expect `Space`, the
   text, `Enter`, and one reservation. Fails today.
3. Real draft: the pane keeps its text. Expect `Space`, `BSpace`, the original refusal
   and no reservation. A second call on the same controller sends no keys; changed
   text is tested again.
4. The existing trust, verify, running-turn and menu cases must still send no keys.
   Existing draft cases that expect no keys now expect `Space`, `BSpace`.
5. Grok: change the owner halves of the existing cases. A draft, a running turn and a
   permission screen no longer stop `remind`. Keep the unfocused and already-waiting
   cases. The automatic halves stay as they are.

`test/runLoop.decisions.test.ts`

6. Change "guards the first owner copy" so automatic `nudge` keeps refusing while the
   owner's `n` goes through `remind`, records `firstSend`, spends no automatic credit
   and is not repeated by coord. The `remind` stub must call `onBegin`. The existing
   "blocks an unproven or used Antigravity launch" cases must still pass unchanged.
7. `/steer!` text to a reviewer whose review is unsent is refused and leaves the
   session unused.

`test/runLoop.runner.test.ts`

8. A request with text is typed exactly once while paused and with no owed action.
   Send credit, holds and the action's delivery state do not change, and the journal
   entry has `messageKind: "guidance"` and no `actionId`.

`test/interactive.test.ts`

9. `/steer! text` opens the menu and passes the text to the chosen agent, or to all,
   without calling `steer`. `/steer text` still only queues.

The implementer runs the four changed files in full:

```sh
pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/interactive.test.ts test/runLoop.runner.test.ts test/runLoop.decisions.test.ts
```

Also run `pnpm lint` and `pnpm typecheck`.

## Alternatives Rejected

- **Colour fix only.** It is the smallest fix for today's screen, but the next colour
  change would stop the first action again.
- **Space test only.** It would press an extra key on every normal start, and would not
  fix the final-review restart check, which must not type.
- **Match the hint's words.** An owner can type the same words. An existing test
  protects that case.
- **Ask the owner to confirm before every run.** It would stop unattended starts, and
  typing in the agent's window already works while coord waits.
- **Make `/steer` immediate.** It would remove the queue that gives every agent in a
  cohort the same guidance.
- **Drop the final-review session checks for `n`.** Those protect which session does
  the review, not the prompt.

## Risks and Mitigations

- **A lone Space may not clear a future suggestion.** Coord then removes the Space and
  refuses as it does today. The owner can still press `n`.
- **The Space test touches a real draft.** It runs once per distinct text, adds and
  removes one character at the cursor, and never presses Enter.
- **`90` could be used for typed text later.** Logs show typed text in the default
  colour, and mixed content is still a draft because every visible part must be a
  placeholder.
- **A forced send can answer a dialog, join a draft or interrupt a turn.** Claude's
  submit keys include Escape, and Enter can approve a Grok permission. The issue
  leaves this to the owner. Help and docs will say so.
- **A forced first review copy may be lost on a splash screen.** `firstSend` stops an
  automatic repeat, but the owner can press `n` again.

## Conclusion

Recognize the hint's new colour, test unknown Antigravity text with one reversible
Space, let `n` bypass screen checks for every agent, and add `/steer!` for immediate
guidance. This covers the three requests with no new files or saved state, and keeps
automatic draft protection and the final-review session checks.
