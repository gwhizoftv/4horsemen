# Plan Review — Issue 355

Reviewed bound plans:
- **codex** (`daf6b372d9d4b5dee5b1691b2034187a38286635`)
- **claude** (`cd19c16d4918f725eb15bcd6235d74989a216fb3`)
- **antigravity** (`bc862be2397ad124d27f13c40f7d97405e927cfa`)

## Findings

### Codex plan (`daf6b372d9d4b5dee5b1691b2034187a38286635`)

1. **Plan claim / section**: *Exact File List* (`src/terminal.ts`, `src/runLoop.ts`) and *Reuse and Scope — Delivering to a newly started agent, item 1* (gating the non-Antigravity Space probe behind a new `startup` flag on `TerminalAdapter.nudge` set only for first JOIN with no prior acceptance/send or `sessionUnused`, and excluding watchdog resends).
   - **Rule that must hold**: Every terminal-delivered agent must recover from an unfamiliar suggested prompt whenever its CLI starts fresh (including after mid-issue crash/relaunch) or renders a suggestion while idle, without unnecessarily widening `TerminalAdapter` or breaking hookless agents.
   - **Concrete failure**:
     1. Muse and Grok have no session lifecycle hooks (`entry.sessionId` stays `null`, so `sessionUnused(entry)` in `src/agentLifecycle.ts:691-693` is always `false`). After JOIN is accepted (`lastAcceptedActionId != null`), if Muse or Grok crashes and is relaunched (or recovered via watchdog resend), `startup` is `false`. An unfamiliar startup prompt in the relaunched CLI is never probed, stalling delivery permanently on `muse-composer-not-ready` or `grok-composer-not-ready`.
     2. Claude, Codex, and Grok also render suggested prompts after completing a turn on later `ready`-authorized actions (where `lastAcceptedActionId != null` and `sessionUnused` is `false`), so gating on `startup` leaves post-turn suggestions permanently blocked.
   - **Smallest correction**: Remove the `startup` option from `src/terminal.ts`, `src/runLoop.ts`, and `test/runLoop.workflow.test.ts`; reuse `TmuxController.spaceTested` inside `src/tmux.ts` on any `<agent>-composer-not-ready` refusal for an eligible idle recognized composer.

2. **Plan claim / section**: *Reuse and Scope — Delivering to a newly started agent, items 3–4* (sharing the Space probe with `deliverGrok` while keeping "Grok's exact message verification before Enter" unchanged).
   - **Rule that must hold**: After a Space probe dismisses a Grok suggestion, `deliverGrok` must still press `Enter` whether Grok swallowed the probe `Space` or retained it as a leading space before the typed action message.
   - **Concrete failure**: If Grok clears its suggestion and leaves the typed `Space` in the composer (`│ ❯  │`), `grokComposerEmpty` returns `true` (spaces trim to empty), so `deliverGrok` reserves the send (`onBegin()`) and types `message`. The composer then holds `" " + message`, which fails `grokComposerHolds(text, [message])` (`src/tmux.ts:487-501`) because `rest.startsWith(text)` rejects the leading space. `grokRefusal` returns `{ status: "busy", reason: "grok-composer-not-ready", stage: "mid-send" }`, causing `CoordinatorRunLoop.deliver` (`src/runLoop.ts:1817-1820`) to raise a `delivery-uncertain` hold after charging a send.
   - **Smallest correction**: Track when the Space probe ran in `deliverGrok` and accept `[message, \` ${message}\`]` in the post-type `grokRefusal` verification for that delivery attempt only.

3. **Plan claim / section**: *Reuse and Scope — Delivering to a newly started agent, item 2* (admitting "the strict single known footer layout for Claude" as eligible for the Space probe).
   - **Rule that must hold**: Coord must never send `Space` into an open Claude permission menu or choice selector.
   - **Concrete failure**: When an unboxed Claude permission menu has its bottom entry selected directly above a known footer line (e.g. `Do you want to proceed?\n  1. Yes\n❯ 2. No\n  auto mode on`), `inputRow(lines, "❯")` selects `❯ 2. No` (`at = 2`), `lines.length === at + 2` holds, and `UNBOXED_FOOTER.claude` matches `auto mode on`. Treating that unboxed single-footer layout as probeable sends `Space` into the menu.
   - **Smallest correction**: Restrict Claude's Space probe to a closed `ruledComposer(paneText, "❯")` box with no dialog below it.

