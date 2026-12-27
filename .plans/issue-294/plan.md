# Plan: issue 294, Antigravity readiness after the splash scrolls off

## Problem and Evidence

`harnessPromptReadiness` accepts an Antigravity pane only when `Antigravity`,
`Gemini` or `accept-edits` is visible somewhere in it. Issue 290 stalled for ten
hours because an idle pane contained none of them.

I replayed terminal logs of finished issues in private tmux servers and captured
frames with coord's own `capture-pane -ep -S -40` arguments: 1,604 Antigravity frames
(issues 299, 307, 312, 313; `agy` 1.6.4) and 603 Codex frames (307, 312, 313). I also
built this revised design in a scratch copy and ran every frame through its real
`nudge`. Some frames were cut mid-repaint, so these are frame counts, not deliveries.

| Antigravity screen | Frames | Shipped check | This design |
| --- | --- | --- | --- |
| Spinner row on screen (turn running) | 1,510 | ready on 1,469 | refused on all 1,510 |
| Empty prompt, no spinner | 35 | ready | sent |
| Text in the prompt box, no spinner | 15 | ready | refused as a draft unless it is this action's prompt |
| Partial repaint, no complete box | 44 | ready on 41 | refused; none repeated unchanged |
| Issue 290 pane (from the issue text) | 1 | not ready | sent |

Findings that shape the design:

1. **The `>` box stays painted during a turn.** A `>` row between rules is necessary
   but does not show that the agent is idle.
2. **The spinner row holds any text**, such as `⣷ Reading file...` or
   `⣻ 5/7 steps · …`. The shipped check knows only three words.
3. **A menu can sit below an empty box.** Issue 313 had a quota menu there with
   `> Upgrade to AI Ultra` selected. Enter would have chosen it.
4. **Idle rows below the box** are the status line and, with background work, `●` task
   rows, another rule, then the status line. None starts with a selection cursor.
5. **`ready` comes before `Stop`** by 7 to 19 seconds in all 22 cases I checked, and
   Antigravity's status line then overwrites `lastEvent`, so the `Stop` is lost.
6. **Codex had no box in these logs.** Every prompt captured was unboxed, so a
   rule that needs a closed box would not have helped there. Its dim placeholder
   appeared in 549 of the 550 frames where nothing was typed.
7. **Codex's live row also holds any text**, such as
   `• Reviewing parser consistency (2m 39s • esc to interrupt)`.

The `coord lifecycle` footer is coord's own optional text and is not evidence.

## Design

### 1. Recognize the Antigravity prompt (`src/tmux.ts`)

- `antigravityComposer` takes the **last** row starting with `>`, directly between two
  rows matching the existing `CODEX_RULE` characters, with wrapped rows indented by two
  spaces. It returns the box's rows and the rows above it.
- `antigravityTurnChrome` is true when one of the last 16 rows above the box (or of the
  pane, when there is no box) starts with a braille spinner glyph and a space, or is a
  live `Thinking` line. The farthest measured spinner was nine rows up. Rows before the
  last code fence are ignored, and a quoted or bulleted example does not match.
- `antigravityPrompt` accepts a recognized box, or an exact bare `>` as the last `>` row
  while a vendor name is visible (the older layout). Either way it refuses when a row
  below starts with a selection cursor (`> ❯ › ▶ ➤ →`) followed by text.
- `harnessPromptReadiness` keeps its order: trust dialog, turn chrome, verify overlay,
  prompt. `esc to cancel` and the existing three words still block as they do today.
- `paneHasBusyIndicator` also uses `antigravityTurnChrome`, so the watchdog does not try
  a resend during a turn.

### 2. Protect unsent text (`src/tmux.ts`, `src/terminal.ts`)

- A recognized box holding other text is refused with a new
  `antigravity-composer-not-ready`.
- Enter alone is sent only when the box's own rows equal the complete current normal or
  resend message (path, ID and digest), ignoring wrap whitespace. This generalizes
  `musePromptPending`. A draft that quotes the ID or a prompt with an old digest is
  refused, and an ID in the footer does not count.
