# Plan: issue 294, Antigravity readiness after the splash scrolls off

## Problem and Evidence

`harnessPromptReadiness` accepts an Antigravity pane only when `Antigravity`,
`Gemini` or `accept-edits` is visible somewhere in it. Issue 290 stalled for ten
hours because an idle pane contained none of them.

I replayed terminal logs of finished issues in private tmux servers and captured
frames with coord's own `capture-pane -ep -S -40` arguments: 1,604 Antigravity frames
(issues 299, 307, 312, 313; `agy` 1.6.4), 603 Codex frames (307, 312, 313) and 1,904
Claude frames (11 issues). I replayed the startup of all five finished Antigravity logs
separately in fine steps. I also built this design in a scratch copy and ran every frame
through its real `nudge`. Some frames were cut mid-repaint, so these are frame counts,
not deliveries.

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
   appeared in 549 of the 550 frames where nothing was typed. In all 541 frames that
   show both, a blank row separates the prompt from the footer; in two of them Codex's
   startup animation had scattered braille dots over that row.
7. **Codex's live row also holds any text**, such as
   `• Reviewing parser consistency (2m 39s • esc to interrupt)`.
8. **Antigravity starts with a hint inside its box:** `> ` followed by `Accept-edits mode:
   file edits auto-approved (shift+tab to cycle)` in color 103 (SGR 38;5;103). It
   appeared in all five logs, and in the four checked in order it was still there when
   coord typed the first action. My previous version said no placeholder existed, because
   its samples were too coarse at startup, and would have refused every first send.
9. **Claude's box is measurable.** Its suggestions are always dim (SGR 2) and typed text
   never is. Of 1,904 frames, the shipped check sends on 1,871. The guard in Design 2
   refuses 111 of those: 14 where the owner was typing `/model`, and 97 holding a coord
   prompt, which gets Enter alone when it belongs to the current action.

The `coord lifecycle` footer is coord's own optional text and is not evidence.

## Design

### 1. Recognize the Antigravity prompt (`src/tmux.ts`)

- `ruledComposer` takes the **last** row starting with the given marker, directly between
  two rows matching the existing `CODEX_RULE` characters, with wrapped rows indented by
  two spaces. It returns the box's rows and the rows above it. Antigravity uses it with
  `>` and Claude with `❯`.
- `antigravityTurnChrome` is true when one of the last 16 rows above the box (or of the
  pane, when there is no box) starts with a braille spinner glyph and a space, or is a
  live `Thinking` line. The farthest measured spinner was nine rows up. Rows before the
  last code fence are ignored, and a quoted or bulleted example does not match.
- `antigravityPrompt` accepts a recognized box, or an empty last `>` row while a vendor
  name is visible (the older layout). In the older layout the next row must not be
  indented, because it could be a wrapped draft. Either way it refuses when a row below,
  after dropping a `│` or `┃` border as `ownerPaneFacts` does, starts with a selection
  cursor (`> ❯ › ▶ ➤ →`) followed by text.
- `harnessPromptReadiness` keeps its order: trust dialog, turn chrome, verify overlay,
  prompt. `esc to cancel` and the existing three words still block as they do today.
- `paneHasBusyIndicator` also uses `antigravityTurnChrome`, so the watchdog does not try
  a resend during a turn.

### 2. Protect unsent text (`src/tmux.ts`, `src/terminal.ts`)

- A recognized Antigravity or Claude box holding other text is refused with a new
  `antigravity-composer-not-ready` or `claude-composer-not-ready`. The check runs on every
  capture before typing, including Claude's final one.
- `composerLineEmpty` learns both measured hints: dim for Claude, color 103 for
  Antigravity. Any other visible text on the row, or a wrapped row, is a draft.
- A Claude screen without that exact box behaves as it does today.
- For Antigravity, Enter alone is sent only when the box's own rows equal the complete
  current normal or resend message (path, ID and digest), ignoring wrap whitespace. This
  generalizes `musePromptPending`. A draft that quotes the ID or a prompt with an old digest is
  refused.
- An action ID in the footer of an **empty** Antigravity box does not block the send: the
  full message is typed once. An owner's status line may show the current action, and
  refusing would stall every send. With a draft in the box, the same footer is refused.
- If an action is refreshed under the same UUID, its digest changes, so an older unsent
  prompt is refused and left intact without a charge. The message tells the owner to
  inspect the terminal and clear that text. It does not suggest `n`, because an owner
  reminder would be typed after it.
