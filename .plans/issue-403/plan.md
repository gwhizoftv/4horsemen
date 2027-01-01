# Issue #403 Implementation Plan: Remove All Readiness and Prompt-Detection Dependencies on CLI Status/Footer Areas

## Goal and Architecture Summary

Remove every positive status-area / footer text dependency for prompt detection, readiness, emptiness proofs, pending-prompt detection, Vim/focus detection, and final-review idle checks across all supported agents (`claude`, `antigravity`, `codex`, `grok`, `muse`, `copilot`; `opencode` already uses pull delivery with no tmux footer scraping and stays unchanged).

The design combines two complementary, status-area-free mechanisms inside `src/tmux.ts`:

1. **Atomic visible-viewport + tmux cursor snapshots (`capturePaneSnapshot`)**:
   - Execute `capture-pane -ep -t <target> ; display-message -p -t <target> "\x1f#{cursor_x}\t#{cursor_y}\t#{cursor_flag}\t#{cursor_shape}\t#{pane_height}"` in one tmux command sequence (keeping `"capture-pane"` as `args[0]` so existing unit-test mocks remain compatible and fall back gracefully to `cursor: null`).
   - Capturing the visible viewport (without `-S -40`) aligns `cursor_y` (`0 .. pane_height - 1`) 1-to-1 with `paneRows(text)` row indices.
   - `parsePaneSnapshot(stdout)` strips the `\x1f`-prefixed trailer only when it matches `/^\x1f(\d+)\t(\d+)\t([01])\t([^\t]*)\t(\d+)$/` and the captured body has exactly `pane_height` rows, returning `{ text, cursor: PaneCursor | null }`.
   - When `cursor` is present:
     - `cursorInBox(cursor, topRow, bottomRow)` requires `cursor.visible && cursor.y > topRow && cursor.y < bottomRow` (excluding hidden-cursor trust/permission dialogs, unfocused Grok, and quoted historical boxes above the live prompt).
     - Grok focus comes from `cursorInBox(cursor, topRow, bottomRow)` instead of `Space:prompt` in the footer.
     - Codex Vim NORMAL mode comes from `cursor.shape === "block"` instead of `Vim: Normal` in the footer.
   - Pure-string exported APIs (`harnessPromptReadiness`, `pendingPromptInComposer`, `resolveNudgeKeys`) accept an optional trailing `cursor?: PaneCursor | null` parameter, preserving full signature compatibility while working with structural box geometry + negative-only dialog checks when `cursor` is omitted.
