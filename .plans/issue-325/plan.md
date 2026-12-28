# Issue 325 — Browser terminal status bar

## Exact File List to be changed or deleted

- `src/tmux.ts` — In `linkedSessionOptions`, append one command array only when `kind === "xterm"`. Use `["set-option", "-t", `=${link}:`, "status-format[0]", "#[align=left] #{host_short} %H:%M %d-%b-%y"]`. Pass the entire format as one literal argument so tmux expands it on redraw. This replaces the complete default row with a left-aligned short hostname, 24-hour clock and date. It contains no session, window list, pane title or right-hand field.
- `test/tmux.test.ts` — Extend the existing test “keeps Terminal and browser selections independent, even across primary repair” with status format checks.

No deletions.

## Exact file list to be created

None. Both the configuration point and the mixed-view fixture already exist.

## Reuse and Scope

Use the link's `OwnerUiKind` and the exact session target convention of `sessionScrollOptions`. Keep the existing command batching through `joinCommands`. The browser daemon's controller uses `prepareView` for new and idle links. For a running issue, `attachIssue` calls `restoreTerminals`, which calls `ensureSession` before opening only missing clients. Its existing same-group loop calls `configureSessionOptions` with the same linked options even for surviving attached links. No new lifecycle step, client restart, dependency or UI change is needed.

Reuse `realOwnerViews("xterm")`, its isolated `TmuxRunner`, agents, live tabs and cleanup, and the existing `TmuxController` instances and `agentClientManualCommand` invocation. Real tmux here exercises session option inheritance while the views share windows.

## Tests

Extend the single mixed-view case in `test/tmux.test.ts` without adding a server or clients.

1. Before opening browser views, record the effective primary row using `show-options -A -v -t =coord-9: status-format[0]` and check command success. After browser open, read the same option for each fixture agent's exact browser link and require the full literal format above. The baseline inherits the default row. Matching the whole string also excludes title substitution for Claude, Codex or any other agent without relying on the local clock or hostname.
2. Overwrite the live Claude browser row with a sentinel, check the write succeeded, then call `browser.ensureSession(9, agents)` and require the expected row again before any reopen. This catches a launch-only fix. Retain the existing Terminal repair and selection assertions.
3. With the pasted fallback attached, verify the browser row persists and the primary, Claude Terminal and Claude fallback effective rows still match the original primary row. Preserve the existing hook and clipboard checks.

Run `pnpm exec vitest run test/tmux.test.ts` in full with tmux installed during implementation. Report any skipped coverage.

## Alternatives Rejected

Window status options affect shared windows. Global options reach unrelated sessions. Editing only status-left and status-right leaves the window list in the default row. Using pane_title lets task titles replace the machine name.

## Risks and Mitigations

The controller UI can differ from the link kind. In particular a browser fallback uses kind `none` with UI `xterm`, and Terminal repair can revisit browser links. Gate solely on link kind and preserve all existing group checks and clipboard, mouse and selection settings. Set the indexed row directly so repeated repairs replace stale content without appending text.

## Conclusion

One per-session option covers initial browser attachment and recovery for every agent while preserving native and fallback views. The existing mixed-view test checks both isolation and repair.
