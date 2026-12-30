# Implementation Plan — Issue 355

Fix two terminal readiness false positives in `src/tmux.ts`:

1. **Over-broad dialog detection below prompt boxes (`dialogBelow`) and opaque final-review wait messages**: Claude custom status lines containing `↑`/`↓` token indicators (as in #354), rows ending in `?`, or branch names containing `enter`/`esc`/`press` must not block restarting an idle reviewer, while real dialogs/menus and unsent drafts still block and quote the offending screen row in the wait message.
2. **Startup/unknown suggested prompts across all terminal-delivered agents**: generalize Antigravity's one-uncharged-`Space` behavioral probe (`TmuxController.spaceTested`) to `codex`, `claude`, `muse`, and `grok` (including upgraded `cursor` seats) as well as `antigravity`, so a vendor-rendered sample prompt does not look like an owner draft or busy state.

## Exact File List to be changed or deleted

Changed:
- `src/tmux.ts`
  - Tighten `dialogBelow` via a row-returning `dialogRowBelow` helper and structured `DIALOG_ROW` pattern, splitting `menuBelow` into `isMenuRow` + `menuBelow`.
  - Add `quoteScreenRow` and row-returning turn-chrome helpers (`codexTurnChromeRow`, `antigravityTurnChromeRow`, `claudeTurnChromeRow`) reused by the existing boolean wrappers.
  - Replace boolean `codexProvenEmpty` / `inputProvenEmpty` with reason-returning `codexProvenEmptyProblem` / `inputProvenEmptyProblem`, and update `idleScreenProblem` so every screen-row refusal quotes the exact blocking row (draft, dialog/menu, unrecognized/extra footer row, or running-turn chrome).
  - Return `boxed: closed > 0` from `codexInput` and propagate it through `codexDriftTail`.
  - Generalize `TmuxController.spaceTested` and add `TmuxController.spaceProbeBox` so `nudge` (for `antigravity`, `codex`, `claude`, `muse`) and `deliverGrok` (for `grok`/`cursor` seats) test unknown row-0 text in a recognized idle composer with at most one uncharged `Space` per unchanged draft, clearing `spaceTested` for all agents once ready.
  - In `deliverGrok`, when the Space probe ran and cleared a suggestion, accept both `message` and `` ` ${message}` `` in the post-type `grokRefusal` verification so `Enter` is still sent whether Grok swallowed the probe `Space` or kept it as a leading space.
- `src/terminal.ts`
  - Update the `TerminalAdapter.nudge` JSDoc sentence (currently Antigravity-only) to state that unknown text in an idle agent's recognized prompt box gets one uncharged `Space`, never repeated while that text is unchanged.
- `test/tmux.test.ts`
  - Update existing first-poll expectations on recognized non-empty-row-0 drafts for `codex`, `claude`, `muse`, and `grok` (and update the Grok `deliver` mock so `Space` does not clear `draft` as if it were `Enter`).
  - Add focused tests for the #354 Claude status line, `?`-ending and `enter`/`esc`/`press` branch status lines, real dialogs/menus and drafts quoting the blocking row, and the generalized `Space` suggestion probe and safety boundaries across all agents.

Deleted:
- None.

## Exact file list to be created

None. All production changes live in `src/tmux.ts` (plus a one-sentence JSDoc update in `src/terminal.ts`) and all tests join `test/tmux.test.ts`.

## Reuse and Scope

### Existing helpers, types, and flows reused
- **`src/tmux.ts` screen parsers & predicates**:
  - `stripAnsi`, `paneRows`, `paneLines`, `PaneLine`, `unframed`, `TASK_ROW`, `menuBelow`, `dialogBelow`, `closingRule`, `inputRow`, `ruledComposer`, `composerLineEmpty`.
  - `codexTail`, `codexInput`, `codexDriftTail`, `codexComposerEmpty`, `codexComposerDetail`, `codexVimNormal`, `CODEX_FOOTER_ROW`.
  - `claudeInput`, `claudeTurnChrome`, `claudeNudgePrelude`, `resolveNudgeKeys`, `UNBOXED_FOOTER`.
  - `museComposer`, `museComposerEmpty`, `museTurnChrome`.
  - `grokComposer`, `grokComposerEmpty`, `grokComposerHolds`, `grokTurnChrome`, `grokAwaitsFocus`, `withoutGrokSidebar`, `isGrokSeat`.
  - `harnessPromptReadiness`, `paneHasBusyIndicator`, `antigravityTurnChrome`, `codexTurnChrome`, `idleScreenProblem`.
  - `TmuxController.spaceTested`, `TmuxController.injectionGate`, `TmuxController.sendKey`, `TmuxController.restartPane`, `TmuxController.nudge`, `TmuxController.deliverGrok`, `NUDGE_AFTER_TEXT_MS`, `REVIEW_PANE_CHANGED`.
- **`src/runLoop.ts` and `src/issueReport.ts` (unchanged)**:
  - `CoordinatorRunLoop.superviseReview` already passes `outcome.reason` from `terminal.restartPane` directly into `this.reviewWait(start, cursors, outcome.reason)`, which logs `[WAIT] Issue <n>: the final review by <agent> is waiting: <reason>.` and stores `assignment.waiting` for `renderIssueReport`. No changes to `src/runLoop.ts`, `src/issueReport.ts`, or `src/state.ts` are required.
- **`test/tmux.test.ts` fixtures & helpers**:
  - Reuses `claudePane`, `agyPane`, `boxedCodexPane`, `unboxedCodexPane`, `musePane`, `grokScreen`, `grokPane`, `besideSidebar`, `unfocused`, `ok`, `commandsIn`, `noopSleep`, and the existing `over` / `nudge` / `deliver` / `museNudge` / `attempt` harnesses.

### Exact design details

#### 1. Precision dialog detection (`dialogRowBelow` / `dialogBelow`)
Split `menuBelow` into `isMenuRow(line: PaneLine): boolean` (`/^[❯›▶➤→>]\s*\S/.test(unframed(line))`) and `menuBelow(rows) = rows.some(isMenuRow)`.

Define `DIALOG_ROW` (case-insensitive) to match genuine interactive dialog cues without false-positiving on status lines:
1. **Yes/no choices** (bounded against paths and hyphenated identifiers): `(?<![\w/-])y(?:es)?\s*\/\s*no?(?![\w/-])`
2. **Numbered choices**: `^\[?\d+[.)\]]\s`
3. **Explicit dialog action openers at start of row** (excluding hyphenated identifiers like `allow-foo`): `^(?:allow|approve|confirm|deny|reject)(?![\w-])\b`
4. **Explicit confirmation question openers at start of row** (replacing bare `\?$`): `^(?:do you (?:want|trust)|would you like|are you sure)\b.*\?$`
5. **Arrow-key navigation hints** (replacing bare `[↑↓]` so token counters like `175.9k↑ 354↓` or git `↑2 ↓1` do not match): `(?:↑\s*(?:[/·,]\s*)?↓|↓\s*(?:[/·,]\s*)?↑)\s+(?:to\s+)?(?:navigate|select|move|choose|scroll|switch|cycle)\b`
6. **Explicit `enter` key-action hints** (excluding branch names like `fix-enter-key`, `enter-to-confirm`, `feature/enter`): `(?<![\w/-])enter(?![\w/-])(?:\s*:\s*|\s+)(?:to\s+\w+|select|confirm|continue|submit|accept|proceed|apply|save|run|retry)\b`
7. **Explicit `esc`/`escape` key-action hints**: `(?<![\w/-])esc(?:ape)?(?![\w/-])(?:\s*[:/]\s*|\s+)(?:to\s+\w+|cancel|close|exit|deny|reject|dismiss|back|abort|skip|quit|decline|interrupt)\b`
8. **Explicit `press` key-action hints**: `(?<![\w/-])press(?![\w/-])\s+(?:(?:any|a)\s+key\b|enter\b|return\b|esc(?:ape)?\b|space\b|tab\b|[yn](?![\w/-])|\d(?![\w/-])|\[[^\]]+\]|ctrl\+\w\b|\S+(?:\s+\S+)?\s+to\s+(?:continue|confirm|cancel|exit|close|proceed|retry|accept|select|submit|approve|deny|dismiss|quit|abort|skip)\b)`

`dialogRowBelow(rows)` returns the first row where `!TASK_ROW.test(line.plain) && (isMenuRow(line) || DIALOG_ROW.test(unframed(line)))`, or `null`. `dialogBelow(rows)` returns `dialogRowBelow(rows) !== null`.

#### 2. Quoting the blocking screen row in `idleScreenProblem`
Add `quoteScreenRow(line: PaneLine | string): string`: takes `line.plain` (or `stripAnsi(line)`), collapses control characters (`/\p{Cc}+/gu`) to `" "`, trims, caps at 120 characters with `…`, and quotes with `JSON.stringify`.

Factor row-returning helpers `codexTurnChromeRow`, `antigravityTurnChromeRow`, and `claudeTurnChromeRow` so both the boolean checks and `idleScreenProblem` share a single source of truth.

In `idleScreenProblem(text, agentId)`:
- Unreadable/blank screen: `"its screen cannot be read"`.
- `!readiness.ready`:
  - If `agentId === "antigravity"` and `readiness.reason === "antigravity-no-prompt"`, inspect `ruledComposer(text, ">")` or unboxed `inputRow(lines, ">")` for `dialogRowBelow(...)`; if found, return `` `a dialog is open below its prompt: ${quoteScreenRow(dialog)}` ``.
  - If `readiness.reason === "codex-turn-chrome"` or `"antigravity-turn-chrome"`, quote the matching turn-chrome row when found: `` `its screen does not show an idle prompt (${readiness.reason}): ${quoteScreenRow(row)}` ``.
  - Otherwise: `` `its screen does not show an idle prompt (${readiness.reason})` ``.
- Running turn (`paneHasBusyIndicator` or Claude `claudeTurnChromeRow`): quote the matched row (`its screen shows a running turn: "<row>"`, falling back to `"its screen shows a running turn"`).
- Prompt/dialog/footer validation (`codexProvenEmptyProblem` for `codex`, `inputProvenEmptyProblem` for `claude` and `antigravity`):
  - Non-empty composer (draft): pick the first non-empty composer row (`composerLineEmpty(rows[0].raw, vendor) && rows.length > 1 ? rows[1] : rows[0]`) and return `` `its prompt is not empty: ${quoteScreenRow(row)}` ``.
  - Unboxed contiguous earlier marker row running into the live prompt: `` `its prompt is not empty: ${quoteScreenRow(earlier)}` ``.
  - Unprovably empty unboxed Codex prompt (bare `›` with neither box nor placeholder): `` `its prompt is not provably empty: ${quoteScreenRow(input.rows[0])}` ``.
  - Dialog/menu below prompt: `` `a dialog is open below its prompt: ${quoteScreenRow(dialog)}` ``.
  - Unboxed prompt missing a recognized footer: `` `its prompt has no recognized footer: ${quoteScreenRow(lines[at])}` ``.
  - Unrecognized row below prompt: `` `an unrecognized row is below its prompt: ${quoteScreenRow(row)}` ``.
  - Extra row after unboxed footer: `` `extra text is below its prompt: ${quoteScreenRow(below[1])}` ``.
  - Missing input row: `"its prompt is not visible"`.

#### 3. Generalized one-`Space` suggested-prompt probe for all agents
Extend `codexInput` to return `boxed: closed > 0` and include `boxed` in `codexDriftTail`.

Add `TmuxController.spaceProbeBox(paneText, agent, hookIdle): { boxed: string; needsHookIdle: boolean } | null`:
- **Grok / Cursor (`isGrokSeat(agent.id)`)**: requires `grokComposer(paneText)` with `focused === true`, `!grokTurnChrome(paneText)`, `harnessPromptReadiness(paneText, agent.id).ready`, and `!composerLineEmpty(row0Content, "grok")`. `boxed` is each row's `stripAnsi(raw.slice(0, raw.lastIndexOf("│"))).trimEnd()` joined by `"\n"`.
- **Antigravity**: requires `ruledComposer(paneText, ">")` non-null, `!dialogBelow(box.below)`, and `!composerLineEmpty(box.rows[0].raw, "antigravity")`.
- **Claude**: requires `!claudeTurnChrome(paneText)`, `resolveNudgeKeys(agent, paneText).prelude.length === 0` (skips Vim Normal/Visual mode), `ruledComposer(paneText, "❯")` non-null, `!dialogBelow(box.below)`, and `!composerLineEmpty(box.rows[0].raw, "claude")`.
- **Codex**: requires `harnessPromptReadiness(paneText, "codex").ready` (no `codex-turn-chrome` or `trust-dialog`); uses `codexTail(paneText)` when present (`!codexVimNormal(tail)`), else when `hookIdle` uses `codexDriftTail(paneText)` only if `drift.boxed && !codexVimNormal(drift)` (`needsHookIdle: true`); requires `!composerLineEmpty(rows[0].raw, "codex")`.
- **Muse**: requires `museComposer(paneText)` non-null and `!composerLineEmpty(rows[0].raw, "muse")`.

In `TmuxController.nudge`:
- Trigger the probe whenever `refused?.reason === `${agent.id}-composer-not-ready`` and `!promptPending(paneText)` (covers `antigravity`, `codex`, `claude`, `muse`).
- Skip if `spaceProbeBox` returns `null` or `this.spaceTested.get(target) === probe.boxed`.
- Re-check `injectionGate`, update `confirmed = vendorForeground(gate)`, re-verify `options.review` foreground and `probe.needsHookIdle ? hookIdle() : true`, then send one uncharged `Space` via `this.sendKey(target, ["send-keys", "-t", target, "Space"], options.review)` (mapping `REVIEW_PANE_CHANGED` to `pane-unknown` at stage `"prompt"`).
- Record `this.spaceTested.set(target, probe.boxed)` and poll up to 3 times (`NUDGE_AFTER_TEXT_MS` apart) until `proofRefusal(paneText, "prompt") === null`; otherwise return `refused`.
- Clear `this.spaceTested.delete(target)` for **all** agents once `proofRefusal` passes (before Antigravity's recapture sleep and before sending).

In `TmuxController.deliverGrok`:
- Capture once (re-capturing after `grokAwaitsFocus` if it focused the box).
- If `!submitOnly && !grokComposerEmpty(paneText)`, obtain `probe = this.spaceProbeBox(paneText, agent, false)`; if non-null and not already in `this.spaceTested`, check `injectionGate`, send one uncharged `Space`, store `this.spaceTested.set(target, probe.boxed)`, mark `spaceProbed = true`, and poll up to 3 times (`NUDGE_AFTER_TEXT_MS` apart) until `harnessPromptReadiness(paneText, agent.id).ready && grokComposerEmpty(paneText)` (otherwise return `{ status: "busy", reason: "grok-composer-not-ready", stage: "prompt" }`).
- Clear `this.spaceTested.delete(target)` once `submitOnly` or empty/ready.
- When `spaceProbed` is `true`, pass `[message, \` ${message}\`]` as the post-type expected list to `grokRefusal`, handling both Grok swallowing `Space` and Grok keeping a leading space before `message`.

### Scope boundaries
- Do not change `composerLineEmpty`'s measured ANSI placeholder rules or invent unmeasured color codes.
- Do not add `Space` probing to `restartPane` (killing a live process remains strictly read-only and read-twice, per `TerminalAdapter.restartPane`).
- No new files, dependencies, or workflow/state schema changes.

## Tests

All new and updated tests live in `test/tmux.test.ts` using the existing lightweight in-memory `TmuxRunner` mocks (no real tmux servers, git repos, or extra sleeps — all use `noopSleep` and minimal iteration counts).

1. **Claude status lines ready to restart** (under `describe("restarting a final reviewer in place")`):
   - Exact Issue #354 Claude screen containing `175.9k↑ 354↓`, quota bars, and `⏵⏵ auto mode on (shift+tab to cycle)` -> `{ status: "restarted", replaced: true, begun: 1 }`. (Fails before the fix; passes after.)
   - Status lines with a row ending in `?` (e.g. `Opus 5.6 · 4horsemen-claude · main ?`, `ctx 44%  cost ?`, `5h ?`) and branch names containing `enter`, `esc`, `escape`, or `press` (`fix-enter-key`, `fix-esc-handling`, `fix-escape-codes`, `fix-press-event`, `enter-to-confirm`, `esc-to-cancel`, `press-any-key`) -> ready to restart. (Fail before the fix; pass after.)
2. **Real menus, dialogs, drafts, and running turns still block and quote the blocking row** (under `describe("restarting a final reviewer in place")`):
   - Standalone `Keyboard: ↑/↓ Navigate  enter Select`, `↑/↓ to navigate`, `Enter to confirm · Esc to cancel`, `Allow this command? (y/n)`, `Do you want to proceed?`, numbered choices, and selected menu rows below the prompt box still return `status: "deferred"`, and `reason` quotes the exact blocking row.
   - Typed unsent drafts (boxed single-line, boxed blank-first-line, unboxed) and running-turn chrome across Claude, Codex, and Antigravity still return `status: "deferred"` and `reason` quotes the exact blocking row. (Quote assertions fail before the fix; pass after.)
3. **Generalized one-`Space` suggested-prompt probe for all agents** (under `describe("ruled prompt boxes and hook-idle drift (issue 294)")` and the Grok/Muse/Codex blocks):
   - Clears an unknown startup suggested prompt with one uncharged `Space` and delivers once for `codex` (boxed, unboxed, and reworded-footer boxed with `hookIdle`), `claude` (boxed), `muse`, and `grok`/`cursor` (both when `Space` leaves an empty box and when `Space` leaves a leading space before `message`). (Fail before the fix; pass after.)
   - Tests an unchanged owner draft at most once across polls (3 polls -> exactly one `Space`, zero sends reserved, no submit), re-tests only when draft text changes (ignoring trailing spaces added by `Space`), and never sends `Space` when the gate closes first, across `codex`, `claude`, `muse`, and `grok`.
   - Safety boundary checks (zero `Space` keys sent): blank-first-line multiline drafts, Codex `Vim: Normal` and live turn chrome, Claude `-- NORMAL --` / `-- VISUAL --` / live turn chrome / dialog below box, unfocused Grok draft, and unrecognized layouts.
4. **Update existing draft-protection assertions in `test/tmux.test.ts`**:
   - Update existing first-poll expectations on recognized non-empty-row-0 drafts in `codex`, `claude`, `muse`, and `grok` (mirroring Antigravity's `tested` expectation), and update the Grok `deliver` mock so `Space` does not erase `draft` as if it were `Enter`.

Validation command during implementation:
- `pnpm vitest run test/tmux.test.ts` (run in full, since `test/tmux.test.ts` is the only test file modified).

## Alternatives Rejected

1. **Ignoring `dialogBelow` completely for Claude (`restartPane`)**:
   - Rejected because Claude can display real dialogs and menus below its prompt box (permission prompts, choice lists, `Enter to confirm · Esc to cancel`), and the issue explicitly requires real dialogs/menus below the prompt to continue blocking restarts.
2. **Adding unmeasured ANSI color codes to `composerLineEmpty` for Codex/other agents**:
   - Rejected because vendor CLIs frequently change placeholder styling (as Antigravity did between palette 103 and SGR 90, and as Codex did with its new suggested prompt). Playing whack-a-mole with ANSI codes breaks on the next CLI release, whereas the behavioral one-`Space` probe already proven for Antigravity works regardless of color or wording.
3. **Sending `Space` inside `restartPane` (`idleScreenProblem`)**:
   - Rejected because `restartPane` kills the live process (`respawn-pane -k`) and its contract (`TerminalAdapter.restartPane`) forbids mutating a live pane while deciding whether to kill it. Quoting the blocking row in the wait message makes any unexpected block immediately visible to the owner without risking a destructive restart.
4. **Backspacing the probe `Space` if the text turns out to be a draft**:
   - Rejected for the same reason already documented in `src/tmux.ts`: sending `BSpace` could delete text the owner typed right after the probe, whereas a single trailing space submits nothing and is harmless.

## Risks and Mitigations

- **Risk: Over-tightening `DIALOG_ROW` could miss an unusual single-line dialog.**
  - *Mitigation*: Keep `isMenuRow` (`/^[❯›▶➤→>]\s*\S/`), numbered choices (`1. Yes`, `[1] ...`), `(y/n)`/`yes/no`, action-verb openers (`Allow`, `Approve`, `Confirm`, `Deny`, `Reject`), question openers (`Do you want/trust ...?`, `Would you like ...?`, `Are you sure ...?`), arrow-navigation hints (`↑/↓ Navigate`, `↑/↓ to move`, etc.), and explicit key-action phrases (`Enter to ...`, `enter Select`, `Esc to ...`, `Press ...`). Every existing dialog/menu test in `test/tmux.test.ts` plus standalone `↑/↓ Navigate  enter Select` continues to block.
- **Risk: Sending `Space` into Vim Normal/Visual mode, a dialog, a running turn, or an unfocused Grok box.**
  - *Mitigation*: `spaceProbeBox` strictly requires a recognized idle composer, no dialog below, no live turn chrome, non-empty row 0, no Vim Normal/Visual mode (`codexVimNormal` for Codex; `resolveNudgeKeys(...).prelude.length === 0` for Claude), and `focused === true` for Grok; plus `injectionGate` is re-checked immediately before `Space`.
- **Risk: A literal leading `Space` left by Grok after dismissing a suggestion breaking `grokComposerHolds` before `Enter`.**
  - *Mitigation*: Track `spaceProbed` locally in `deliverGrok` and accept `[message, \` ${message}\`]` in post-type verification only when the Space probe ran in that delivery attempt, leaving strict exact-space matching intact for all other deliveries and drafts.
- **Risk: Quoting terminal rows into `assignment.waiting` could inject ANSI/control sequences or huge lines.**
  - *Mitigation*: `quoteScreenRow` strips ANSI escapes, replaces control characters with spaces, caps length at 120 characters with `…`, and quotes with `JSON.stringify`. `assignment.waiting` lives only in local runtime state and local owner output (never journalled or published to Git/GitHub).

## Conclusion

Tightening `dialogBelow` via `dialogRowBelow`/`DIALOG_ROW`, quoting the blocking screen row in `idleScreenProblem`, and generalizing Antigravity's one-`Space` suggested-prompt probe to all terminal-delivered agents in `src/tmux.ts` solves both halves of Issue 355 with minimal, well-scoped edits across `src/tmux.ts`, `src/terminal.ts`, and `test/tmux.test.ts`, while preserving every safety invariant for drafts, dialogs, Vim modes, and live turns.
