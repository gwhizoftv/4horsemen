# Plan: stop reading CLI status areas for readiness (issue 403)

This is the second revision. It revises `b12fffc44463d4b673dfc586059ff1cace4a357d`, which
revised `29ef6d56fe4c335e2265ec305479f6cbb3dc15e3`. It changes two rules: explicit
confirmations now block ordinary Claude delivery, and Codex waits whenever its editor mode
is unknown. The review dispositions are at the end.

## Approach

Everything below an agent's input belongs to the user. Coord will stop requiring,
recognizing or counting rows there. Three kinds of evidence replace the footer:

1. **Input geometry.** The existing box parsers show where the input ends.
2. **tmux's cursor.** It shows which row has the keyboard, whether the input has focus
   (Grok) and whether Codex is in Vim NORMAL. Only the footer carries these today.
3. **Negative dialog checks.** Rows below the input can block when they look like a
   choice or a key instruction. They can never make a prompt ready.

### 1. Capture the cursor with the screen

`capturePane` (`src/tmux.ts:2859`) becomes one tmux command sequence, so the screen and
the cursor describe the same moment:

```
capture-pane -ep -t T -S -40 ; display-message -p -t T
  'coord-cursor:#{history_size}:#{cursor_y}:#{cursor_flag}:#{cursor_shape}'
```

It removes that last line and finds the cursor's captured row as
`min(40, history_size) + cursor_y`. It then appends an OSC sequence to that row:
`ESC ] coord-cursor;<cursor_y>;<flag>;<shape> BEL`. `stripAnsi` already removes OSC
sequences, so every parser, digest and quote sees the same text, and no signature
changes. Two small helpers sit beside `stripAnsi`:

- `withCursor(text, row, { y, visible, shape })` adds the marker. It is exported so
  tests do not copy the format.
- `paneCursor(text)` returns `{ row, top, visible, shape } | null`. `top = row - y` is
  the first visible row.

Edge cases:

- **Blank capture:** returned unmarked, because `runLoop.ts` and `ownerAttention.ts` use
  `text.trim()` to detect one.
- **Malformed cursor line, or a row outside the capture:** the capture returns `""`. The
  existing `pane-capture-unavailable` refusal then applies, so bad metadata never
  authorizes a key.
- **No cursor line at all:** real tmux always prints one, so this means a scripted
  runner. `paneCursor` is null. Grok counts that as unfocused, and Codex as an unknown
  editor mode. Their scripted runners therefore supply a cursor.

I checked this on an isolated tmux 3.6 server. The sequence returns both parts, the row
formula holds with 49 history lines on the normal and the alternate screen, and the flag
and shape report `1/block`, `0/bar` and `1/default` as set.

### 2. Shared rules

- **Cursor veto.** For Codex, Muse, Copilot and Grok, a known cursor that is hidden or
  outside the input's rows means the input is not live. The range runs from the marker
  row up to, but not including, the closing edge. For unboxed Codex it includes the
  first gap row. Row numbers are used because a full last line can leave the cursor on a
  blank row. This replaces the footer's old job of rejecting a stale composer.
- **The cursor selects the input.** `inputRow` ignores markers below a visible cursor, so
  a status row such as `❯ main` cannot become the input. `paneActivityDigest` and
  `paneHasBusyIndicator` choose their composer line the same way.
- **Dialogs below the input.** `claudeDialogRow` is renamed `statusDialogRow`. It was
  written for custom status lines, so `↑1 ↓2`, `ready?` and `feature/y/n` pass, while
  choices and key instructions block. Two small additions:
  - Copilot's `shift+tab to switch mode` is exempt, like `shift+tab to cycle`.
  - Two or more adjacent rows shaped like `/help   Show help` are a slash menu. One such
    row, for example `/workspace   main`, is status text.

### 3. Changes for each agent

