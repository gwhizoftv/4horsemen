# Plan: stop reading CLI status areas for readiness (issue 403)

## Approach

Everything below an agent's input belongs to the user. Coord will stop requiring,
recognizing or counting rows there. Three kinds of evidence replace the footer:

1. **Input geometry.** The existing box parsers show where the input ends.
2. **tmux's cursor.** It shows which row has the keyboard, whether the input has
   focus (Grok) and whether Codex is in Vim NORMAL. These are the two states that
   only the footer carries today.
3. **Negative dialog checks.** Rows below the input can still block when they
   look like a choice or a key instruction. They can never make a prompt ready.

### 1. Capture the cursor with the screen

`capturePane` (`src/tmux.ts:2859`) becomes one tmux command sequence, so the screen
and the cursor describe the same moment:

```
capture-pane -ep -t T -S -40 ; display-message -p -t T
  'coord-cursor:#{history_size}:#{cursor_y}:#{cursor_flag}:#{cursor_shape}'
```

It removes that last line and finds the cursor's captured row as
`min(40, history_size) + cursor_y`. It then appends an OSC sequence to that row:
`ESC ] coord-cursor;<cursor_y>;<flag>;<shape> BEL`. `stripAnsi` already removes OSC
sequences, so every parser, digest and quote still sees the same text, and no
signature changes. Two small helpers sit beside `stripAnsi`:

- `withCursor(text, row, { y, visible, shape })` adds the marker. It is exported so
  tests do not copy the format.
- `paneCursor(text)` returns `{ row, top, visible, shape } | null`, where
  `top = row - y` is the first visible row.

A blank capture is returned unmarked, because `runLoop.ts` and `ownerAttention.ts`
use `text.trim()` to detect one. If the last line is missing, the text is returned as
is and `paneCursor` is null. Real tmux always prints it, so this affects only
scripted runners.

I checked this on an isolated tmux 3.6 server: the sequence returns both parts, the
row formula holds with 49 history lines on both the normal and the alternate screen,
and the flag and shape report `1/block`, `0/bar` and `1/default` as set.

### 2. Shared rules

- **Cursor veto.** For Codex, Muse, Copilot and Grok, a known cursor that is hidden
  or outside the input's row range means the input is not live. The range runs from
  the marker row up to, but not including, the closing edge. For unboxed Codex it
  includes the first gap row. Row numbers are used because a full last line can
  leave the cursor on a blank row. This replaces the footer's old job of rejecting
  a stale composer in scrollback.
- **Last marker.** `inputRow` ignores markers below a visible cursor, so a status
  line such as `❯ main` cannot become the input. `paneActivityDigest` and
  `paneHasBusyIndicator` choose their composer line the same way.
- **Dialogs below a box.** Rename `claudeDialogRow` to `statusDialogRow` and use it
  for every boxed vendor except Grok. It was written for custom status lines, so
  `↑1 ↓2`, `ready?` and `feature/y/n` pass, while choices and key instructions
  block. Extend its `shift+tab to cycle` exemption to Copilot's
  `shift+tab to switch mode`.

### 3. Changes for each agent

| Agent | Removed | Replacement |
| --- | --- | --- |
| Codex | `CODEX_FOOTER`, `CODEX_FOOTER_ROW`, `codexTail`, `codexDriftTail`, the `Vim: Normal` text match | `codexInput` is the only parser. |
| Grok | `GROK_FOOTER`, `GROK_UNFOCUSED`, the exactly-one-footer rule | The closed box must start at or below `top`. `focused` means the cursor is visible inside it. A selected entry below the box still returns null. |
| Muse | `MUSE_FOOTER`, the exactly-one-footer rule | The input is the last `❯` row with a closing `─` rule in the marker's own column. An indented typed divider stays in the draft. `museTurnChrome` reads above that same box. |
| Copilot | `COPILOT_*_SEGMENT`, `COPILOT_RIGHT_MODEL_SUFFIX`, `COPILOT_STATUS_LINE`, `isCopilotControlBar`, the 1–2 row limit | `ruledComposer` plus the shared dialog and cursor checks. |
| Claude | Mode strings in `harnessPromptReadiness`, `UNBOXED_FOOTER.claude`, the scan below the input in `claudeTurnChrome`, Vim text below the box | `❯` is required. Vim mode comes from `editorMode`. |
| Antigravity | `UNBOXED_FOOTER.antigravity`, turn-status scans below a closed box | Turn status is read above the box. In the older unboxed layout the vendor name must be above the input. |
| OpenCode | nothing | Pull delivery is unchanged. |

