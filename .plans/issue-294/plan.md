# Plan: issue 294, Antigravity readiness after the splash scrolls off

## Problem and Evidence

`harnessPromptReadiness` accepts an Antigravity pane only when `Antigravity`,
`Gemini` or `accept-edits` is visible somewhere in it. Issue 290 stalled for ten
hours because an idle pane contained none of them.

I replayed the retained terminal logs of four finished issues (299, 307, 312,
313; all `agy` 1.6.4) in a private tmux server, captured 1,604 frames with the
same `capture-pane -ep -S -40` arguments coord uses, and ran the shipped check
and a prototype of the rules below on each. Frames cut in the middle of a
repaint are included, so these are frame counts, not delivery counts.

| Screen | Frames | Shipped check | Proposed check |
| --- | --- | --- | --- |
| Spinner row on screen (turn running) | 1,510 | ready on 1,469 | not ready on all 1,510 |
| No spinner, empty prompt box | 34 | ready | ready |
| No spinner, text in the prompt box | 15 | ready | box recognized, text checked before typing |
| No spinner, partial repaint, no complete box | 44 | ready on 41 | not ready; none repeated unchanged |
| No spinner, bare `>` row plus a brand string | 1 | ready | ready |
| Issue 290 pane (from the issue text) | 1 | not ready | ready |

The last captured frames of all four logs are ready under the proposed check.
Four findings shape the design:

1. **The `>` box stays painted during a turn.** The issue's suggested signal, a
   `>` row between rules, is necessary but not sufficient. Accepting it alone
   would type into running turns.
2. **The shipped busy check misses most turns.** The spinner row holds any text:
   `⣷ Reading file...`, `⣾ Managing tasks...`, `⣻ 5/7 steps · …`, or a thought
   summary. The check knows only `Generating|Running|Working`. The brand test
   usually passes because it is case-insensitive and matches paths such as
   `…/antigravity/ready`. Both the stall and the false ready have this cause.
3. **A menu can sit below an empty box.** In issue 313 a quota menu
   (`> Upgrade to AI Ultra`) was open under the box. The shipped check says
   ready, and Enter would choose that entry.
4. **Stored state cannot currently show that a turn ended.** I also read the
   journals of those four issues and issue 309. In all 22 cases `ready` was
   consumed 7 to 19 seconds before `Stop`, so `ready` alone does not prove
   idleness. Antigravity's status line then overwrites `lastEvent`, so the `Stop`
   is lost. In all five runs the final `Stop` came after the last tool hook.

The `coord lifecycle` footer is printed by coord's own status-line wrapper, and an
owner's existing status line replaces it. It must not be used as evidence.

## Design

### 1. Recognize the Antigravity prompt box (`src/tmux.ts`)

- Add `antigravityComposer(paneText)`, in the style of `museComposer` and
  `grokComposer`. It takes the **last** row starting with `>`, requires a pure
  `─` rule directly above it and another below, and requires wrapped rows to be
  indented by two spaces. It returns the rows above the box and the box's rows,
  otherwise `null`. Text below the closing rule is ignored, because it is the
  owner's status line or background-task rows. Using the last `>` row is what
  rejects the quota menu.
- Add `antigravityTurnChrome(paneText)`: true when one of the last 16 non-blank
  rows above the box (or of the pane, when there is no box) starts with a
  non-blank braille spinner glyph followed by a space. The largest measured
  distance from spinner to box was 9 rows, with a seven-step task list.
- In `harnessPromptReadiness`, keep the order: trust dialog, turn chrome, verify
  overlay, prompt. Turn chrome becomes `esc to cancel`, or
  `antigravityTurnChrome`, or the existing `inFlightStatusLine` with `Thinking`
  added. The prompt test becomes: a recognized box, **or** a brand string while
  the last row starting with `>` is exactly `>`. The second form keeps the older
  unboxed layout working. The bare substring test for `>` goes away: today it accepts the
  launcher's own `version <26.12.1>` line before any prompt exists.