| Agent | Removed | Replacement |
| --- | --- | --- |
| Codex | `CODEX_FOOTER`, `CODEX_FOOTER_ROW`, `codexTail`, `codexDriftTail`, the `Vim: Normal` text match | `codexInput` is the only parser, with the shared checks. |
| Grok | `GROK_FOOTER`, `GROK_UNFOCUSED`, the exactly-one-footer rule | The closed box must start at or below `top`. `focused` needs a known, visible cursor inside it. `statusDialogRow` applies below it. |
| Muse | `MUSE_FOOTER`, the exactly-one-footer rule | The input needs a rule directly above it and a closing `─` rule below, both in the marker's column. The top rule may be plain, labelled or clipped. An indented typed divider stays in the draft. |
| Copilot | `COPILOT_*_SEGMENT`, `COPILOT_RIGHT_MODEL_SUFFIX`, `COPILOT_STATUS_LINE`, `isCopilotControlBar`, the 1–2 row limit | `ruledComposer` plus the shared checks. |
| Claude | Mode strings in `harnessPromptReadiness`, `UNBOXED_FOOTER.claude`, the scan below the input in `claudeTurnChrome`, Vim text below the box | `❯` is required. Vim mode comes from `editorMode`. |
| Antigravity | `UNBOXED_FOOTER.antigravity`, turn-status scans below a closed box | Turn status is read above the box. In the older unboxed layout the vendor name must be above the input. |
| OpenCode | nothing | Pull delivery is unchanged. |

**Codex emptiness.** Typing and restarts both need proof: a closed box, or the dim
placeholder that Codex paints only when empty. A cursor on a blank unboxed `›` is not
proof, because a draft can start with blank rows.

**Codex turns.** Turn chrome is read from the rows above the input, so a tall status area
cannot push it out of the eight-row window. Codex's existing mid-turn queue stays:
`readinessFor` still allows a send without Escape. Restarts and the Space test still
refuse a running turn. Hook evidence is no longer needed for a reworded Codex footer, so
the `codexDrift` branch in `nudge` is deleted.

**Codex Vim.** `shape === "block"` means NORMAL, and the configured `i` prelude is sent only
then. An empty or missing shape means the mode is unknown. The launcher's
`tui.vim_mode_default=false` does not settle it, because the owner can turn Vim on later.
Automatic delivery then defers with `codex-composer-not-ready`, before any text or Space,
for generated and custom launchers alike. The refusal's detail says that tmux reports no
cursor shape. Three things still work, because they type no text on a guess: Enter for a
complete pending message, restarts, and owner reminders, which bypass readiness.

**Claude Vim.** An empty prompt looks the same in every mode, so visible text is not used:

- `editorMode: "vim"` gives the prelude `Escape`, `i`, which reaches INSERT from NORMAL,
  INSERT or VISUAL. Any other value gives no prelude. Coord installs `normal` when the
  owner has set nothing.
- Automatic delivery refuses an Escape prelude while `claudeTurnChrome` is true.
- The Space test stays off in Vim mode.

`vimInsertPrelude` shrinks to this rule, and other agents get no automatic prelude.

**Claude dialogs.** Restarts, the Space test and its retries keep the full `statusDialogRow`
check. Ordinary delivery also gains a check of the rows below the input, for a new message
and for a pending one. It separates strong evidence from weak:

- **Explicit confirmations block wherever the cursor is.** These are the `CHOICE_OR_KEY`
  patterns, a question followed by answers, and the slash menu. A selection marker is
  removed before matching, so `❯ 1. Yes`, and `❯ Yes` under a question, count.
- **A selection marker on other text, such as `❯ main`, is not enough by itself.** It blocks
  only when a known cursor is hidden or outside the closed box, which means that something
  else has the keyboard.

`statusDialogRow` takes one option for this, so both levels share their patterns. The
refusal is `claude-composer-not-ready`, before any key or reservation.

**Copilot Vim.** `readClaudeEditorMode` is generalized to also read
`.github/copilot/settings.local.json`, where coord already manages `editorMode`. When it
is `vim`:

- `deliverSplitPrompt`, and nothing else, sends `Escape`, `i` before new text. A pending
  message still gets Enter only.
