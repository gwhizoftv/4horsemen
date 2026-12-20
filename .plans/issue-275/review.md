# Issue 275 Plan Review

Reviewed plans:
- Codex (`398079fff7dac70ee88f1136151507f5de7b80d0`)
- Claude (`91663a112b6d56ac9051ee61c097af81eaed64d7`)
- Antigravity (`baeeabf633e3f1c72c968b8e2e3a847083ae2829`)

## Findings

### Codex plan (`398079fff7dac70ee88f1136151507f5de7b80d0`)

1. **`Tests` — macOS `script -q /dev/null` with `spawn` fails under non-TTY Vitest stdio**
   - **Plan claim / section**: `Tests` (*"On macOS use the system `script -q /dev/null` with `spawn` to give a real tmux client a fixed-size pseudo-terminal, `TERM=xterm-256color`, the fixture's private socket and empty config."*).
   - **Rule that must hold**: The macOS PTY helper in `test/tmux.test.ts` must attach a real tmux client under Node `child_process.spawn` with piped non-TTY stdio as run by Vitest.
   - **Concrete failure**: On macOS, spawning `script -q /dev/null` with piped stdin fails immediately with exit code `1` and `script: tcgetattr/ioctl: Operation not supported on socket` (empirically verified via Node `spawn` on this host), so the planned drag-to-copy regression test cannot launch a tmux client.
   - **Smallest correction**: Drive the PTY client with `python3` stdlib `pty.openpty()` (with `TIOCSWINSZ`) or a second isolated `tmux` server pane (`tmux -L <outer> new-session -d -x 80 -y 24 ...`) instead of `script -q /dev/null`.

2. **`Reuse and Scope` #2 & #4 — Retiring server `copy-command` and rebinding only 7 keys breaks `DoubleClick1Pane`, `TripleClick1Pane`, custom owner copy bindings, and live pre-upgrade sessions, while mutating server-global key tables**
   - **Plan claim / section**: `Reuse and Scope` #2 (*"reset only that value to the empty server default... Never install a new session-based default"*) and #4 (*"In `copy-mode` and `copy-mode-vi`, extend only the stock `MouseDragEnd1Pane` action and the stock single-command keyboard copies (Emacs C-w, M-w, C-k and vi Enter, C-j, D)... A bare programmatic `copy-pipe-and-cancel` still populates the tmux buffer and has no coordinator-wide clipboard fallback."*).
   - **Rule that must hold**: Coordinator-managed agent windows must preserve macOS clipboard copy across all stock copy-mode copy paths (including `DoubleClick1Pane` and `TripleClick1Pane`), owner copy-mode bindings that call bare `copy-pipe-and-cancel`, direct `send-keys -X copy-pipe-and-cancel`, and any other live pre-upgrade coordinator session on the same tmux server, without mutating server-global key tables (`bind-key`).
   - **Concrete failure**: Leaving `copy-command` empty and updating only those 7 bindings breaks `DoubleClick1Pane` and `TripleClick1Pane` (in `root`, `copy-mode`, and `copy-mode-vi`, all of which call bare `copy-pipe-and-cancel`), custom owner copy-mode bindings (such as vi `y -> send-keys -X copy-pipe-and-cancel`), and bare programmatic `copy-pipe-and-cancel` (empirically verified on tmux 3.7b: the clipboard sink stays untouched). In addition, calling `bind-key -T copy-mode` / `copy-mode-vi` mutates server-global key tables shared with unrelated sessions (violating the existing no-`bind-key` invariant in `test/tmux.test.ts`), and resetting server `copy-command` to `""` breaks clipboard copy for any already-running pre-upgrade coord session on the same tmux server.
   - **Smallest correction**: Keep the scoped server `copy-command` (no `bind-key` mutations) and synchronize each coordinator session's `COORD_COPY_TO_CLIPBOARD` environment from a window user option via session-scoped hooks plus immediate sync.