- If an action is refreshed under the same UUID, its digest changes, so an older unsent
  prompt is refused and left intact without a charge. The message tells the owner to
  inspect the terminal and clear that text. It does not suggest `n`, because an owner
  reminder would be typed after it.
- Pending-prompt matching for Claude and Codex does not change.

### 3. Record evidence that a session is idle (`src/agentLifecycle.ts`)

- Add `idleEvidence` with two nullable times, `readyAt` and `turnEndedAt`, both null by
  default. `recordAgentReady` sets the first. A `Stop` that names its session sets the
  second and keeps the first value when repeated. They may arrive in either order.
- Both are cleared by a send, a session start or end, or a changed session. A prompt,
  tool hook or failed turn clears `turnEndedAt`. Status renders of the same session
  change nothing.
- If `ready` was consumed before any hook named the session, a first `Stop` may name it,
  because the last send cleared older evidence. Any other first sighting clears the
  evidence, since it could be a restarted process. So session A's `ready` never combines
  with session B's `Stop`, and older files without the field show no evidence.
- `hookIdleSince(entry, cursor)` returns the later time only with a known session,
  healthy state, no open tool call, a ready ID matching the cursor's current or last
  accepted action, and the current action still unsent and unfinished. A retired session
  cannot be current, because its events are already ignored.
- The field is not named `stoppedAt`: an existing test requires that old key to be
  dropped. Ordinary ready-file authorization does not change.

### 4. Tolerate display drift in an idle session (`src/tmux.ts`, `src/runLoop.ts`)

- `nudge` options gain `hookIdle?: () => boolean`. `deliver` passes a function that
  rereads the lifecycle file, checks the action digest, and is always false for a resend.
- The strict check always runs first. Only `antigravity-no-prompt`, `claude-no-prompt`
  and `codex-composer-not-ready` can be excused, and only while the expected vendor
  process is in the foreground. If the configuration names no process, the default from
  `agentHarnessProcess` is required.
- **Antigravity and Claude:** the last input marker must be empty. Claude's dim (SGR 2)
  suggestion counts as empty; any normal text does not. The next row must not be
  indented, since it could be a wrapped draft.
- **Codex:** `codexDriftTail` also runs when strict parsing returned a composer that
  wrongly includes the rule or footer. The prompt must end at a rule matching the top
  one in width and column or, without a box, show the dim placeholder. At most two
  indented rows may follow. The same parsed rows decide emptiness, pending text and Vim
  Normal mode.
- All three refuse a menu cursor, a question or key names below the prompt, and any row
  containing `esc to interrupt` in the eight rows above it.
- The function is called again after the 2.5-second Antigravity wait and synchronously
  before the reservation. If evidence is gone, the original refusal is returned with no
  keys and no charge. A send that relied on it is journaled as `hook-idle`.
- Grok and Muse are unchanged. They report no `Stop`.

### 5. Report the contradiction (`src/runLoop.ts`)

- When a refusal that is not from the pane gate has lasted one minute for a hook-idle
  agent, log one line, and repeat it every three minutes while it lasts:
  `[WARN] Issue 294: antigravity reported idle 5 min ago (ready receipt and Stop hook, no open tool calls), but its screen check still refuses delivery: antigravity-no-prompt (antigravity 1.6.4). Inspect its terminal and clear any text or menu there. If its prompt is empty and idle, the CLI's display may have changed: press n and select antigravity, then report this code and version.`
- Version: the current session's containment probe when present and not `unknown`; then
  the launch version that `coord start` already records, labelled `at issue start`; then
  `version unknown`. Output is limited to 80 printable characters. No CLI is run.
- Journal one `nudge-deferred` event per action and code, using the existing `eventId`
  deduplication. The cadence is kept in memory, so a restart may repeat the line once.
  The cursor-state schema does not change.
- Add the `DEFERRAL_RATIONALE` sentence for the new code.

## Exact File List to be changed or deleted

No files are deleted.