- `splitSendRefusal` runs before each of those keys and before the text. It requires no
  running turn, an empty closed box and a visible cursor inside it.
- `typeAndSubmit` waits `NUDGE_AFTER_PRELUDE_MS` after each split prelude key.
- The send is reserved just before the text, or before Enter for a pending message. An
  interruption during the prelude reports stage `prompt` and costs nothing.
- The Space test is off. `resolveNudgeKeys` and `remind()` still strip Escape.

**Grok focus and sidebar.** Neither text, Enter nor the focusing Space is sent
automatically without a known cursor. `withoutGrokSidebar` requires the divider only on
the box's own rows. Rows below without one are kept whole, so a full-width status row
passes and a full-width dialog still blocks.

**Pending messages.** `pendingPromptInComposer` reads only each vendor's bounded input
rows. Without a box, the input must start with this action's message, as Claude's check
already requires. Codex uses `statusDialogRow` instead of `dialogBelow`.

**Final-review restarts.**

- Codex needs the proof above. Copilot keeps its box check.
- Claude needs a closed box, or its dim suggestion with no nonblank row below it.
- Antigravity needs a closed box. `reviewComposerReady` requires that same box before the
  first paste and when confirming it, so coord never restarts or types into a layout it
  cannot then confirm.

## Exact File List to be changed or deleted

Nothing is deleted.

- `src/tmux.ts`: all product changes above.
- `test/tmux.test.ts`: new cases, updated fixtures and changed expectations.
- `test/support/runLoopFixture.ts`: `IDLE_PANE` becomes three closed boxes. Grok captures
  gain the cursor.
- `test/runLoop.workflow.test.ts`: two inline Codex panes use the real gap and placeholder.
- `test/runLoop.decisions.test.ts`: one inline Codex pane becomes a closed box.
- `test/runLoop.recovery.test.ts`: the busy pane of issue 415 becomes a closed box, and the
  pending-message pane gains the gap above its footer.
- `test/integration.test.ts`: one inline Codex pane becomes a closed box.
- `docs/readiness-policy.md`: keystroke safety, restart rules, Grok focus, unknown
  suggestions, changed CLI screens and the affected reason codes.
- `docs/coord-driver.md`: how `nudgePrelude` decides on Codex and Claude Vim keys.
- `docs/setup-workspace.md`: the Muse one-footer rule, editor modes for Copilot, and that
  automatic Codex delivery needs tmux 3.6 or later.

## Exact file list to be created

None. The helpers belong beside the parsers that use them, and every test joins an
existing file.

## Reuse and Scope

- **Parsers reused:** `stripAnsi`, `paneLines`, `PaneLine.row`, `inputRow`, `closingRule`,
  `ruledComposer`, `codexInput`, `composerLineEmpty`, `dialogRow`, `CHOICE_OR_KEY`,
  `LABELLED_RULE`, `rowsHoldPrompt` and `wholePromptPending`.
- **Delivery reused:** `injectionGate`, `testSuggestion`, `splitSendRefusal`,
  `deliverSplitPrompt`, `typeAndSubmit`, send budgets, holds and reason codes. Only their
  predicates change, plus the Copilot prelude and when its send is reserved.
- **Tests reused:** `boxedCodexPane`, `unboxedCodexPane`, `agyPane`, `claudePane`,
  `musePane`, `grokScreen`, `besideSidebar`, `copilotPane`, `nudgePoll`, `over` and
  `tmuxServers`.
- **Left alone:** the trust, account-verify and Claude usage-limit checks. They recognize a
  vendor's blocking screen and never prove readiness. `ownerPaneFacts` only observes, and
  owner reminders still bypass readiness.
- **Not added:** a startup calibration probe, a config option or a dependency.

## Tests

All new cases go in `test/tmux.test.ts`. Scripted captures are enough except for case 9.

1. **Custom status areas.** One table covers the six agents with a hidden footer and with
   one status of three rows: `/workspace   main ↑1 ↓2 · ready?`, `Thinking… 3 jobs · 42%`
   and `my own text · <action ID>`. An empty prompt is sent once, an owner draft never
   receives the message, and the ID there is never read as a pending message. Claude keeps
   its existing `❯ main` cases.