3. **`Reuse and Scope` #1 — Gating `mouse on` on `clipboardCommand` diverges between `agentClientAttachCommand` and `ensureSession`**
   - **Plan claim / section**: `Reuse and Scope` #1 (*"Extend the existing mouse policy to Codex, Cursor, Claude, Muse, Antigravity, Gemini and OpenCode when the macOS clipboard is enabled, including an injected test sink. Keep the existing three clients' mouse behavior when the sink is disabled. Use the same enabled check for generated attach commands and repair."*).
   - **Rule that must hold**: `agentClientAttachCommand` and `ensureSession` must compute the same mouse policy for any `TmuxController` configuration, including injected test sinks and `clipboardCommand = null`.
   - **Concrete failure**: `agentClientAttachCommand(session, agentId)` does not currently accept a clipboard-enabled parameter, and the plan does not specify adding one. Without it, `agentAttachLaunches` on a `TmuxController` constructed with `clipboardCommand = null` on macOS (or with a non-null test sink on non-macOS) disagrees with `ensureSession` on whether the four newly added agents get `mouse on`.
   - **Smallest correction**: Either turn `mouse on` for all seven linked agent clients unconditionally (matching the primary session), or explicitly add an optional parameter to `agentClientAttachCommand` and pass `this.clipboardCommand !== null && this.clipboardCommand.trim() !== ""` from `agentAttachLaunches`.

- **Scope, reuse, new files, and tests (Codex)**: Stays cleanly within `src/tmux.ts` and `test/tmux.test.ts` with no new files or dependencies (`extractApprovedPaths` yields `['src/tmux.ts', 'test/tmux.test.ts']`) and reuses existing controller methods and test helpers. However, the `script` PTY harness fails under non-TTY `spawn`, and the `bind-key` / empty-`copy-command` architecture mutates server-global key tables and regresses double/triple-click and bare `copy-pipe-and-cancel` copies.

### Claude plan (`91663a112b6d56ac9051ee61c097af81eaed64d7`)

1. **`Design — Per-window environment` & `Exact File List` — `session-window-changed` alone leaks `control` text on same-batch switches and background-targeted `copy-mode`**
   - **Plan claim / section**: `Design — Per-window environment` and `Exact File List to be changed or deleted` — installs only `set-hook -t <client> session-window-changed 'set-environment -F -t <client> COORD_COPY_TO_CLIPBOARD "#{@coord-clipboard}"'`.
   - **Rule that must hold**: Clipboard authorization must follow the window where the selection was made, so copying from `control` through a linked agent client must never write to the clipboard — including when `select-window` and `copy-pipe-and-cancel` run in the same `;`-chained tmux command list or when `copy-mode` targets `<client>:control` while the linked client's active window remains its agent window.
   - **Concrete failure**: Empirically verified on tmux 3.7b:
     - Running `select-window -t coord-9-muse:control ; copy-mode -t coord-9-muse ; send-keys ... copy-pipe-and-cancel ; select-window -t coord-9-muse:muse` in one tmux command list executes `copy-pipe-and-cancel` before tmux runs the queued `session-window-changed` hook, leaving `COORD_COPY_TO_CLIPBOARD=1` and writing `control` text to the clipboard file.
     - Running `copy-mode -t coord-9-muse:control ; send-keys -t coord-9-muse:control -X ... copy-pipe-and-cancel` while `coord-9-muse`'s active window stays on `muse` never triggers `session-window-changed`, leaving `COORD_COPY_TO_CLIPBOARD=1` and writing `control` text to the clipboard file.
   - **Smallest correction**: Also install session-scoped `after-select-window` and `after-copy-mode` hooks with the same sync command, because tmux runs `after-*` hooks synchronously before the next `;`-chained command and in the targeted window's context for `copy-mode`.

2. **`Design — Unchanged` & `Exact File List` — Primary session `coord-N` leaks `control` text if `COORD_COPY_TO_CLIPBOARD=1` exists in tmux's global environment**
   - **Plan claim / section**: `Design — Unchanged` (*"the primary session still never sets the variable, so copying there still never writes"*) and `Exact File List` (primary session never removes or syncs `COORD_COPY_TO_CLIPBOARD`, and linked-client targets omit `=` exact session matching).
   - **Rule that must hold**: Copying from `control` through the primary session must not write to the clipboard even if `COORD_COPY_TO_CLIPBOARD=1` is present in the tmux server's global environment (consistent with how `src/tmux.ts` uses `set-environment -r` for `COORD_ISSUE` and `COORD_MANUAL`), and session targets must avoid tmux prefix-matching ambiguity.
   - **Concrete failure**: If `COORD_COPY_TO_CLIPBOARD=1` is present in the tmux server global environment, the primary session `coord-N` inherits `1` because Claude's plan never runs `set-environment -r` (or sets it empty via `-F`) on `coord-N`, so copying from `coord-N:control` overwrites the clipboard.
   - **Smallest correction**: Also clear/sync `COORD_COPY_TO_CLIPBOARD` on the primary session (using `-r` on non-agent windows or the same window-marker sync hooks) and use exact `=<session>` targets.