- Claude and Codex keep matching by action ID, but `pendingPromptInComposer` now looks
  only at their input rows. An ID shown below the input, in a status line or a reworded
  footer, was not typed. Today it sends Enter alone, which submits an owner's draft or
  spends a send on an empty prompt.
  - **Claude:** the rows of its recognized box. Without that box, matching is as today.
  - **Codex:** `codexInput` finds the end of the input: a rule matching the top one in
    width and column, or the dim placeholder. Otherwise the input ends at the first blank
    row after the marker, where a row holding only braille dots counts as blank. This
    limits only the ID match. The empty check still uses every row, so a draft with a
    blank line in it is still refused.
  - This decision comes before the Enter-only choice, with or without hook evidence.
  - A draft that quotes the current ID inside the input still gets Enter for these two
    vendors, as today. The ballots asked to keep that matching.

### 3. Record evidence that a session is idle (`src/agentLifecycle.ts`)

- Add `idleEvidence` with two nullable times, `readyAt` and `turnEndedAt`, both null by
  default. `recordAgentReady` sets the first. A `Stop` that names its session sets the
  second and keeps the first value when repeated. They may arrive in either order.
- Both are cleared by a send, a session start or end, or a changed session. A prompt,
  tool hook or failed turn clears `turnEndedAt`. Status renders of the same session
  change nothing.
- If `ready` was consumed before any hook named the session, a first `Stop` may name it,
  because the last send cleared older evidence. Any other first sighting clears the
  evidence, since it could be a restarted process.
- A receipt can also be read from disk after session B has replaced session A. So the
  existing `freshSession` flag must be false: a replaced session shows no evidence until
  it has been sent a prompt. That flag still authorizes its first send as today. Older
  files without the new field show no evidence.
- `hookIdleSince(entry, cursor)` returns the later time only with a known session that is
  not fresh, healthy state, no open tool call, a ready ID matching the cursor's current
  or last accepted action, and the current action still unsent and unfinished. A retired session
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
- **Antigravity and Claude:** the last input marker must be empty apart from the vendor's
  measured hint, and the next row must not be indented. For Claude this path is reached
  only when no `❯` and no mode text is on screen, so the marker is a changed one, `>` or
  `›`. The guard in Design 2 is what protects the usual `❯` box.
- **Codex:** `codexDriftTail` also runs when strict parsing returned a composer that
  wrongly includes the rule or footer. It needs an end found by `codexInput` and at most
  two indented rows after it. The same parsed rows decide emptiness, pending text and Vim
  Normal mode.
- All three refuse a menu cursor, a question or key names below the prompt (borders
  dropped), and any row containing `esc to interrupt` in the eight rows above it.
- The function is called again after the 2.5-second Antigravity wait and synchronously
  before the reservation. If evidence is gone, the original refusal is returned with no
  keys and no charge. A send that relied on it is journaled as `hook-idle`.
- Grok and Muse are unchanged. They report no `Stop`.

### 5. Report the contradiction (`src/runLoop.ts`)

- When a refusal that is not from the pane gate has lasted one minute for a hook-idle
  agent, log one line, and repeat it every three minutes while it lasts:
  `[WARN] Issue 294: antigravity reported idle 5 min ago (ready receipt and Stop hook, no open tool calls), but its screen check still refuses delivery: antigravity-no-prompt (antigravity 1.6.4). Inspect its terminal and clear any text or menu there. If its prompt is empty and idle, the CLI's display may have changed: press n and select antigravity, then report this code and version.`
- Version: the containment probe when it belongs to the current session and is not
  `unknown`; then the launch version that `coord start` already records, labelled `at issue start`; then
  `version unknown`. Output is limited to 80 printable characters. No CLI is run.
- Journal one `nudge-deferred` event per action and code, using the existing `eventId`
  deduplication. The cadence is kept in memory, so a restart may repeat the line once.
  The cursor-state schema does not change.
- Add a `DEFERRAL_RATIONALE` sentence for each new code.

## Exact File List to be changed or deleted

No files are deleted.

- `src/tmux.ts`: the box parser, Antigravity turn chrome and prompt checks, both draft
  checks, the input rows used for pending text, the relaxed checks and the evidence recheck in `nudge`.
- `src/terminal.ts`: the two new refusal codes and the `hookIdle` option.
- `src/agentLifecycle.ts`: `idleEvidence` and `hookIdleSince`.
- `src/runLoop.ts`: pass the evidence function; add the rationales, version and warning.
- `docs/readiness-policy.md`: the rules above, stale text after a same-UUID refresh, the
  new codes, the warning, and that `Stop` still authorizes no send.