- In `paneHasBusyIndicator`, the `antigravity` case also returns true for
  `antigravityTurnChrome(paneText)`. Otherwise the stall watchdog can see an
  unchanged screen during a turn, try a resend each minute, and log refusals.
- Rename `MUSE_RULE` to `SOLID_RULE`, since both parsers now use that pattern.

### 2. Protect an unsent draft (`src/tmux.ts`, `src/terminal.ts`)

In `nudge`'s `proofRefusal`, refuse with a new `antigravity-composer-not-ready`
when a recognized box holds text and `promptPending` is false. This is the
existing Codex and Muse rule. This action's own unsent prompt is still submitted
with Enter alone. The unboxed layout has no measured draft form and is unchanged.

### 3. Record that a turn ended (`src/agentLifecycle.ts`)

- Add `turnEndedAt` (timestamp, nullable, default `null`) to the lifecycle entry.
  `stopped` sets it and keeps the first value when repeated. A prompt submission,
  tool hook, failed turn, session start, session end, replaced session or
  `markActionInjected` clears it. Status renders leave it alone.
- Do not name it `stoppedAt`. Runtimes from before issue 222 still carry that key,
  and an existing test requires it to be dropped on read.
- Add `hookIdleSince(entry)`: the later of the `ready` time and `turnEndedAt` when
  both exist, `health` is `healthy` and no tool call is pending; otherwise `null`.

### 4. Tolerate display drift in an established idle session

- `nudge` options gain `hookIdle?: boolean`. `deliver` in `src/runLoop.ts` sets it
  from `hookIdleSince(entry) !== null`.
- With `hookIdle`, `readinessFor` turns `antigravity-no-prompt` or
  `claude-no-prompt` into ready only if the last `COMPOSER_LINE` row is a bare
  marker (`❯`, `›` or `>` with nothing after it). Branding, rules and footer text
  no longer matter for such a session.
- Those two codes are returned only after every negative guard has passed, so
  trust dialogs, running turns, the verify overlay and usage waits still block. A
  menu row or draft has text after its marker, so it still blocks too. The pane
  gate, including the foreground process, still runs before every key batch.
- Cold starts and fresh sessions never have `hookIdle`, so they keep the strict
  check. So does a resend of an action that was already sent, because sending
  clears both `ready` and `turnEndedAt`. Codex, Muse and Grok do not change. Codex has no
  `no-prompt` code, and its composer refusal protects drafts. Muse and Grok report
  no `Stop`, so they can never be shown to be idle by hooks.

### 5. Report the contradiction (`src/runLoop.ts`)

- In `deliver`'s busy branch, after `journalDeferral`, call a new private
  `warnHookIdleRefusal`. It acts only when the refusal is not from the pane gate
  and the agent has been hook-idle, with this action ordered, for at least
  `OBSERVATION_INTERVAL_MS` (one minute). A single mid-repaint capture therefore
  never warns.
- It logs one line:
  `[WARN] Issue 294: antigravity finished its turn (ready receipt and Stop hook, no open tool calls) 5 min ago, but its screen check still refuses delivery: antigravity-no-prompt (antigravity 1.6.4). The CLI's display may have changed. Inspect its terminal; if it is idle, press n and select antigravity, then report this code and version.`
- The version is the containment probe's `vendorVersion` when the probe belongs to
  the current session, otherwise `version not reported`. No CLI is executed.
- It repeats every `SCROLLBACK_REMINDER_MS` (three minutes) while the condition
  lasts, using an in-memory map keyed by agent and action, like
  `paneObservations`. A restart warns again at once.
- It journals one `nudge-deferred` event per action and code, made unique by
  `eventId`, with `layer`, `code`, `hookIdleSince` and `vendorVersion`. The
  cursor-state schema does not change.