2. **Structural composer geometry + unified negative-only dialog/menu detection (`statusAreaDialogRow`)**:
   - Every tmux-driven composer relies on its structural borders (`ruledComposer`, closed `╭─…╯` box, Muse top/bottom rules, or Codex closed box / dim-placeholder unboxed input) rather than allowlisting any footer wording or row count.
   - Below any composer box, allow `0..N` arbitrary custom status rows (hidden footers, single-line, multi-line, wrapped paths, token arrows, branch names, arbitrary scripts/plugins) and fail closed only on negative dialog/menu evidence (`statusAreaDialogRow`): selected menu entries (`selectedEntry`), question-plus-answer rows, explicit choices/key instructions (`CHOICE_OR_KEY`, also exempting Copilot's `shift+tab to switch` alongside `shift+tab to cycle`, and skipping Antigravity `TASK_ROW` rows), and slash-command completion popups (`/^\/[a-z][\w-]*\s{2,}\S/`).
   - Scope all vendor turn-chrome checks strictly to rows **above** the live composer (never scanning below the composer box).
   - Replace footer-based Vim detection on Claude and Copilot (neither sets DECSCUSR `cursor_shape`) with config-driven (`editorMode: "vim"`) idempotent `Escape` → `i` transition strictly on confirmed-idle empty composers, never sending `Escape` mid-turn.

## Exact File List to be changed or deleted

- `src/tmux.ts`
  - **Atomic cursor snapshot & types**:
    - Export `PaneCursor` (`{ x: number; y: number; visible: boolean; shape: string; height: number }`), `PaneSnapshot` (`{ text: string; cursor: PaneCursor | null }`), and `parsePaneSnapshot(stdout: string): PaneSnapshot`.
    - Add `CURSOR_SNAPSHOT_FORMAT` and private `TmuxController.capturePaneSnapshot(target: string): Promise<PaneSnapshot>` running `["capture-pane", "-ep", "-t", target, ";", "display-message", "-p", "-t", target, CURSOR_SNAPSHOT_FORMAT]`.
    - Keep public `TmuxController.capturePane(target: string): Promise<string>` unchanged for `TerminalAdapter` callers (`runLoop.ts`, `ownerAttention.ts`, `consoleExit`, dead-pane log fallback).
    - Switch all readiness, delivery, suggestion-probe, launch-confirmation, final-review restart, and reminder screen reads inside `TmuxController` (`confirmLaunch`, `restartPane`, `splitSendRefusal`, `testSuggestion`, `deliverSplitPrompt`, `reviewComposerReady`, `remind`, `nudge`) to `capturePaneSnapshot(target)` and thread `snap.cursor` through.
    - Add `cursorInBox(cursor, topRow, bottomRow)` helper and include `topRow` and `bottomRow` on `ruledComposer`, `codexInput`, `museComposer`, and `grokComposer` return shapes.
    - In `claudeUsageRow(plain)`, call `plain.trimEnd().split("\n").slice(-12)` so trailing blank viewport rows from `capture-pane -ep` never hide an active usage-limit banner near the top of a tall pane.
  - **Unified negative-only status-area dialog/menu detection**:
    - Generalize `claudeDialogRow` + `CHOICE_OR_KEY` into `statusAreaDialogRow(rows: readonly PaneLine[]): PaneLine | undefined`:
      - Skip `TASK_ROW` lines in both the `question` loop and `dialogRow` scan.
      - Update `CHOICE_OR_KEY` lookbehind to `(?<!shift\+tab\s+to\s+(?:cycle|switch))` so Copilot's `shift+tab to switch mode` is exempted alongside Claude/Antigravity's `shift+tab to cycle`.
      - Detect slash-command popup menus below the composer (`SLASH_MENU_ROW = /^\/[a-z][\w-]*\s{2,}\S/` on `unframed(line)`), blocking `/help   Show help` / `/model  Switch model` while allowing paths (`/Users/dev/repo   main`, `/clone · ...`) and `/ commands`.
    - Use `statusAreaDialogRow` across all boxed composers (`claude`, `antigravity`, `codex`, `grok`, `muse`, `copilot`) and `bareInputMarker`, replacing broad `DIALOG_ROW` calls below composer boxes (which false-positived on custom status arrows `↑↓`, `?`, and branch names like `fix-enter-key`).
  - **Copilot (`copilot`)**:
    - Delete `COPILOT_MODE_SEGMENT`, `COPILOT_CONTROL_SEGMENT`, `COPILOT_RIGHT_MODEL_SUFFIX`, `COPILOT_STATUS_LINE`, and `isCopilotControlBar`.
    - Rewrite `copilotComposer(paneText, cursor)` to return `ruledComposer(paneText, "❯")` when `box !== null && statusAreaDialogRow(box.below) === undefined && cursorInBox(cursor, box.topRow, box.bottomRow)`. No row-count cap or footer allowlist on `box.below`.
    - Generalize `readClaudeEditorMode` to `readEditorMode(agentRoot: string, vendor: "claude" | "copilot"): unknown`, reading `<agentRoot>/.claude/settings.local.json` for Claude and `<agentRoot>/.github/copilot/settings.local.json` for Copilot.
    - Keep `resolveNudgeKeys` and `remind` stripping `Escape` for Copilot (preserving mid-turn `remind()` safety).
    - In `deliverSplitPrompt`, when `isCopilot && !submitOnly && readEditorMode(agent.root, "copilot") === "vim"`, pass `prelude = ["Escape", "i"]` into `typeAndSubmit`. Track `typed` separately from `began` so `splitSendRefusal` requires an idle, empty composer (`expected = null`, `!copilotTurnChrome`, `cursorInBox`) before each prelude key and before `typeText`, reserves (`onBegin()`) right before `typeText` (or `Enter` when `submitOnly`), and requires exact `copilotComposerHolds` before `Enter`.
    - In `typeAndSubmit`'s split-send branch (`antigravity` / `grok` / `copilot`), sleep `NUDGE_AFTER_PRELUDE_MS` and recheck `assertAuthority()` after each prelude key so `Escape` and `i` arrive as distinct key events before literal text.
    - In `idleInput`, return `null` for Copilot when `readEditorMode(agent.root, "copilot") === "vim"` so `Space` is never sent into Vim NORMAL mode.
  - **Grok (`grok` / `cursor`)**:
    - Delete `GROK_FOOTER` and `GROK_UNFOCUSED`.
    - Rewrite `grokComposer(paneText, cursor)` to parse only the closed rounded box (`╭─…╮`, `│ ❯…│`, `╰─…╯`) after `withoutGrokSidebar`, rejecting when `statusAreaDialogRow(below) !== undefined`, with zero footer row count or wording restrictions.
    - Determine `focused`: when `cursor != null`, `focused = cursorInBox(cursor, topRow, bottomRow)`; when `cursor == null` (pure-string callers/mocks), `focused = !/^│ ❯ Build anything\s*│$/.test(rowsPlain)` (relying strictly on the in-box hint, never the footer).
    - Thread `cursor` through `grokAwaitsFocus`, `grokComposerEmpty`, `grokComposerHolds`, `deliverSplitPrompt`, `splitSendRefusal`, `remind`, and `idleInput`.
  - **Codex (`codex`)**:
    - Delete `CODEX_FOOTER`, `CODEX_FOOTER_ROW`, `codexTail`, `codexDriftTail`, and footer-scanning `codexVimNormal`.
    - Replace `codexVimNormal` with `codexVimNormal(cursor: PaneCursor | null | undefined): boolean => cursor?.shape === "block"`.
    - Extend `codexInput(paneText, cursor)` to return `{ above, rows, typed, below, indent, empty, boxed, topRow, bottomRow }`, and add `codexComposer(paneText, cursor)` validating `!statusAreaDialogRow(input.below)` and cursor placement (`cursorInBox(cursor, input.topRow, input.bottomRow)` when boxed; `cursor.visible && cursor.y >= input.rows[0].row && cursor.y < (input.below[0]?.row ?? cursor.height)` when unboxed and `cursor != null`).
    - Scope `codexTurnChrome(paneText)` strictly to rows **above** Codex's live `›` composer (falling back to the full pane only when no `›` row is present), so long multi-line custom footers never push turn chrome out of the `-8` window or trigger false positives from footer text.
    - Update `codexPromptProblem`, `idleInput`, `pendingPromptInComposer`, `confirmLaunch`, `nudge`, and `remind` to use `codexInput`/`codexComposer` and `codexVimNormal(cursor)` directly (removing the now-unnecessary `codexDriftTail` hook-idle override).
  - **Muse (`muse`)**:
    - Delete `MUSE_FOOTER`.
    - Rewrite `museComposer(paneText, cursor)` to locate the live `❯` row with a matching-column top rule directly above (`CODEX_RULE`, `LABELLED_RULE`, or clipped narrow top rule `/^[─━═]{2,}\s+\S.*(?:[─━═]{2,}|…)$/`) and matching-column closing bottom rule (`CODEX_RULE`) below, plus `statusAreaDialogRow(below) === undefined` and `cursorInBox(cursor, topRow, bottomRow)`. Return `{ rows, below, topRow, bottomRow }` (allowing `0..N` custom footer rows).
    - Thread `cursor` through `museComposerEmpty`, `idleInput`, `pendingPromptInComposer`, and `nudge`.
  - **Claude (`claude`)**:
    - Delete `UNBOXED_FOOTER`.
    - In `harnessPromptReadiness(paneText, "claude", cursor)`: remove `/auto mode|-- INSERT --|-- NORMAL --|-- VISUAL/i`; require either a valid closed `ruledComposer(paneText, "❯")` passing `cursorInBox` (and `!statusAreaDialogRow(box.below)`? Keep dialog refusal in `claudeInput`/`idleInput`/`promptProblem` or `harnessPromptReadiness`: specifically, require a `❯` marker via `ruledComposer` or `inputRow(lines, "❯") >= 0` with cursor check when `cursor != null`, never matching footer mode strings).
    - In `claudeTurnChrome(paneText)`: delete the below-input scan (`|| (at >= 0 && lines.slice(at + 1).some((line) => /esc to interr/i.test(line.plain)))`); inspect only `above` rows.
    - In `nudge()` (`strictRefusal`): refuse Claude delivery (`claude-composer-not-ready`) when `claudeTurnChrome(text)` is true so `Escape` (from `submit` or Vim prelude) is never sent mid-turn.
    - In `vimInsertPrelude`: remove all footer Vim mode regexes (`-- INSERT --`, `-- NORMAL --`, `-- VISUAL --`, `Vim: Insert`, `Vim: Visual`), returning `[]` for all agents (preserving the export without footer scraping).
    - In `claudeNudgePrelude(root)`: remove `visible` footer regex scan; return `readEditorMode(root, "claude") === "vim" ? ["Escape", "i"] : []`.
    - In `idleInput`: remove the `box.below.some((line) => /(?:--\s*|Vim:\s*)(?:Normal|Visual)\b/i...)` footer scan (`resolveNudgeKeys(agent, text).prelude.length > 0` already blocks `Space` whenever `editorMode: "vim"` is configured).
    - In `claudeInput(paneText, cursor)`: check `statusAreaDialogRow(box.below) === undefined && cursorInBox(cursor, box.topRow, box.bottomRow)` for boxed Claude (and cursor row check when unboxed and `cursor != null`).
    - In `promptProblem(paneText, "claude", cursor)`: remove `UNBOXED_FOOTER.claude`; boxed Claude requires empty box + `!statusAreaDialogRow(box.below)` + `cursorInBox`; unboxed Claude passes only if no rows follow `❯` (`lines[at + 1] === undefined`, no earlier unbroken draft, and cursor on `first.row` if present), failing closed with `belowProblem` whenever trailing rows exist without a closing rule.
  - **Antigravity (`antigravity`)**:
    - Delete `UNBOXED_FOOTER.antigravity` from `promptProblem` and `reviewComposerReady`.
    - In `antigravityTurnChrome(paneText)`: delete `if (box?.below.some((line) => inFlightStatusLine(line.plain, "Thinking"))) return true;`; inspect only `box.above` (after the last fence).
    - In `harnessPromptReadiness(paneText, "antigravity", cursor)`: when `ruledComposer(paneText, ">")` is present, evaluate `esc to cancel` and `inFlightStatusLine(..., "Generating|Running|Working")` strictly against `box.above` (after the last fence), never `box.below`.
    - In `antigravityPrompt(paneText, cursor)`: use `statusAreaDialogRow(box.below) === undefined && cursorInBox(cursor, box.topRow, box.bottomRow)` for boxed Antigravity; for unboxed legacy Antigravity, match `/Antigravity|Gemini/i` only above `>` (removing footer `accept-edits`), plus `!statusAreaDialogRow(lines.slice(at + 1))` and cursor row check when `cursor != null`.
    - In `promptProblem(paneText, "antigravity", cursor)`: boxed Antigravity uses `statusAreaDialogRow(box.below)` + `cursorInBox`; unboxed passes only when no rows follow `>` (failing closed otherwise, with no footer allowlist).
    - In `reviewComposerReady`: remove the `UNBOXED_FOOTER.antigravity` branch; use `ruledComposer(screen, ">")` directly.
  - **`pendingPromptInComposer(paneText, agentId, actionId, cursor?)`**:
    - Exclude below-composer status rows for every agent (`claude`, `codex`, `antigravity`, `muse`, `grok`/`cursor`, `copilot`), using each agent's composer row range so an `actionId` displayed in a custom status bar below the composer never triggers submit-only mode.
- `docs/readiness-policy.md`
  - Update **Final review sessions**, **Keystroke safety**, **Changed CLI screens**, and **Reason codes** to document:
    - Zero positive status-area matching across all agents and full support for arbitrary single-line, multi-line, and hidden custom footers.
    - Atomic visible-viewport + tmux cursor snapshots (`cursor_x`, `cursor_y`, `cursor_flag`, `cursor_shape`, `pane_height`) for box focus, trust/dialog exclusion, Grok focus, and Codex Vim NORMAL (`cursor_shape === "block"`).
    - Config-driven `editorMode: "vim"` idempotent `Escape` → `i` prelude for Claude and Copilot on confirmed-idle empty composers, with mid-turn `Escape` prohibition preserved.
    - Removal of footer allowlists (`UNBOXED_FOOTER`, `CODEX_FOOTER`, `MUSE_FOOTER`, `GROK_FOOTER`, Copilot control bar) and below-box turn-chrome scanning, plus negative-only dialog and slash-command menu checks below closed composer boxes.
- `test/tmux.test.ts`
  - Update existing tests that encoded removed footer allowlists or footer-driven Vim/focus assumptions:
    - `promptFor("codex")` -> boxed Codex composer; real-tmux final-review launcher scripts (`claude` and `antigravity`) -> boxed prompts.
    - Copilot unknown-footer tests (re-orient to verify arbitrary/multi-line/hidden custom footers succeed while dialogs, drafts, unboxed screens, and turn chrome still fail closed).
    - Muse empty/custom-footer tests (verify hidden/custom footers succeed while dialogs, slash menus, and turn chrome still fail closed).
    - Grok `clipped`/`unfocused` tests (verify hidden-footer closed box succeeds, unclosed box fails, and cursor `visible: false` / out-of-box `y` drives unfocused detection & Space refocus without `Space:prompt`).
    - Codex `Vim: Normal`, `Unexpected dialog`/`Unexpected row`, and `a reworded Codex footer` tests (use `cursor.shape === "block"` for Vim NORMAL, verify reworded/multi-line/wrapped/unindented footers succeed without `hookIdle`, and verify real dialogs still fail closed).
    - Claude `vimInsertPrelude`, `editorMode`, `no input row` (`done\n  auto mode on` -> `claude-no-prompt`), unboxed restart, and below-box `esc to interr` tests.
    - Antigravity below-box `Thinking…` and unboxed `UNBOXED_FOOTER` restart tests.
  - Add new focused test cases (detailed in **Tests** below).
- `test/support/runLoopFixture.ts`
  - Update `IDLE_PANE` to use closed composer boxes (`─…─\n❯ \n─…─`, `─…─\n> \n─…─`, `─…─\n› \n─…─`) without `? for shortcuts`, so shared run-loop tests no longer depend on the deleted `CODEX_FOOTER` allowlist.
- `test/runLoop.workflow.test.ts`
  - Update the two synthetic unboxed Codex captures (`›\n  ${draft}\n? for shortcuts` -> `›\n  ${draft}\n\n? for shortcuts`, and `${body}\n\n› ${draft}\n\n  ? for shortcuts` -> boxed `─…─\n› ${draft}\n─…─`) so they do not depend on `CODEX_FOOTER`.
- `test/runLoop.decisions.test.ts`
  - Update the synthetic `"› \n? for shortcuts\n"` mock capture to a boxed Codex composer (`"────\n› \n────\n"`).
- `test/integration.test.ts`
  - Update the synthetic `"› \n? for shortcuts\n"` mock capture to a boxed Codex composer (`"────\n› \n────\n"`).

## Exact file list to be created

None. All production changes stay inside `src/tmux.ts`, documentation updates stay inside `docs/readiness-policy.md`, and all new test coverage joins the existing `test/tmux.test.ts` suite.

## Reuse and Scope

- **Reused production helpers & types in `src/tmux.ts`**:
  - `ruledComposer`, `closingRule`, `inputRow`, `span`, `isEdge`, `paneRows`, `paneLines`, `startColumn`, `composerLineEmpty`, `codexInput`, `codexComposerEmpty`, `codexComposerDetail`, `withoutGrokSidebar`, `rowsHoldPrompt`, `wholePromptPending`, `holdsActionId`, `unframed`, `selectedEntry`, `TASK_ROW`, `CHOICE_OR_KEY`, `claudeDialogRow`, `inFlightStatusLine`, `TRUST_DIALOG`, `VERIFY_OVERLAY`, `claudeUsageRow`, `bareInputMarker`, `readClaudeEditorMode` (generalized to `readEditorMode`), `TmuxController.typeAndSubmit`, `TmuxController.deliverSplitPrompt`, `TmuxController.splitSendRefusal`, `TmuxController.testSuggestion`, `NUDGE_AFTER_PRELUDE_MS`, `NUDGE_AFTER_TEXT_MS`.
- **Reused test helpers & fixtures**:
  - `test/tmux.test.ts`: `ok`, `commandsIn`, `noopSleep`, `runnerWithPrompt`, `boxedCodexPane`, `unboxedCodexPane`, `agyPane`, `claudePane`, `musePane`, `grokScreen`, `grokPane`, `besideSidebar`, `tmuxServers` (from `test/support/tmuxServers.ts`).
  - `test/support/runLoopFixture.ts`: `IDLE_PANE`, `safetyFixture`.
- **Scope boundaries**:
  - `src/terminal.ts`, `src/runLoop.ts`, `src/ownerAttention.ts`, `src/agentHookSync.ts`, and `src/setupWorkspace.ts` require no changes: `TerminalAdapter` keeps its existing contract, `runLoop.ts` and `ownerAttention.ts` keep calling `capturePane`/`harnessPromptReadiness`/`ownerPaneFacts`/`paneHasBusyIndicator`/`paneActivityDigest`, and `agentHookSync.ts` already manages `editorMode` in `.claude/settings.local.json` and `.github/copilot/settings.local.json`.
  - OpenCode pull delivery is already compliant and remains untouched.
  - No new files, external dependencies, or `PromptBlockedReason` enum additions are introduced.

## Tests

All new test cases join `test/tmux.test.ts` (using lightweight mock `TmuxRunner` snapshots by default, plus one real-tmux snapshot test gated by `tmuxInstalled` to verify live `capture-pane -ep ; display-message` alignment without unnecessary loops or retries):

1. **Atomic cursor snapshot parsing and live tmux alignment** (`test/tmux.test.ts`):
   - Unit tests for `parsePaneSnapshot`: valid trailer matching `pane_height`, empty `cursor_shape` (tmux < 3.4), missing trailer (plain mock output -> `cursor: null`), mismatched `pane_height` (fails safely to `cursor: null`), and `claudeUsageRow` with trailing blank viewport rows from a tall pane.
   - One isolated real-tmux test (`it.skipIf(!tmuxInstalled)`) verifying `capturePaneSnapshot` (via `nudge` or direct helper) captures exact viewport rows aligned 1-to-1 with `cursor_y`, `cursor_flag`, `cursor_shape`, and `pane_height`.
2. **Custom, multi-line, and hidden status areas across every tmux-driven agent** (`test/tmux.test.ts`):
   - Parameterized test matrix covering all 6 tmux-driven agents (`claude`, `antigravity`, `codex`, `grok`, `muse`, `copilot`) with:
     - hidden footer (0 rows below the box),
     - single-line arbitrary custom status text (including `↑↓` token counts, `?`, branch names like `feature/y/n`, `fix-enter-key`, and the current `actionId`),
     - multi-line custom status bar (4 rows, including Codex 0.180.0's wrapped working-directory path and Claude's 4-row custom status line).
   - Assert for each agent: `harnessPromptReadiness` returns `{ ready: true, reason: "vendor-prompt" }`, `pendingPromptInComposer` returns `false` when `actionId` appears only in the custom footer, automatic `nudge` delivers cleanly (without `hookIdle`), and `restartPane` accepts idle screens for final-review agents (`claude`, `antigravity`, `codex`, `copilot`).
3. **Keystroke-safety preservation with arbitrary footers** (`test/tmux.test.ts`):
   - Drafts inside the composer still refuse across all 6 agents.
   - Active turn chrome above the composer still refuses even with a 6-row custom status bar below Codex's composer; turn-like words inside custom footers below Claude/Antigravity/Codex boxes do not false-block as turn chrome (while dialog key hints like `esc to cancel` below the box still block via `statusAreaDialogRow`).
   - Trust dialogs, permission prompts, numbered choices, `y/n` prompts, key-action instructions, and slash-command popups (`/help   Show help\n/model  Switch model`) below any composer box still fail closed.
   - Cursor exclusion: `cursor.visible === false` or `cursor.y` outside the composer box fails closed across all 6 agents (excluding startup trust dialogs, unfocused screens, and stale quoted boxes in scrollback).
4. **Status-area-free Grok focus detection** (`test/tmux.test.ts`):
   - With a custom status bar (no `Space:prompt`, no `[unified]`): `cursor.visible === false` (or `cursor.y` outside `╭─…╯`) with empty/`Build anything` triggers `Space` refocus and delivers only after recapture shows `cursor.visible === true` inside the box; `cursor.visible === false` with a draft or pending message fails closed without sending `Space` or `Enter`.
5. **Status-area-free Codex Vim NORMAL detection** (`test/tmux.test.ts`):
   - `cursor.shape === "block"` triggers `["i"]` prelude in both `nudge()` and `remind()`, blocks the `Space` suggestion probe, and defers if shape flips between captures.
   - `cursor.shape === "bar"` sends no `i` prelude even if a custom footer prints `"Vim: Normal"` or `"NORMAL"`.
6. **Status-area-free Claude and Copilot `editorMode: "vim"` handling** (`test/tmux.test.ts`):
   - With `editorMode: "vim"` in `.claude/settings.local.json` / `.github/copilot/settings.local.json` and a custom footer (no `-- INSERT --` / `-- NORMAL --`):
     - Confirmed-idle empty composer sends idempotent `["Escape", "i"]` before literal text (with `NUDGE_AFTER_PRELUDE_MS` gaps on Copilot) and delivers cleanly.
     - Unknown suggestion text does not trigger a `Space` probe when Vim mode is configured.
     - Active turn chrome blocks automatic delivery (no `Escape` sent mid-turn) for both Claude and Copilot.
     - Copilot `resolveNudgeKeys` and `remind()` continue to strip `Escape`, and a Copilot Vim prelude interrupted before typing yields `stage: "prompt"` with `0` charges (no false `delivery-uncertain` hold).
7. **Verification commands for implementation**:
   - Run every modified test file in full in the agent clone:
     `pnpm vitest run test/tmux.test.ts test/runLoop.workflow.test.ts test/runLoop.decisions.test.ts test/integration.test.ts`

## Alternatives Rejected

1. **Dynamic startup calibration probe (injecting and erasing a probe token at CLI startup)**:
   - Rejected as unnecessary complexity and keystroke risk. Live empirical testing across all 7 CLIs proved that atomic tmux cursor snapshots (`cursor_x`, `cursor_y`, `cursor_flag`, `cursor_shape`, `pane_height`) chained with visible-viewport `capture-pane -ep` locate every live composer directly without typing any probe characters, without risking accidental submission or side effects if a startup modal appears late, and without maintaining per-session calibration state.
2. **Keeping footer allowlists behind a fallback or widening regexes (`CODEX_FOOTER`, `isCopilotControlBar`, `GROK_FOOTER`, `MUSE_FOOTER`)**:
   - Rejected because Issue #403 explicitly mandates zero positive status-area matching; regex allowlists inherently break on arbitrary user `statusLine` scripts, TUI plugins, hidden footers, and routine vendor copy changes (as already demonstrated by Codex 0.180.0's `NORMAL` footer and wrapped working-directory line, Claude 2.1.358's blank NORMAL footer, and Copilot 1.0.129's `-- INSERT -- ·` prefix).
3. **Changing `TerminalAdapter.capturePane` to return a structured object or changing `args[0]` to `"display-message"`**:
   - Rejected because `capturePane(): Promise<string>` is consumed by `runLoop.ts`, `ownerAttention.ts`, and dozens of test fixtures, and nearly every mock `TmuxRunner` dispatches on `args[0] === "capture-pane"`. Putting `capture-pane -ep` first and chaining `; display-message -p` inside a private `TmuxController.capturePaneSnapshot` achieves atomic real-tmux cursor reads with minimal blast radius and full mock compatibility.
4. **Reading user-global `~/.claude/settings.json` or `~/.copilot/config.json` inside `resolveNudgeKeys`**:
   - Rejected to preserve deterministic clone-local behavior and prevent host developer `$HOME` configuration from leaking into isolated workspaces or unit tests. `agentHookSync.ts` already manages clone-local `editorMode` in `.claude/settings.local.json` and `.github/copilot/settings.local.json`.
5. **Typing a probe character and checking whether `cursor_x` advances to detect Vim NORMAL on Claude/Copilot**:
   - Rejected because typing an unguarded character into an unknown Vim mode can execute a NORMAL-mode command (or leave a stray character if already in INSERT mode) and adds extra capture round-trips. An idempotent `Escape` → `i` sequence strictly on a confirmed-idle empty composer with `editorMode: "vim"` transitions INSERT, NORMAL, and VISUAL cleanly into INSERT without typing stray text.

## Risks and Mitigations

- **Risk: `capture-pane -ep` (viewport only) includes trailing blank rows on tall panes, shifting `.slice(-N)` windows.**
  - *Mitigation*: Audit every `.slice(-N)` consumer. `paneLines`-based helpers already filter blank lines; fix `claudeUsageRow` to `.trimEnd()` before `.slice(-12)`; keep `capturePane` (used by `runLoop.ts`, `ownerAttention.ts`, and dead-pane diagnostics) on `-S -40`.
- **Risk: Removing footer allowlists on unboxed prompts could mistake a multiline draft for an arbitrary custom footer.**
  - *Mitigation*: Unboxed final-review restarts (`promptProblem`) fail closed whenever any row follows the input marker (requiring a closed box or zero trailing rows). Unboxed Codex delivery requires Codex's dim placeholder (which disappears as soon as anything is typed) or a closed box; unboxed bare-marker drift fallback remains gated by `hookIdle()`.
- **Risk: Older tmux versions (< 3.4) do not support `#{cursor_shape}` and expand it to `""`.**
  - *Mitigation*: `parsePaneSnapshot` accepts an empty `shape` field without discarding `x`, `y`, `visible`, or `height`; `codexVimNormal` treats `""` as `false` (no false `i` injection), while `cursorInBox` and Grok focus (`cursor_flag`, `cursor_y`) continue to work on all supported tmux versions.
- **Risk: Sending `Escape` in Vim prelude for Claude or Copilot could cancel an active turn.**
  - *Mitigation*: For Claude, block automatic `nudge` whenever `claudeTurnChrome` is active (above the composer). For Copilot, never include `Escape` in `resolveNudgeKeys` or `remind()`, and in `deliverSplitPrompt` send `["Escape", "i"]` only when `editorMode === "vim"` and `splitSendRefusal` confirms `!copilotTurnChrome`, empty closed box, and `cursorInBox` immediately before each key; reserve send credit only right before typing literal text so a pre-type interruption never causes a false `delivery-uncertain` hold.
- **Risk: Removing positive footer checks could admit a slash-command popup or permission dialog below a closed box.**
  - *Mitigation*: Apply unified `statusAreaDialogRow` (including `selectedEntry`, `CHOICE_OR_KEY`, question+answer pairs, and `SLASH_MENU_ROW`) below every boxed composer, combined with `cursorInBox` (`cursor_flag === 1` and `topRow < cursor.y < bottomRow`) when cursor metadata is present.

## Conclusion

By combining atomic visible-viewport + tmux cursor snapshots (`capturePaneSnapshot`) with structural composer box geometry, unified negative-only dialog/menu checks (`statusAreaDialogRow`), above-composer-only turn chrome detection, `cursor_shape`-driven Codex Vim detection, and config-driven idempotent `Escape` → `i` Vim preludes for idle Claude and Copilot composers, `coord` eliminates all positive status-area dependencies across every supported agent while preserving full keystroke safety and backward compatibility.