2. **Restarts.** The same two status areas join the table of idle Claude, Antigravity and
   Codex screens that may be replaced. Unboxed Claude with its dim suggestion and a row
   below it is refused. Unboxed Antigravity gets no restart and no first review paste.
3. **Focus.** A cursor that is hidden or outside the input blocks Codex, Muse, Copilot and
   Grok. Grok holding this action's message gets no Enter without focus, with a missing
   cursor or with a malformed cursor line.
4. **Dialogs.** Grok's pending message above `Press Enter to confirm` gets no Enter, even
   with the cursor in the box. Claude's pending message above `Enter to confirm`, also with
   the cursor in the box, gets no key and no reservation. Claude's `repo` and `❯ main` rows
   still pass with the cursor in the box, and block with it hidden. The existing Muse slash
   menu still blocks.
5. **Grok sidebar.** A wide pane with a status row that has no divider is sent its prompt.
   The existing permission prompt across the sidebar still blocks.
6. **Drafts.** An unboxed Codex draft with two blank leading rows, and the cursor on its
   first row, gets no key and no reservation. A Muse draft with an indented `───` row is
   still a draft. A `❯` history row above a divider is not Muse's input.
7. **Codex Vim.** `block` sends `i` first and `bar` does not, whatever the footer says. With
   a generated launcher that turns Vim off and an empty shape, neither text nor Space is
   sent and nothing is reserved. A complete pending message still gets Enter.
8. **Claude and Copilot Vim.** With `editorMode: "vim"`, both send `Escape`, `i`, then the
   message, never Space, and nothing during a turn. A Copilot dialog that appears after
   `Escape` stops delivery with no reservation.
9. **Real tmux.** One `skipIf(!tmuxInstalled)` case uses `tmuxServers`. A pane prints more
   than 40 lines, moves the cursor and sets its shape. `capturePane` must mark that exact
   row with that shape. Only real tmux can prove this mapping.

**Existing expectations that change on purpose:**

- Unknown Codex, Copilot, Muse and Grok footers were refused and are now accepted. Dialog
  cases stay refused. Copilot's three mid-send bad-footer cases become one key-instruction
  case.
- Reworded Codex footers no longer need hook evidence. Plain drafts above them get the
  usual single Space test.
- Blank unboxed Claude and Antigravity prompts move from "restarts" to "deferred". The
  restart suite's default screen becomes `claudePane()`.
- `esc to interrupt`, `esc to cancel` and `Thinking…` below a closed box stop meaning a
  running turn. The same rows above it still do.
- Claude screens with no `❯` report `claude-no-prompt` instead of
  `claude-composer-not-ready`. Both refuse.
- Scripted Codex sends need a cursor with a shape. The shared fixtures and runners supply it.
- Antigravity prose cases that named the vendor only in the footer gain a banner above.

Commands for the implementer, covering each changed test file in full. The default config
excludes the integration file, so it runs separately:

```
pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts \
  test/runLoop.workflow.test.ts test/runLoop.decisions.test.ts test/runLoop.recovery.test.ts
pnpm exec vitest run --config vitest.e2e.config.ts test/integration.test.ts
pnpm lint
pnpm typecheck
```

## Alternatives Rejected

- **Geometry without the cursor.** It cannot see Grok's focus once the footer is hidden, or
  Codex's Vim mode. A stale box in scrollback would also look live.
- **Passing a cursor argument everywhere.** Many functions, the `TerminalAdapter` interface
  and its fakes would change, and a caller that omits the argument would silently skip the
  check.
- **A separate `display-message` call.** The screen can repaint between two calls.
- **A startup probe token.** It types into a live CLI before readiness is known, and the
  cursor already locates the input.
- **Wider footer allowlists.** They break again at the next CLI update.
- **Dropping the dialog check when the cursor is in the box.** The issue's probe saw a
  hidden cursor on all four trust dialogs, but did not measure slash menus or mid-session
  permission prompts.