- Add a `DEFERRAL_RATIONALE` sentence for `antigravity-composer-not-ready`.

## Exact File List to be changed or deleted

No files are deleted.

- `src/tmux.ts`: box parser, turn chrome, readiness case, busy indicator, draft
  refusal, `hookIdle` handling in `nudge`.
- `src/terminal.ts`: `antigravity-composer-not-ready` in `PromptBlockedReason`;
  `hookIdle` in the `nudge` options and its contract comment.
- `src/agentLifecycle.ts`: `turnEndedAt` and `hookIdleSince`.
- `src/runLoop.ts`: pass `hookIdle`, add the rationale and the warning.
- `docs/readiness-policy.md`: the box and spinner rules, what `hookIdle` relaxes,
  the new code, the warning and its journal event. Also state that `Stop` still
  authorizes no send.
- `test/tmux.test.ts`: parser, guard and `nudge` cases.
- `test/agentLifecycle.test.ts`: `turnEndedAt` and `hookIdleSince`.
- `test/runLoop.recovery.test.ts`: issue 290 delivery and the warning.
- `test/support/runLoopFixture.ts`: change the shared `IDLE_PANE` so it contains a
  real `>` row. Today it has a `>` only at the end of a `❯` line, which the
  stricter unboxed test correctly rejects. Its importers need no edits.

## Exact file list to be created

None. Every change fits an existing module and an existing test file.

## Reuse and Scope

Reused code: `paneLines`, `stripAnsi`, `inFlightStatusLine`, `COMPOSER_LINE`,
`pendingPromptInComposer`, `proofRefusal`, `readinessFor`, `injectionGate`,
`journalDeferral`, `appendJournal` with its `eventId` deduplication,
`OBSERVATION_INTERVAL_MS`, `SCROLLBACK_REMINDER_MS`, and the vendor version already
stored by `coord containment-probe`.

Reused tests: `promptFor`, `runnerWithPrompt` and `harnessPromptReady` in
`test/tmux.test.ts`; `entry()` in `test/agentLifecycle.test.ts`; `safetyFixture`
(with its `stop()` and `quiet` controls) and `nextAction` for the run loop. No new
test needs a real Git repository, remote, clone or tmux server.

Unchanged: what authorizes a send, the four-send budget, spacing, holds, the
2.5-second Antigravity recapture, key layout, owner reminders and polling order.

Out of scope: detecting the Antigravity quota menu as a usage wait, and the older
delivery description in `docs/coord-driver.md`.

## Tests

Focused command while developing:
`pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/agentLifecycle.test.ts test/runLoop.recovery.test.ts test/runLoop.delivery.test.ts test/runLoop.runner.test.ts test/runLoop.workflow.test.ts test/ownerAttention.test.ts`.
The commit hook runs `pnpm check:fast`. The coordinator owns `pnpm check`.

Cases marked **(fails today)** fail before the change and pass after it. The others
guard behavior that a careless fix would break.

In `test/tmux.test.ts`:

1. **(fails today)** The exact issue 290 pane is ready. It stays ready with a
   different footer, with no footer, and with background-task rows below the box.
2. **(fails today)** With the box painted and a path containing `antigravity` on
   screen, these are `antigravity-turn-chrome`: `⣷ Reading file...`, a thought
   summary after a spinner, and a spinner above a seven-step list. For the last,
   `paneHasBusyIndicator` is also true.
3. The issue 290 pane plus `Thinking…`, `Working…` or `esc to cancel` is
   `antigravity-turn-chrome`. The verify overlay and the trust dialog keep their
   codes with the box painted.
4. **(fails today)** These are `antigravity-no-prompt`: launcher output containing
   `version <26.12.1>` and an `antigravity` path, and the measured quota menu below
   an empty box.
5. **(fails today)** `nudge` with a draft in the box returns
   `antigravity-composer-not-ready` and sends no keys. With this action's wrapped
   prompt in the box it sends Enter only.