- `test/tmux.test.ts`: parser, guard and `nudge` cases.
- `test/agentLifecycle.test.ts`: evidence lifetime.
- `test/runLoop.recovery.test.ts`: issue 290 delivery, startup hints, drift and the
  warning.
- `test/support/runLoopFixture.ts`: give the shared `IDLE_PANE` a real `>` row. Today
  its only `>` ends a `❯` line. Its importers need no edits.

## Exact file list to be created

None. Every change fits an existing module and an existing test file.

## Reuse and Scope

Reused code: `paneLines`, `stripAnsi`, `inFlightStatusLine`, `CODEX_RULE`,
`COMPOSER_LINE`, `composerLineEmpty` (extended to both measured hints), `codexTail`,
`codexComposerEmpty`, `pendingPromptInComposer`, `freshSession`, `musePromptPending`
(generalized), `renderNudgeText`, `injectionGate`, `harnessLooksReady`, `agentHarnessProcess`, `journalDeferral`,
`appendJournal`, `OBSERVATION_INTERVAL_MS`, `SCROLLBACK_REMINDER_MS`,
`start.agentVersions` and the stored containment probe.

Reused tests: `promptFor`, `runnerWithPrompt` and `boxedCodexPane` in
`test/tmux.test.ts`; `entry()` in `test/agentLifecycle.test.ts`; `safetyFixture` with its
`stop()`, `quiet` and `onCapture` controls, and `nextAction`, for the run loop. No new
test needs a real Git repository, remote, clone or tmux server.

Unchanged: what authorizes a send, the four-send budget, spacing, holds, the
Antigravity recapture, key layout, owner reminders and polling order.

Out of scope: Claude layouts other than its measured box, treating the quota menu as a
usage wait, `coord status` output, and the older text in `docs/coord-driver.md`.

## Tests

Focused command while developing:
`pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/agentLifecycle.test.ts test/runLoop.recovery.test.ts test/runLoop.delivery.test.ts test/runLoop.runner.test.ts test/runLoop.workflow.test.ts test/ownerAttention.test.ts`.
The commit hook runs `pnpm check:fast`. The coordinator owns `pnpm check`.

In the scratch copy, the 485 existing tests in ten related files pass with this design.
I also ran 85 trial cases covering the list below: all pass with it, 50 fail on the
current source, and 4 fail on the previous version of this plan. **(fails today)** marks
groups containing cases that fail on the current source; the rest are guards.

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
   `version <26.12.1>`, the measured quota menu, and permission menus using `▶`, `❯` or a
   `│ ▶ 1. Yes │` frame below an empty box, with no keys and no charge, both without and
   with hook evidence. Idle task rows stay ready.
5. **(fails today)** A draft, a quoted action ID and an old digest are refused with no
   keys and no charge, also when the footer shows the current ID. The exact wrapped normal
   and resend messages get Enter only. An empty box above that footer gets the full
   message once. The measured startup box with its color-103 hint is sent once with one
   charge; the same words in the default color, or the hint plus normal text, are refused.
6. **(fails today)** Antigravity drift, and Claude drift with a `>` marker and no `❯`, are
   refused without evidence and sent with it, including Claude's dim suggestion. Still
   refused with it: an indented draft (with and without a vendor name, and at the
   recapture), a menu, a question, normal text, a mix of dim and normal text, no marker,
   and a live turn. A shell in the foreground with no configured process is refused, as is
   evidence lost after the wait or just before the reservation.
7. **(fails today)** Claude's measured `❯` box: empty or with the dim suggestion is sent; a
   draft, a mix, a wrapped draft and a draft that appears at the final capture are
   `claude-composer-not-ready` with no keys and no charge. Its own prompt gets Enter only.
   The same holds with the current ID in the status line below the box: an empty or
   suggestion box gets the full message once with one charge, and a draft is refused.
8. **(fails today)** Codex with `87% window remaining` and `? for help` is sent with
   evidence, boxed and unboxed, with Vim Normal keys when shown, and Enter only for its
   own prompt. Wrapped drafts, a blank first row with a continuation, dialog and menu
   rows, and a live row with other text are refused. An action ID only in the changed
   footer never sends Enter. An empty prompt is refused without evidence and gets the full
   message with it. A draft is `codex-composer-not-ready` with no keys and no charge either
   way, boxed or unboxed. A wrapped pending message above that footer still gets Enter
   only, with and without evidence.