**Codex emptiness.** `codexInput` returns two facts:

- `proven`: a closed box, or the dim placeholder that Codex paints only when empty.
  A restart requires this.
- `empty`: `proven`, or a blank marker row that holds the visible cursor. This is
  enough for typing.

A draft can start with blank rows, and below a gap it looks like status text. That is
why a bare unboxed `›` without the cursor is refused. Codex turn chrome is read from
the rows above the input, so a tall status area cannot push it out of the eight-row
window. Hook evidence is no longer needed for a reworded Codex footer, so the
`codexDrift` branch in `nudge` is deleted. The Antigravity and Claude hook-idle paths
stay.

**Codex Vim.** NORMAL means `shape === "block"`. The configured `i` prelude is sent
only then, as today.

**Claude Vim.** An empty prompt looks the same in every mode, so visible text is not
used:

- `editorMode: "vim"` gives the prelude `Escape`, `i`, which reaches INSERT from
  NORMAL, INSERT or VISUAL.
- Any other value gives no prelude. Coord already installs `normal` when the owner
  has set nothing.
- Automatic delivery refuses an Escape prelude while `claudeTurnChrome` is true, so
  this new key cannot interrupt a turn.
- The suggestion test (Space) stays off in Vim mode.

`vimInsertPrelude` shrinks to this rule, and other agents get no automatic prelude.

**Copilot Vim.** Nothing new is sent, because Escape interrupts Copilot. If NORMAL
swallows the text, the existing check before Enter does not find the exact message
and withholds Enter.

**Final-review restarts.** Claude needs a closed box or its dim suggestion. Codex needs
`proven`. Antigravity needs a closed box, and `reviewComposerReady` requires that same
box before pasting, so coord never restarts a layout it cannot then deliver to.
Copilot keeps its box check.

## Exact File List to be changed or deleted

Nothing is deleted.

- `src/tmux.ts`: all product changes above.
- `test/tmux.test.ts`: new cases, updated fixtures and changed expectations.
- `test/support/runLoopFixture.ts`: `IDLE_PANE` gains the cursor and a blank row
  before its footer. `grokBox` captures gain the cursor.
- `test/runLoop.workflow.test.ts`: two inline Codex panes use the real gap and
  placeholder.
- `test/runLoop.decisions.test.ts`: one inline Codex pane, same reason.
- `test/runLoop.recovery.test.ts`: one inline busy Codex pane, same reason.
- `test/integration.test.ts`: one inline Codex pane, same reason.
- `docs/readiness-policy.md`: keystroke safety, restart rules, Grok focus, unknown
  suggestions, changed CLI screens and the affected reason codes.
- `docs/coord-driver.md`: how `nudgePrelude` decides on Codex and Claude Vim keys.
- `docs/setup-workspace.md`: the Muse adapter's one-footer rule.

## Exact file list to be created

None. The helpers belong beside the parsers that use them, and every test joins an
existing file.

## Reuse and Scope

- **Parsers reused:** `stripAnsi`, `paneLines`, `PaneLine.row`, `inputRow`,
  `closingRule`, `ruledComposer`, `codexInput`, `composerLineEmpty`, `dialogRow`,
  `CHOICE_OR_KEY`, `rowsHoldPrompt` and `wholePromptPending`.
- **Delivery reused unchanged:** `injectionGate`, `testSuggestion`,
  `splitSendRefusal`, `deliverSplitPrompt`, `typeAndSubmit`, key timing, send
  budgets, holds and reason codes. Only the predicates they call change.
- **Tests reused:** `boxedCodexPane`, `unboxedCodexPane`, `agyPane`, `claudePane`,
  `musePane`, `grokScreen`, `copilotPane`, `nudgePoll`, `over` and `tmuxServers`.
- **Left alone:** the line-anchored trust, account-verify and Claude usage-limit
  checks. They recognize a vendor's blocking screen and never prove readiness.
  `ownerPaneFacts` only observes, and owner reminders still bypass readiness.
- **Not added:** a startup calibration probe, a config option or a dependency.

## Tests

All new cases go in `test/tmux.test.ts`. Scripted captures are enough except for case 5.

1. **Custom status areas.** One table covers Claude, Antigravity, Codex, Grok, Muse
   and Copilot with a hidden footer and with one three-row status:
   `⎇ main ↑1 ↓2 · ready?`, `Thinking… 3 jobs · 42%` and `my own text`. An empty
   prompt is sent once, and an owner draft never receives the message. Today the
   Codex, Grok, Muse and Copilot rows fail, and so does Antigravity's `Thinking…`
   row.
