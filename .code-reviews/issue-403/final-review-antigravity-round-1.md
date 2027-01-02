Action: 2c1c8c1c-9308-4211-abec-f35fd5080f9a
Round: 1
Input set hash: 5fe6ed375098117c9b92855ae577c88e9e6c35bda9814e9d1e796fc6157813cf
Reviewed commit: 479514baea181901bd1d4ea864420dfa7a2c59b5

## Findings

### copilot-turn-chrome-cutoff
Severity: minor
Location: src/tmux.ts:652
Rule: Copilot turn-chrome detection must stop above the closed `❯` composer box whenever that box is painted, so user status rows below the box cannot be read as live turn chrome or crowd real turn chrome out of the eight-line window.
Failure: `copilotTurnChrome` computes `cutoff` from `copilotComposer(paneText)` instead of `ruledComposer(paneText, "❯")`. Because `copilotComposer` now returns `null` when the cursor is hidden or outside the box (`box.focused === false`) or when a dialog appears below the box, `cutoff` falls back to `lines.length` and scans the custom status area. With a status row such as `Thinking… 3 jobs · 42%` and a hidden cursor (or a dialog below the box), `harnessPromptReadiness(pane, "copilot")` reports `copilot-turn-chrome` instead of `copilot-no-prompt` and `paneHasBusyIndicator(pane, "copilot")` returns `true`; with a hidden cursor during an active turn and a six-row status area, the status rows fill `.slice(-8)` and make `paneHasBusyIndicator(pane, "copilot")` return `false`. Keystroke safety and ready-state delivery are unaffected because delivery still refuses when unfocused or when a dialog is open.

### bare-input-marker-cursor
Severity: minor
Location: src/tmux.ts:692
Rule: Live input-marker lookup must ignore rows below a visible cursor (`!line.belowCursor`), consistent with `inputRow` and `composerLineAt`.
Failure: `bareInputMarker` locates `at` via `lines.map((line) => COMPOSER_LINE.test(line.plain)).lastIndexOf(true)` instead of `composerLineAt(lines)`. On a drifted Antigravity layout whose custom status area below the visible cursor contains a bare `❯` or `›` row, `at` selects that status row while `inputRow` selects the real `>` row above the cursor, causing `inputRow(...) === at` to fail and unnecessarily refusing the hook-idle fallback.

## Verdict

Outcome: no blockers
The product change stays within the approved file map and amendment, removes all positive status-area matching across all supported tmux-driven agents, preserves keystroke safety and final-review restart guards, adds cursor-coupled capture and comprehensive unit/real-tmux tests, and updates the documentation accurately. Coordinator verification (`pnpm run check`) passed on `479514baea181901bd1d4ea864420dfa7a2c59b5`. Both findings above are minor edge cases that do not break delivery, restarts, or keystroke safety.