6. **(fails today)** A bare `>` with changed rules and no branding is refused by
   `nudge` without `hookIdle` and sent with it. With `hookIdle`, a spinner, a menu
   row, a draft and a screen with no marker are all still refused. One Claude case
   covers `claude-no-prompt`.

In `test/agentLifecycle.test.ts`:

7. **(fails today)** `hookIdleSince` is `null` with only `ready` or only `Stop`,
   and set with both. It survives a status render and a repeated `Stop`, and is
   cleared by a tool hook, prompt, session change and send. The existing legacy
   test continues to prove that an old `stoppedAt` is dropped.

In `test/runLoop.recovery.test.ts`, "ready-driven delivery and stall watchdog":

8. **(fails today)** Issue 290 end to end: first action sent, `ready` consumed,
   `Stop`, then a status render, then the next action is ordered with the scrolled
   pane on screen. It is sent exactly once.
9. **(fails today)** The same session with an unrecognizable screen sends nothing
   and does not warn before one minute. It then logs one `[WARN]` naming
   `antigravity-no-prompt` and the probe's version, repeats after three minutes and
   not before, and journals one event. Without `Stop` there is no warning.

## Alternatives Rejected

- **Accept any `>` between rules.** It fixes the reported pane but reports ready
  during running turns, as finding 1 shows.
- **Add more words to the busy list.** The spinner text is open-ended; the glyph is
  the stable part.
- **Match the `coord lifecycle` footer.** It is coord's own optional text.
- **Skip the screen check entirely when hooks say idle.** An owner can leave a
  model picker, a quota menu or a draft open in an idle session, and Enter would
  act on it. Requiring one empty input marker removes the dependence on branding
  while keeping that protection.
- **Treat `ready` alone as idle.** It is written before the turn ends.
- **Use `lastEvent === "Stop"`.** Antigravity's status line overwrites it.
- **Relax Codex, Muse or Grok as well.** Their refusals protect drafts or
  permission prompts, or no `Stop` exists to justify it. A hook-idle Codex refusal
  gets the new warning instead.
- **Send automatically after a timeout.** That turns an unknown screen into
  keystrokes. The owner's `n` reminder already covers it.
- **Store the reminder time in the cursor state.** It would add a schema field only
  to avoid one repeated line after a restart.

## Risks and Mitigations

- **A future `agy` changes its spinner glyph.** A running turn could then look idle.
  The existing word list and `esc to cancel` still apply, and a send still needs its
  usual authorization plus two clean captures 2.5 seconds apart.
- **Agent output that starts a row with a braille glyph reads as busy.** Only the 16
  rows above the box count, so it clears as output scrolls. If it persists while
  hooks report idle, the new warning names the code.
- **Sends that used to land in the last seconds of a turn now wait for it to end.**
  The next poll sends them. No send in the five journals fell between `ready` and
  `Stop`.
- **A late tool hook could clear `turnEndedAt`.** Only the relaxation and warning
  are lost. The strict check, which now accepts the real pane, still applies.
- **Hook state could go stale during the 2.5-second wait.** The recapture repeats
  every negative guard on the new screen before any key is sent.
- **Evidence is mostly from 1.6.4.** The only 1.6.1 sample is the pane in the issue,
  and it has the same box. The spinner was not observed on 1.6.1.
- **An older coord reads a newer lifecycle file.** Lifecycle entries are not strict,
  so the unknown key is dropped.

## Conclusion

Replace the splash-text requirement with the prompt box Antigravity really draws,
and pair it with spinner detection, because that box is also visible during turns.
Record the end of a turn so an established idle Antigravity or Claude session no
longer depends on branding or footer text, while menus, drafts and running turns
still block. If a hook-idle agent is still refused, warn within about a minute of
the refusal, naming the code and version, instead of stalling silently. This covers
all five acceptance criteria in nine existing files with no new ones.