3. **`Tests` #2 — Wheel scrolling and scrollback copy test does not verify real mouse wheel scrolling into scrollback plus drag-to-copy**
   - **Plan claim / section**: `Tests` #2 (*"Send a wheel-up event `\e[<64;5;5M` through the pty client to a main-screen fixture newly given mouse (`muse`). Assert the stock `WheelUpPane` put the pane in copy mode (`#{pane_in_mode}` = `1`), then cancel. Keep the existing Codex `history-top` scrollback copy, which must still write `codex-scrollback-history`."*).
   - **Rule that must hold**: Issue #275 requires verifying that wheel scrolling and copying from scrollback are preserved with real mouse gestures, not only programmatic `copy-mode ; send-keys -X history-top ; copy-pipe-and-cancel`.
   - **Concrete failure**: Sending one wheel-up event to a single-line pane (`history_size = 0`) and immediately cancelling never verifies actual scrollback movement or wheel-down exit (`copy-mode -e`), and keeping the programmatic `copyLine("coord-9-codex", "history-top")` can pass even if wheel-scrolling into scrollback and dragging across a scrollback line fails.
   - **Smallest correction**: Send SGR wheel-up events over the multi-line `codex` fixture until `scroll_position > 0`, drag-select `codex-scrollback-history` with SGR mouse events, and assert wheel-down exits copy mode.

4. **`Tests` & `Risks and Mitigations` — Stray backticked dotted tokens widen `extractApprovedPaths`**
   - **Plan claim / section**: `Tests` (standalone `` `vitest.config.ts` ``) and `Risks and Mitigations` (`` `expect.poll` ``).
   - **Rule that must hold**: `extractApprovedPaths` in `src/evidence.ts` extracts every backticked dotted token outside `Reuse and Scope`, so plan prose must not inadvertently widen the approved file scope beyond `src/tmux.ts` and `test/tmux.test.ts`.
   - **Concrete failure**: Running `extractApprovedPaths` on Claude's plan yields `['expect.poll', 'src/tmux.ts', 'test/tmux.test.ts', 'vitest.config.ts']`, inadvertently authorizing changes to `vitest.config.ts` and adding a spurious `expect.poll` entry.
   - **Smallest correction**: Remove backticks around `expect.poll` and keep `vitest.config.ts` inside a multi-word command or under `Reuse and Scope`.

- **Scope, reuse, new files, and tests (Claude)**: Stays strictly within `src/tmux.ts` and `test/tmux.test.ts` with no new files or dependencies, cleanly reuses `scopedCopyCommand`, `shellQuote`, and existing `test/tmux.test.ts` helpers, introduces a zero-dependency outer-`tmux` PTY harness (verified working on tmux 3.7b), and accurately flags the empirically confirmed Antigravity alternate-screen wheel trade-off.

## Conclusion

All three plans stay within the two-file scope (`src/tmux.ts` and `test/tmux.test.ts`) with no new files or npm dependencies.

- **Codex's plan** has a broken macOS PTY harness (`script -q /dev/null` fails with `tcgetattr` under piped `spawn`), mutates server-global `copy-mode`/`copy-mode-vi` key tables while breaking `DoubleClick1Pane`, `TripleClick1Pane`, custom owner bindings, bare `copy-pipe-and-cancel`, and live pre-upgrade sessions, and leaves an unspecified `agentClientAttachCommand` parameter mismatch.
- **Claude's plan** shares the right no-`bind-key`, window-option + session-env architecture (and contributes a clean outer-tmux PTY harness and `set-environment -F` option), but needs `after-select-window` and `after-copy-mode` hooks to stop same-batch and background-targeted `control` clipboard leaks, primary-session clearing against inherited global env, a real wheel+drag scrollback check, and cleanup of stray backticked tokens (`vitest.config.ts`, `expect.poll`) that widen `extractApprovedPaths`.
- **Antigravity's plan** (`baeeabf633e3f1c72c968b8e2e3a847083ae2829`) already covers all seven linked agent windows with `mouse on`, tags only managed agent windows with `@coord-copy-to-clipboard`, keeps server key tables untouched, synchronizes both primary and linked sessions via `session-window-changed`, `after-select-window`, and `after-copy-mode` with `set-environment -r` on exact `=<session>` targets, exercises real PTY drag/wheel/scrollback and immediate post-copy window-switch races, and keeps `extractApprovedPaths` strictly at `['src/tmux.ts', 'test/tmux.test.ts']` (and can also adopt Claude's zero-dependency outer-`tmux` PTY technique if helpful during implementation).