In `test/agentLifecycle.test.ts`:

9. **(fails today)** Both orders of `ready` and `Stop` give evidence. It survives status
   renders and a repeated `Stop`. Tools, prompts, sends and session changes clear it. A
   first `Stop` after a send may name the session; a first status render may not. Session
   A's `ready` with session B's startup and `Stop` gives none, whether the receipt was
   recorded before B started or read from disk afterwards.

In `test/runLoop.recovery.test.ts`, "ready-driven delivery and stall watchdog":

10. **(fails today)** Issue 290 end to end: send, `ready`, `Stop`, status render, next
   action, scrolled pane. The new action is sent exactly once. Separately, the measured
   Claude and Antigravity hints on screen do not block JOIN or the next handoff.
11. **(fails today)** A drifted pane is sent once. If a tool hook arrives during the
    recapture, nothing is sent or charged.
12. **(fails today)** An unrecognizable screen sends nothing and warns after one minute,
    then after three more, with one journal event, and delivers when the prompt returns.
    The version comes from the probe, then the launch record when the probe is missing or
    `unknown`, then `version unknown`. A probe of 9.9.9 from another session with a launch
    version of 1.6.1 reports `1.6.1 at issue start` and never 9.9.9. Without `Stop` there is
    no warning.

## Alternatives Rejected

- **Accept any `>` between rules, or add more busy words.** The box is visible during
  turns and the spinner text is open-ended.
- **Skip the screen check when hooks say idle.** An owner can leave a menu or draft open
  in an idle session, and Enter would act on it.
- **Require a closed box for Codex.** The Codex sessions I measured draw none.
- **Treat `ready` alone, or `lastEvent`, as idle.** The first is written before the turn
  ends and the second is overwritten.
- **Factor out the permission matcher in `ownerPaneFacts`.** With borders dropped the same
  way, it needs a selected row that starts with one of the same cursors. Refusing every
  such row below the prompt covers its cases there and the quota menu, which it misses.
  None of the generated permission screens it matches read as ready.
- **Refuse any non-empty Claude prompt.** Only the measured box is certain enough. Other
  screens keep today's behavior, so a layout change cannot block healthy sessions.
- **Send automatically after a timeout.** That turns an unknown screen into keystrokes.

## Risks and Mitigations

- **A new spinner glyph would make a running turn look idle.** The word list and
  `esc to cancel` still apply, and a send still needs its usual authorization and two
  clean captures 2.5 seconds apart.
- **A vendor could restyle its hint, or add one in another color.** It would be refused as
  a draft. The `[WAIT]` line names the code at once, and the warning follows when hooks say
  idle. JOIN has no hook evidence, so there only the `[WAIT]` line appears.
- **A Codex layout without a blank row above its footer** would again count a footer ID as
  typed when an owner's draft is in an unboxed prompt, as today. No captured frame has it.