4. **Plan claim / section**: *Reuse and Scope — Deciding whether to restart, item 3* (passing blocking rows through `redactDiagnostic` while claiming to "Preserve ordinary visible spacing" for `"↑/↓ Navigate  enter Select"`, and quoting live `claudeTurnChrome` rows in `idleScreenProblem`).
   - **Rule that must hold**: Quoted wait rows must preserve ordinary visible spacing and not mutate benign text, and `reviewWait` deduplication (`reason !== assignment.waiting` in `src/runLoop.ts:2451-2454`) must not spam logs and `cursors.json` writes on every poll while a turn timer ticks.
   - **Concrete failure**:
     1. `redactDiagnostic` (`src/resourceEvidence.ts:75-85`) runs `.replace(/\s+/g, " ")`, collapsing `"↑/↓ Navigate  enter Select"` into `"↑/↓ Navigate enter Select"` (contradicting the plan's own example/assertion), and replaces any 40+-character alphanumeric/hyphen/underscore run (such as a SHA or long identifier) with `[redacted]`.
     2. Quoting a live `claudeTurnChrome` row containing an elapsed timer (`✻ Thinking… (3s · esc to interrupt)` -> `(4s …)`) changes `reason` every second, defeating `assignment.waiting === reason` in `reviewWait` and writing a new `[WAIT]` log entry and `cursors.json` revision on every tick.
   - **Smallest correction**: Sanitize quoted rows directly (strip ANSI/control characters, bound length, quote with `JSON.stringify` without collapsing spaces), and keep the running-turn wait reason unquoted (`"its screen shows a running turn"`).

5. **Scope, reuse, new files, and tests (Codex)**:
   - Creates no new files and reuses existing test runners/fixtures cleanly.
   - Adds unnecessary cross-module changes (`src/runLoop.ts`, `TerminalAdapter.nudge` signature in `src/terminal.ts`, and `test/runLoop.workflow.test.ts`) solely for the `startup` gate that causes Finding 1; removing that gate keeps the change inside `src/tmux.ts`, `src/terminal.ts` (JSDoc only), `test/tmux.test.ts`, and the two doc files.

---

### Claude plan (`cd19c16d4918f725eb15bcd6235d74989a216fb3`)

1. **Plan claim / section**: *Exact File List — Changes in `src/tmux.ts`, part C* (`shownInput(text, agent)` checks only a closed box for Claude and a composer with known footer + no dialog row for Codex, plus Vim mode, and `nudge` invokes `testSuggestion` on any `<agent>-composer-not-ready` refusal).
   - **Rule that must hold**: Suggestion probing must never type `Space` into an actively running turn.
   - **Concrete failure**:
     1. `harnessPromptReadiness(text, "claude")` (`src/tmux.ts:608-611`) does not check `claudeTurnChrome(text)`. If Claude is mid-turn (`✻ Thinking… (3s · esc to interrupt)`) with text in its closed box, `strictRefusal` returns `claude-composer-not-ready`, `shownInput` accepts the closed box, and `testSuggestion` sends `Space` during the running turn.
     2. `readinessFor(text)` (`src/tmux.ts:2731-2736`) overrides `codex-turn-chrome` to `ready: true` whenever submit keys omit `Escape` (Codex's default is `["Enter"]`). If Codex is mid-turn (`• Working (12s • esc to interrupt)`) with text in its composer, `strictRefusal` returns `codex-composer-not-ready`, `shownInput` accepts the composer, and `testSuggestion` sends `Space` during the running turn.
   - **Smallest correction**: Require `!claudeTurnChrome(text)` for Claude and `harnessPromptReadiness(text, "codex").ready` (no `codex-turn-chrome`) for Codex inside `shownInput`.

2. **Plan claim / section**: *Exact File List — Changes in `src/tmux.ts`, part C* (`shownInput` for Claude requires only a closed box with visible text on row 0).
   - **Rule that must hold**: Coord must never send `Space` when a dialog or menu is open below Claude's prompt box.
   - **Concrete failure**: Neither `harnessPromptReadiness(text, "claude")` nor `claudeInput(text)` (`src/tmux.ts:536-548`) checks `dialogBelow(box.below)`. When Claude's closed box contains text above an open dialog or menu (e.g. `Allow this command? (y/n)` or `▶ 1. Yes\n  2. No`), `strictRefusal` returns `claude-composer-not-ready`, `shownInput` accepts the box, and `testSuggestion` types `Space` while the dialog/menu is active.
   - **Smallest correction**: Reject Claude's box in `shownInput` whenever a dialog or menu row is present in `box.below` (and enforce the same check on Antigravity's box).

3. **Plan claim / section**: *Exact File List — Changes in `src/tmux.ts`, part C* (extracting the existing `nudge` block with the same `spaceTested` memory and passing `shownInput` rows for Grok).
   - **Rule that must hold**: An unchanged owner draft in Grok's focused box must receive at most one `Space` across polls, even after `Space` adds a trailing space inside the `│ ... │` frame.
   - **Concrete failure**: Antigravity's existing block (`src/tmux.ts:2786`) computes the `spaceTested` key as `rows.map((line) => stripAnsi(line.raw).trimEnd()).join("\n")`. Grok composer rows end with a right border `│` (e.g. `│ ❯ owner draft   │`, `src/tmux.ts:456-462`, `test/tmux.test.ts:134`), so `.trimEnd()` does not strip the space added before `│`. On poll 2, `"│ ❯ owner draft    │"` differs from the stored `"│ ❯ owner draft   │"`, so `testSuggestion` sends `Space` repeatedly on every poll.
   - **Smallest correction**: Slice off Grok's closing `│` (`raw.slice(0, raw.lastIndexOf("│"))`, matching `grokComposerEmpty` at `src/tmux.ts:477`) before `.trimEnd()` when forming the `spaceTested` key and checking `composerLineEmpty` on row 0.

4. **Plan claim / section**: *Exact File List — Changes in `src/tmux.ts`, part C* (moving only the refusal-handling probe block into `testSuggestion` and calling it from `nudge` and `deliverGrok`).
   - **Rule that must hold**: `this.spaceTested.delete(target)` must clear stored probe state for every agent once its composer is observed ready, so the same text can be probed again later.
   - **Concrete failure**: `this.spaceTested.delete(target)` in `src/tmux.ts:2812-2813` sits inside `if (agent.id === "antigravity")`, and `deliverGrok` never deletes from `spaceTested`. For Codex, Claude, Muse, and Grok, if a suggestion clears just after the 3-read window (after being saved in `spaceTested`) or a tested draft is cleared and the same suggestion text appears on a later turn/restart, `spaceTested` stays stale and suppresses probing for the remainder of the process lifetime.
   - **Smallest correction**: Call `this.spaceTested.delete(target)` unconditionally in `nudge` once `proofRefusal(paneText, "prompt") === null` (before the Antigravity-only branch), and in `deliverGrok` when `submitOnly` or `grokComposerEmpty(paneText)` holds.

5. **Plan claim / section**: *Exact File List — Changes in `src/tmux.ts`, part C* (Codex `shownInput` checks "no dialog row inside it") and *Exact File List* (omitting `src/terminal.ts`).
   - **Rule that must hold**:
     1. Checking a Codex composer for inline menu/dialog rows must not reject ordinary Codex prompts whose row 0 starts with `› `.
     2. `TerminalAdapter.nudge`'s JSDoc contract in `src/terminal.ts:158-159` must match the generalized all-agent Space probe.
   - **Concrete failure**:
     1. `dialogRow` includes `menuBelow` (`/^[❯›▶➤→>]\s*\S/`), which matches every non-empty Codex row 0 (`› Explain this codebase`); running `dialogRow` directly on `codexTail(text).composer` blocks every Codex Space probe unless row 0 strips its `›` marker first (checking `DIALOG_ROW` on row 0's content and `dialogRow` on `rows.slice(1)`).
     2. Leaving `src/terminal.ts` unchanged leaves the interface comment claiming only Antigravity receives the uncharged Space probe, contradicting `src/tmux.ts` and `docs/readiness-policy.md`.
   - **Smallest correction**: Specify checking `DIALOG_ROW` on Codex row 0 after its `›` marker plus `dialogRow` on `rows.slice(1)`, and add `src/terminal.ts` to the file list for the one-sentence JSDoc update.

6. **Scope, reuse, new files, and tests (Claude)**:
   - Stays strictly within the issue, creates no new files, preserves `TerminalAdapter` and `CoordinatorRunLoop` unchanged, reuses existing scripted pane helpers, and proposes concise, focused tests (plus updating the affected docs). Fixing Findings 1–5 makes it clean and complete.

---

### Antigravity plan (`bc862be2397ad124d27f13c40f7d97405e927cfa`) — self-review gaps found while comparing

1. **Plan claim / section**: *Reuse and Scope — 2. Quoting the blocking screen row in `idleScreenProblem`*.
   - **Rule that must hold**: Wait reasons for running turns must stay stable across ticks so `reviewWait` (`src/runLoop.ts:2451-2454`) does not log and rewrite `cursors.json` every poll.
   - **Concrete failure**: Quoting live turn-chrome rows containing ticking timers (`✻ Thinking… (3s · esc to interrupt)` -> `(4s …)`) changes `assignment.waiting` every second and spams `[WAIT]` logs and state writes.
   - **Smallest correction**: Keep running-turn waits unquoted (`"its screen shows a running turn"` and unquoted `codex-turn-chrome`/`antigravity-turn-chrome`); quote only static blocking rows (dialogs, drafts, unrecognized/extra rows).

2. **Plan claim / section**: *Reuse and Scope — 3. Generalized one-`Space` suggested-prompt probe for all agents* (Codex branch of `spaceProbeBox`).
   - **Rule that must hold**: Coord must never send `Space` into an interactive Codex choice menu.
   - **Concrete failure**: On an unboxed Codex menu above `? for shortcuts` (`› 1. Yes\n  2. No\n  ? for shortcuts`), `codexTail` returns `composer: ["› 1. Yes", "2. No"]` and `footer: ["? for shortcuts"]`. Without checking row 0's content (after `›`) against `DIALOG_ROW` and `rows.slice(1)` against `dialogBelow`, `spaceProbeBox` would send `Space` into the menu.
   - **Smallest correction**: Reject Codex probe candidates when row 0 after `›` matches `DIALOG_ROW` or `dialogBelow(rows.slice(1))` is true, and add a Codex menu test.

3. **Plan claim / section**: *Exact File List to be changed or deleted*.
   - **Rule that must hold**: Readiness and setup documentation describing the Space probe and restart wait behavior must remain consistent with the code.
   - **Concrete failure**: `docs/readiness-policy.md` (lines 186–201, 244, 349) and `docs/setup-workspace.md` (line 526) explicitly state that only Antigravity uses the Space test and that unknown text in Muse/Grok is never probed; omitting both files leaves the docs out of date.
   - **Smallest correction**: Add `docs/readiness-policy.md` and `docs/setup-workspace.md` to the file list and update those sections.

## Conclusion

None of the three plans is ready to implement as written; each has concrete, easily repairable defects:
- **Codex (`daf6b372`)** introduces an unnecessary `startup` gate across `src/terminal.ts` and `src/runLoop.ts` that fails on relaunched hookless agents and post-turn suggestions, misses Grok's leading-space verification after `Space`, allows probing an unboxed Claude permission menu, uses `redactDiagnostic` (which collapses double spaces), and quotes ticking turn-chrome timers.
- **Claude (`cd19c16d`)** has the cleanest architecture and scope (correctly keeping `reviewWait` free of ticking turn timers, updating both doc files, and handling Grok's post-Space leading space), but needs fixes for four concrete Space-probe defects: blocking live turns on Claude/Codex, blocking dialogs below Claude's box, stripping Grok's right `│` border for `spaceTested`, and clearing `spaceTested` for all agents (plus updating `src/terminal.ts` JSDoc and clarifying Codex row-0 menu checking).
- **Antigravity (`bc862be2`)** handles the Space-probe safety guards, Grok border/leading-space details, and `spaceTested` clearing cleanly, but needs to stop quoting ticking turn timers, guard against unboxed Codex menus inside `codexTail`, and include the two doc files.

A single revision incorporating these fixes will yield a minimal, airtight plan.