2. **Restarts.** The same two status areas are added to the existing table of idle
   Claude, Antigravity and Codex screens that may be replaced.
3. **Focus.** With a custom status, a hidden cursor or one outside the input blocks
   Codex, Muse, Copilot and Grok. Grok holding this action's pending message without
   focus gets no Enter.
4. **Vim.** Codex `block` sends `i` first and `bar` does not, whatever the footer says.
   Claude with `editorMode: "vim"` sends `Escape`, `i`, and sends nothing during a turn.
5. **Real tmux.** One `skipIf(!tmuxInstalled)` case uses `tmuxServers`. A pane prints
   more than 40 lines, moves the cursor and sets its shape. `capturePane` must mark
   that exact row with that shape. Only real tmux can prove this mapping.
6. **Typed divider.** A Muse draft with an indented `───` row is still a draft.

**Existing expectations that change on purpose:**

- Unknown Codex, Copilot, Muse and Grok footers were refused and are now accepted.
  The dialog cases stay refused. Copilot's three mid-send bad-footer cases become one
  key-instruction case.
- Reworded Codex footers no longer need hook evidence. Plain drafts above them get
  the usual single Space test.
- Blank unboxed Claude and Antigravity prompts move from "restarts" to "deferred".
  The restart suite's default screen becomes `claudePane()`.
- `esc to interrupt`, `esc to cancel` and `Thinking…` below a closed box stop meaning
  a running turn. The same rows above it still do.
- Claude screens with no `❯` report `claude-no-prompt` instead of
  `claude-composer-not-ready`. Both refuse.
- Antigravity prose cases that named the vendor only in the footer gain a banner above.

Commands for the implementer, covering each changed test file in full:

```
pnpm vitest run --config vitest.config.ts test/tmux.test.ts \
  test/runLoop.workflow.test.ts test/runLoop.decisions.test.ts test/runLoop.recovery.test.ts
pnpm vitest run --config vitest.e2e.config.ts test/integration.test.ts
pnpm lint
pnpm typecheck
```

## Alternatives Rejected

- **Geometry without the cursor.** It cannot see Grok's focus once the footer is
  hidden, or Codex's Vim mode. A stale box in scrollback would also look live.
- **Passing a cursor argument everywhere.** About fifteen functions, the
  `TerminalAdapter` interface and its fakes would change, and a caller could pair a
  cursor with a different capture. The in-band marker prevents that.
- **A separate `display-message` call.** The screen can repaint between two calls.
- **A startup probe token.** It types into a live CLI before readiness is known, and
  the cursor already locates the input.
- **Wider footer allowlists.** They break again at the next CLI update.
- **Dropping the dialog check when the cursor is in the box.** The issue's probe saw a
  hidden cursor on all four trust dialogs it observed, but did not measure slash menus
  or mid-session permission prompts. Enter could answer one of those.

## Risks and Mitigations

- **Status text that looks like a dialog still waits.** Examples are numbered rows,
  `Press Enter` or a row starting with `❯`. This is the one limit on arbitrary status
  text. It fails closed, the docs will state it, and `n` still sends.
- **The cursor during active turns is unmeasured.** If Codex hides it mid-turn, a
  queued send waits for a later poll. It costs no send credit.
- **Antigravity may show only `Thinking…` below its box.** Issue 294 added that check,
  and this issue asks to remove it. The spinner above the box still blocks. Ordinary
  sends still need their usual authority, such as a ready receipt, and a restart
  needs a finished turn.
- **Some tmux versions may not report `cursor_shape`.** An empty value is treated as
  not NORMAL. Generated Codex launchers already turn Vim off. The docs will say that a
  custom launcher with Vim on needs a tmux that reports the shape.
- **Older unboxed Claude and Antigravity layouts lose automatic restarts** unless
  Claude shows its dim suggestion. Text below a blank prompt there could be a draft,
  and ending the process would destroy it. `coord skip-final-review` remains.
- **A marker format error could hide text.** Case 5 checks real tmux output, and blank
  captures are never marked.

## Conclusion

The change stays in `src/tmux.ts`. It removes every footer allowlist, takes focus and
Codex Vim mode from tmux's cursor, and keeps dialog detection as a veto only. Custom,
multi-line, reworded and hidden status areas stop blocking delivery and restarts,
except for text that looks like a dialog. Drafts, running turns, dialogs and lost
focus still block automatic keys.