- `src/tmux.ts`: the Antigravity parser, turn chrome, prompt and draft checks; the
  relaxed checks; the evidence recheck in `nudge`.
- `src/terminal.ts`: the new refusal code and the `hookIdle` option.
- `src/agentLifecycle.ts`: `idleEvidence` and `hookIdleSince`.
- `src/runLoop.ts`: pass the evidence function; add the rationale, version and warning.
- `docs/readiness-policy.md`: the rules above, stale text after a same-UUID refresh, the
  new code, the warning, and that `Stop` still authorizes no send.
- `test/tmux.test.ts`: parser, guard and `nudge` cases.
- `test/agentLifecycle.test.ts`: evidence lifetime.
- `test/runLoop.recovery.test.ts`: issue 290 delivery, drift and the warning.
- `test/support/runLoopFixture.ts`: give the shared `IDLE_PANE` a real `>` row. Today
  its only `>` ends a `❯` line. Its importers need no edits.

## Exact file list to be created

None. Every change fits an existing module and an existing test file.

## Reuse and Scope

Reused code: `paneLines`, `stripAnsi`, `inFlightStatusLine`, `CODEX_RULE`,
`COMPOSER_LINE`, `composerLineEmpty` (extended to Claude's dim suggestion), `codexTail`,
`codexComposerEmpty`, `musePromptPending` (generalized), `renderNudgeText`,
`injectionGate`, `harnessLooksReady`, `agentHarnessProcess`, `journalDeferral`,
`appendJournal`, `OBSERVATION_INTERVAL_MS`, `SCROLLBACK_REMINDER_MS`,
`start.agentVersions` and the stored containment probe.

Reused tests: `promptFor`, `runnerWithPrompt` and `boxedCodexPane` in
`test/tmux.test.ts`; `entry()` in `test/agentLifecycle.test.ts`; `safetyFixture` with its
`stop()`, `quiet` and `onCapture` controls, and `nextAction`, for the run loop. No new
test needs a real Git repository, remote, clone or tmux server.

Unchanged: what authorizes a send, the four-send budget, spacing, holds, the
Antigravity recapture, key layout, owner reminders and polling order.

Out of scope: a Claude draft check on the ordinary path, treating the quota menu as a
usage wait, `coord status` output, and the older text in `docs/coord-driver.md`.

## Tests

Focused command while developing:
`pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/agentLifecycle.test.ts test/runLoop.recovery.test.ts test/runLoop.delivery.test.ts test/runLoop.runner.test.ts test/runLoop.workflow.test.ts test/ownerAttention.test.ts`.
The commit hook runs `pnpm check:fast`. The coordinator owns `pnpm check`.

In the scratch copy, the 485 existing tests in nine related files pass with this design.
I also ran 58 trial cases covering the list below: all pass with it, and 34 fail on the
current source. **(fails today)** marks groups containing those; the rest are guards.

In `test/tmux.test.ts`, as compact tables:

1. **(fails today)** The exact issue 290 pane is ready, also with another footer, no
   footer, heavier rules, and background-task rows with their divider.
2. **(fails today)** With the box painted, `⣷ Reading file...`, a thought summary and a
   spinner above a seven-step list are `antigravity-turn-chrome`, and the watchdog
   reports busy. A spinner that appears at the recapture blocks without a charge. Fenced
   and bulleted examples stay ready.
3. `Thinking…`, `Working…`, `esc to cancel`, the verify overlay and the trust dialog keep
   their codes with the box painted.
4. **(fails today)** `antigravity-no-prompt` for launcher output containing
   `version <26.12.1>`, the measured quota menu, and permission menus using `▶` or `❯`
   below an empty box.
5. **(fails today)** A draft, a quoted action ID and an old digest are refused with no
   keys and no charge. The exact wrapped normal and resend messages get Enter only. An ID
   in the footer of an empty box does not count as pending.
6. **(fails today)** Antigravity and Claude drift is refused without evidence and sent
   with it. Still refused with it: an indented draft, a menu, a question, normal text, a
   mix of dim and normal text, no marker, and a live turn. A shell in the foreground with
   no configured process is refused, as is evidence lost after the wait or just before
   the reservation. Claude's dim suggestion does not block the ordinary path, which is
   the one used at JOIN and later handoffs.
7. **(fails today)** Codex with `87% window remaining` and `? for help` is sent with
   evidence, boxed and unboxed, with Vim Normal keys when shown, and Enter only for its
   own prompt. Wrapped drafts, a blank first row with a continuation, dialog and menu
   rows, and a live row with other text are refused.

In `test/agentLifecycle.test.ts`:

8. **(fails today)** Both orders of `ready` and `Stop` give evidence. It survives status
   renders and a repeated `Stop`. Tools, prompts, sends and session changes clear it. A
   first `Stop` may name the session; a first status render may not. Session A's `ready`
   with session B's startup and `Stop` gives none until B writes its own.

In `test/runLoop.recovery.test.ts`, "ready-driven delivery and stall watchdog":

9. **(fails today)** Issue 290 end to end: send, `ready`, `Stop`, status render, next
   action, scrolled pane. The new action is sent exactly once.
10. **(fails today)** A drifted pane is sent once. If a tool hook arrives during the
    recapture, nothing is sent or charged.
11. **(fails today)** An unrecognizable screen sends nothing and warns after one minute,
    then after three more, with one journal event, and delivers when the prompt returns.
    The version comes from the probe, then the launch record when the probe is missing or
    `unknown`, then `version unknown`. Without `Stop` there is no warning.

## Alternatives Rejected

- **Accept any `>` between rules, or add more busy words.** The box is visible during
  turns and the spinner text is open-ended.
- **Skip the screen check when hooks say idle.** An owner can leave a menu or draft open
  in an idle session, and Enter would act on it.
- **Require a closed box for Codex.** The Codex sessions I measured draw none.
- **Treat `ready` alone, or `lastEvent`, as idle.** The first is written before the turn
  ends and the second is overwritten.
- **Factor out the permission matcher in `ownerPaneFacts`.** It needs a selected row
  that starts with one of the same cursors, so refusing every such row below the prompt
  covers all its cases there and the quota menu, which it misses.
- **Send automatically after a timeout.** That turns an unknown screen into keystrokes.

## Risks and Mitigations

- **A new spinner glyph would make a running turn look idle.** The word list and
  `esc to cancel` still apply, and a send still needs its usual authorization and two
  clean captures 2.5 seconds apart.
- **Antigravity could start painting placeholder text in its box.** None appeared in any
  frame. It would be refused as a draft, and the warning would name it.
- **A new prompt glyph or an extra Codex footer row still blocks delivery.** That is
  deliberate: the screen is unknown, so the owner is warned instead.
- **Sends that used to land late in a turn now wait for it to end.** The next poll
  sends them.
- **A late tool hook could clear the evidence.** Only the relaxation and the warning are
  lost; the strict check, which now accepts the real pane, still applies.
- **Evidence is mostly from `agy` 1.6.4.** The only 1.6.1 sample is the pane in the
  issue, which has the same box. The spinner was not observed on 1.6.1.
- **An older coord reads a newer lifecycle file.** Entries are not strict, so the
  unknown key is dropped.

## Conclusion

Replace the splash-text requirement with the prompt Antigravity really draws, paired
with spinner, menu and draft checks. Let current-session hook evidence excuse changed
status text for Antigravity, Claude and Codex, and recheck it just before typing. If an
idle agent is still refused, say so within about a minute, naming the code and version.
This covers all five acceptance criteria in nine existing files.

## Review Dispositions

Reviews:

- codex `c6adeced146e7c920a181e62453afc004cb8524a`
- antigravity `0466c72351a22eaa890d660fa46fe63b26be660a`
- claude `4d8519c46415600f027b9359cdbf1d6fdb8b223c`

### Required changes

| Change | Disposition |
| --- | --- |
| [ballot:antigravity#1] | Incorporated in Design 1 (rule characters, fences, menus below the box), tests 1, 2 and 4. The permission matcher is not factored out: the cursor rule covers every case it could match there (see Alternatives). |
| [ballot:antigravity#2] | Incorporated in Design 4 and extended to the unboxed layout, test 7. |
| [ballot:antigravity#3] | Incorporated in Design 3 and 4, tests 6, 8 and 10. Retired sessions are excluded because their events are already ignored. |
| [ballot:antigravity#4] | Incorporated in Design 2, test 5. |
| [ballot:antigravity#5] | Incorporated in Design 4 and 5, tests 6 and 11. |
| [ballot:claude#1] | Incorporated in Design 5, test 11. |
| [ballot:claude#2] | Incorporated in Design 4, test 7. |
| [ballot:claude#3] | Incorporated in Design 2, test 5. |
| [ballot:claude#4] | Incorporated in Design 1, test 4, with the same note on the permission matcher as [ballot:antigravity#1]. |
| [ballot:claude#5] | Incorporated in Design 4, test 6. |
| [ballot:claude#6] | Incorporated in Design 3, test 8. Clearing the evidence on a session change replaces the proposed `freshSession` check and still lets the new session qualify by its own `ready` and `Stop`. |
| [ballot:claude#7] | Incorporated in Design 4, tests 6 and 10. |
| [ballot:claude#8] | Incorporated in Design 4, test 6. |
| [ballot:codex#1] | Incorporated in Design 1, test 2. |
| [ballot:codex#2] | Incorporated in Design 1, tests 1 and 4. There is no footer row limit for Antigravity. |
| [ballot:codex#3] | Incorporated where this plan decides whether Claude's prompt is empty, which is the relaxed path in Design 4. Test 6 covers dim, normal, mixed and wrapped text there, and the dim suggestion on the ordinary path used at JOIN and handoffs. |
| [ballot:codex#4] | Incorporated in Design 3, test 8. |
| [ballot:codex#5] | Incorporated in Design 4, test 7. |
| [ballot:codex#6] | Incorporated in Design 5, test 11. A probe from another session is ignored, and the launch version is labelled. |
| [ballot:codex#7] | Incorporated in Design 2 and the policy document, test 5. |

### Findings about this plan

| Finding | Disposition |
| --- | --- |
| codex 2 | Incorporated for the relaxed path. The ordinary Claude draft check is deferred: it is existing behavior the issue does not ask to change, and a mistake there would block healthy Claude sessions. Test 6 fixes that boundary. |
| codex 3 | Incorporated for Antigravity. Claude and Codex keep their matching, as [ballot:claude#3] and [ballot:antigravity#4] require. |
| codex 4 | Its spinner check is kept, with recapture and watchdog tests. |
| codex 5, 6, 7 | Incorporated in Design 3 and 4. |
| codex 8 | Incorporated in Design 4. |
| codex 9 | Incorporated in Design 5. |
| codex 1, 10, 11 | About antigravity's plan. The fixture edit from 1 is in the file list, and warnings here use only current, non-gate refusals as 10 asks. |
| antigravity 5 | Incorporated, as [ballot:antigravity#1]. |
| antigravity 6 | Codex drift and Claude's dim suggestion are incorporated. Dropping the empty-marker requirement is rejected, because a menu or draft could then receive Enter. Test 6 fixes that boundary. |
| antigravity 7, 8, 9 | Incorporated in Design 2, 3 and 1. |
| antigravity 10 | The version fallback is incorporated. A foreground mismatch is not a display contradiction, and the existing `[WAIT]` line already names it. `coord status` is deferred: the warning and journal event meet the criterion. One repeated line after a restart is accepted to avoid a state-schema change. |
| antigravity 1 to 4 | About codex's plan. The spinner, first-session and version points are covered above. |
| claude L1, L2, L3 | Incorporated in Design 5 and 4. |
| claude L4 | Deferred, as for antigravity 10. |
| claude C1 to C5, A1 to A4 | About the peer plans. This design avoids each of them. |