- **Refusing Codex sends during a turn.** See `ballot:codex#7` below.

## Risks and Mitigations

- **Status text that looks like a dialog still waits.** Examples are numbered rows,
  `Press Enter` or a row starting with `❯`, which ordinary Claude delivery alone accepts.
  For Claude this is new: a status line that contains an instruction such as
  `Enter to confirm` is sent its prompt today and will wait. It fails closed,
  the docs will say so, and `n` still sends. If a built-in Grok hint matches, the
  implementer exempts that exact hint, as for `shift+tab to cycle`.
- **The cursor during active turns is unmeasured.** If Codex hides it mid-turn, a queued
  send waits for a later poll and costs no send credit.
- **Antigravity may show only `Thinking…` below its box.** Issue 294 added that check, and
  this issue asks to remove it. The spinner above the box still blocks, ordinary sends need
  their usual authority, and a restart needs a finished turn.
- **Escape in Copilot interrupts a turn.** It is sent only with Vim configured, right after
  a capture that shows no turn and an empty focused box. A turn that starts between that
  capture and the key remains possible, as for every key coord sends.
- **Automatic Codex delivery stops on tmux older than 3.6.** `cursor_shape` is missing from
  the 3.4 and 3.5a sources and present in 3.6. On an older tmux, every new Codex message
  waits until the owner sends it with `n` or upgrades. That is the price of never typing
  into an unknown mode. The refusal names the cause, and the docs will give the version.
- **Older unboxed layouts mostly lose automatic restarts.** Text below a prompt there could
  be a draft, and ending the process would destroy it. `coord skip-final-review` remains.
- **A marker format error could hide text.** Case 9 checks real tmux output, and blank
  captures are never marked.

## Conclusion

The product change stays in `src/tmux.ts`. It removes every footer allowlist, takes focus
and Codex Vim mode from tmux's cursor, and uses dialog text only as a veto. Custom,
multi-line, reworded and hidden status areas stop blocking delivery and restarts, except
for text that looks like a dialog. Drafts, dialogs and lost focus still block automatic
keys. Running turns do too, apart from Codex's existing queue.

## Review Dispositions

Reviews:

- codex `4bf1418452e712aa9cab66c69029717da2e4248b`
- claude `d873588028ec59a8c15586f245c03be95b6c751e`
- antigravity `5498a236c265758142e750b8ee7405fd26607a61`

The three plan ballots are at `00e735a8260be70717290d879976b46ed8fa63f8`. The three
round 1 verification ballots are at `f8c91b7140fee992a4f4f7c5a2ebb46e4779b1ab`:
antigravity and claude approved, and codex asked for the two changes below.

### Verification round 1