- **The Claude guard is new behavior.** It applies only to the measured box, and refused
  nothing but typed text in 1,904 frames from 11 issues.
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
with spinner, menu, hint and draft checks. Let current-session hook evidence excuse changed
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
| [ballot:antigravity#2] | Incorporated in Design 4 and extended to the unboxed layout, test 8. |
| [ballot:antigravity#3] | Incorporated in Design 3 and 4, tests 6, 9 and 11. Retired sessions are excluded because their events are already ignored. |
| [ballot:antigravity#4] | Incorporated in Design 2, test 5. |
| [ballot:antigravity#5] | Incorporated in Design 1, 4 and 5, tests 6 and 12. |
| [ballot:claude#1] | Incorporated in Design 5, test 12. |
| [ballot:claude#2] | Incorporated in Design 4, test 8. |
| [ballot:claude#3] | Incorporated in Design 2, test 5, except that an ID in the footer of an empty box is not a refusal; see [verification-1:codex#6]. |
| [ballot:claude#4] | Incorporated in Design 1, test 4, with the same note on the permission matcher as [ballot:antigravity#1]. |
| [ballot:claude#5] | Incorporated in Design 1 and 4, test 6. |
| [ballot:claude#6] | Incorporated in Design 3, test 9, now with the `freshSession` check it asked for. |
| [ballot:claude#7] | Incorporated in Design 4, tests 6 and 11. |
| [ballot:claude#8] | Incorporated in Design 4, test 6. |
| [ballot:codex#1] | Incorporated in Design 1, test 2. |
| [ballot:codex#2] | Incorporated in Design 1, tests 1 and 4. There is no footer row limit for Antigravity. |
| [ballot:codex#3] | Incorporated in Design 2 for the `❯` box and Design 4 for a changed marker, tests 6, 7 and 10. |
| [ballot:codex#4] | Incorporated in Design 3, test 9. |
| [ballot:codex#5] | Incorporated in Design 2 and 4, test 8, boxed and unboxed. |
| [ballot:codex#6] | Incorporated in Design 5, test 12. A probe from another session is ignored, and the launch version is labelled. |
| [ballot:codex#7] | Incorporated in Design 2 and the policy document, test 5. |
| [verification-1:claude#1] | Incorporated in Design 2, tests 5 and 10. |
| [verification-1:claude#2] | Incorporated in Evidence 8 and Risks. |
| [verification-1:claude#3] | Incorporated in test 5. |
| [verification-1:claude#4] | Incorporated in test 12. |
| [verification-1:codex#1] | Incorporated in Design 3, test 9: both receipt orders and the valid first `Stop` after a send. Ordinary authorization is unchanged. |
| [verification-1:codex#2] | Incorporated in Design 1 and 4 by dropping borders before the check, test 4. |
| [verification-1:codex#3] | Incorporated in Design 1, test 6. |
| [verification-1:codex#4] | Incorporated. Design 4 names the changed markers that reach `claude-no-prompt`; Design 2 adds the guard for the `❯` box at every capture, and an ID in the status line no longer bypasses it. Tests 6, 7 and 10. |
| [verification-1:codex#5] | Incorporated in Design 2: `codexInput` sets the boundary before the pending decision and is reused for drift, pending text and Vim mode. An unboxed draft is bounded at the blank row. Test 8. |
| [verification-1:codex#6] | A different outcome, justified in Design 2: an empty box is safe to type into, and refusing would stall every send for an owner whose status line shows the action ID. The same footer never causes Enter alone and never hides a draft. Test 5. |
| [verification-1:codex#7] | Incorporated in test 12. |
| [verification-2:claude#1] | Incorporated in Design 2, test 7: Claude's match uses only the rows of its recognized box. |
| [verification-2:claude#2] | Incorporated in Design 2, Evidence 6 and Risks, test 8. The blank-row rule also accepts the startup animation's dots, which two captured frames need. |
| [verification-2:claude#3] | Incorporated in tests 7 and 8. The dispositions of [verification-1:codex#4] and [verification-1:codex#5] are updated. |

### Findings about this plan

| Finding | Disposition |
| --- | --- |
| codex 2 | Incorporated: menus and trailing rows in Design 1 and 4, and the ordinary Claude draft check in Design 2, limited to the measured box. Tests 4, 6 and 7. |
| codex 3 | Incorporated for Antigravity. For Claude and Codex, an ID below the input no longer counts. They otherwise keep their matching, as [ballot:claude#3] and [ballot:antigravity#4] require. |
| codex 4 | Its spinner check is kept, with recapture and watchdog tests. |
| codex 5, 6, 7 | Incorporated in Design 3 and 4. |
| codex 8 | Incorporated in Design 4. |
| codex 9 | Incorporated in Design 5. |
| codex 1, 10, 11 | About antigravity's plan. The fixture edit from 1 is in the file list, and warnings here use only current, non-gate refusals as 10 asks. |
| antigravity 5 | Incorporated, as [ballot:antigravity#1]. |
| antigravity 6 | Codex drift and Claude's dim suggestion are incorporated. Dropping the empty-marker requirement is rejected, because a menu or draft could then receive Enter. Test 6 fixes that boundary. |
| antigravity 7, 8, 9 | Incorporated in Design 2, 3 and 1. |
| antigravity 10 | The version fallback is incorporated. A foreground mismatch is not a display contradiction, and the existing `[WAIT]` line already names it. `coord status` is deferred: the warning and journal event meet the criterion. One repeated line after a restart is accepted to avoid a state-schema change. |
| antigravity 1 to 4 | About codex's plan. The spinner, first-session and version points are covered above. Finding 1 objected to an unmeasured Claude draft check; the one here exempts the measured suggestion and applies only to the measured box. |
| claude L1, L2, L3 | Incorporated in Design 5 and 4. |
| claude L4 | Deferred, as for antigravity 10. |
| claude C1 to C5, A1 to A4 | About the peer plans. This design avoids each of them. |