| Change | Result | Where, or why |
| --- | --- | --- |
| [verification-1:codex#1] | Incorporated | Claude dialogs; test 4 covers the focused pending message and keeps `❯ main`. |
| [verification-1:codex#2] | Incorporated | Codex Vim, and the tmux 3.6 risk; test 7 covers the generated launcher. The launcher exemption is removed. |

### Required changes

| Change | Result | Where, or why |
| --- | --- | --- |
| [ballot:antigravity#1] | Incorporated | Copilot Vim; test 8. |
| [ballot:antigravity#2] | Incorporated | Codex emptiness, fixtures; test 6. |
| [ballot:antigravity#3] | Incorporated | Grok row, Grok focus and sidebar; tests 3, 4 and 5. |
| [ballot:antigravity#4] | Incorporated | Muse row, slash-menu rule; tests 1, 4 and 6. |
| [ballot:antigravity#5] | Restarts incorporated; "never ordinary delivery" replaced | Claude dialogs, restarts; tests 2 and 4. Its purpose, keeping rows like `❯ main` working, is met. [verification-1:codex#1] showed that a focused confirmation would otherwise receive Enter, so explicit confirmations now block there too. |
| [ballot:antigravity#6] | Incorporated | Pending messages; test 1. |
| [ballot:codex#1] | Incorporated | Edge cases in section 1, Grok focus; test 3. Height mismatch does not arise, because the row comes from `history_size`. A row outside the capture is treated as malformed. |
| [ballot:codex#2] | Incorporated | Grok sidebar; test 5. |
| [ballot:codex#3] | Incorporated | "The cursor selects the input" and Claude dialogs; tests 1 and 4. |
| [ballot:codex#4] | Incorporated | Slash-menu rule; tests 1 and 4. |
| [ballot:codex#5] | Incorporated | Final-review restarts; test 2. |
| [ballot:codex#6] | Incorporated | Codex Vim; test 7. Strengthened by [verification-1:codex#2]. |
| [ballot:codex#7] | Conflict resolved; refusal rejected | See below. |
| [ballot:codex#8] | Incorporated | File list and commands. |
| [ballot:codex#9] | Incorporated | Commands. |
| [ballot:codex#10] | Incorporated | File list. |
| [ballot:claude#1] | Incorporated | Copilot Vim; test 8. |
| [ballot:claude#2] | Incorporated | Codex emptiness; test 6. |
| [ballot:claude#3] | Incorporated | Grok row; test 4. |
| [ballot:claude#4] | Incorporated | Edge cases in section 1; test 3. |
| [ballot:claude#5] | Incorporated | Grok sidebar; test 5. |
| [ballot:claude#6] | Purpose met; "no check" replaced | As for [ballot:antigravity#5]. |
| [ballot:claude#7] | Incorporated | Muse row; test 6. |
| [ballot:claude#8] | Incorporated | Pending messages; test 1. |
| [ballot:claude#9] | Incorporated | Final-review restarts; test 2. |

**Why [ballot:codex#7] is rejected.** Goal 3 says to *continue* to fail closed. Codex has
never refused an Enter-only send during a turn, and that rule does not read the footer.
The action requires working mechanisms to stay unless the issue or a baseline failure
rules them out. Issue 415's test in `test/runLoop.recovery.test.ts` sends six actions
during a turn that never stops, and the "Codex queues a prompt typed mid-turn" case in
`test/tmux.test.ts` expects the send. Antigravity's and my reviews both ask to keep this.
Those two tests mark the boundary. Restarts, the Space test and any key batch containing
Escape still refuse a running turn.

### Review findings about this plan

**codex**

- 1, Codex emptiness: incorporated. The cursor is no longer accepted as proof;
  test 6.
- 2, Copilot Vim: incorporated, including the Space test; test 8.
- 3, Grok dialogs: incorporated. With a dialog below the box the Grok fast path no longer
  applies, so the trust check is reached; test 4.
- 4, sends during a Codex turn: rejected, as explained above.
- 5, unknown cursor shape: incorporated; test 7.
- 6 to 8 concern Antigravity's plan. Their rules are also met here, by tests 2 and 3 and the
  separate integration command.

**antigravity** (its findings on the Claude plan)

- 1, Copilot Vim: incorporated; test 8.
- 2, Codex emptiness: incorporated; test 6.
- 3, slash menus and Muse's top rule: incorporated. The suggested one-row pattern is not
  used, because it would block `/workspace   main`. Two adjacent rows are required.
- 4, Grok dialogs: incorporated; test 4.
- 5, `pendingPromptInComposer`: incorporated; test 1.
- 6, unboxed Claude restarts: incorporated; test 2.
- 7, scope: no change requested.

Its findings on the Codex plan need no change here. This plan already lists those test and
documentation files, keeps the mid-turn queue and captures the cursor shape.

**claude** (my findings on my own plan)

- C1, Copilot Vim: incorporated; test 8.
- C2, Grok sidebar: incorporated; test 5.
- C3, Claude's dialog check: replaced by the two-level check in Claude dialogs; test 4.
- C4, missing cursor: incorporated; test 3.
- X1 to X5 and A1 to A8 concern the other plans. This plan follows the same corrections,
  apart from A4, where the slash-menu pattern is narrowed instead of dropped.
