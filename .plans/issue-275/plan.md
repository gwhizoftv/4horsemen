# Issue 275 Plan — Drag-to-copy across all seven agent windows and window-scoped clipboard gating

## Exact File List to be changed or deleted

- `src/tmux.ts`:
  - Remove `mouseScrollingAgent` so `sessionScrollOptions` sets `mouse on` (alongside `history-limit 50000`) on the primary session and all seven linked agent client sessions (`codex`, `cursor`, `claude`, `antigravity`, `muse`, `gemini`, `opencode`). Preserve `pane-scrollbars on` exclusively for `claude` and `cursor` windows in `windowScrollOptions`.
  - Add a window-level marker option `COORD_COPY_WINDOW_OPTION = "@coord-copy-to-clipboard"` set to `1` on every managed agent window (and never on `control`) via `windowScrollOptions` (invoked by `launchAgent`, `ensureSession`'s live-window repair path, and `agentClientAttachCommand`).
  - Replace static per-linked-session `set-environment -t <client> COORD_COPY_TO_CLIPBOARD 1` with window-driven session environment synchronization helpers (`syncSessionClipboardHook`, `syncSessionClipboardArgs`, `sessionClipboardSyncOptions`) that install three session-scoped hooks on `=${session}:` (`session-window-changed`, `after-select-window`, `after-copy-mode`) and execute an immediate `if-shell -F` sync:
    - Condition: `#{==:#{@coord-copy-to-clipboard},1}`
    - True branch: `set-environment -t =${session} COORD_COPY_TO_CLIPBOARD 1`
    - False branch: `set-environment -r -t =${session} COORD_COPY_TO_CLIPBOARD`
    - Because tmux evaluates `if-shell -F` synchronously and snapshots the session environment synchronously inside `window_copy_copy_pipe` before forking `copy-command`, switching from `control` to an agent window immediately after copying cannot race the already-forked `copy-command` job.
  - Add a small argument-quoting helper (`shellQuoteTmuxArg`, delegating to existing `shellQuote`) for `agentClientAttachCommand` so `=${client}:` (preventing zsh `EQUALS` expansion), `#{...}` formats, and quoted hook bodies execute identically in `/bin/zsh`, `/bin/bash`, and `/bin/sh` as well as inside `ownerTerminalOpenAppleScript`. Ensure `agentClientAttachCommand` selects the agent window and applies `windowScrollOptions` (`@coord-copy-to-clipboard 1`) before installing the clipboard hooks and running the initial `if-shell -F` sync.
  - Add `configureSessionClipboard(session, assertAuthority)` on `TmuxController`:
    - In `startSession`, keep `configureSessionScrolling(session)` before `new-window` (so `history-limit 50000` applies to created panes), then call `configureSessionClipboard(session)` after launching agent windows so the primary session starts on `control` with hooks installed and `COORD_COPY_TO_CLIPBOARD` removed (`-r`).
    - In `ensureSession`, keep `configureSessionScrolling(session)` before the agent loop, create/respawn/repair all agent windows (tagging each with `@coord-copy-to-clipboard 1`) during the loop, and after the loop completes, run `configureSessionClipboard(session, assertAuthority)` on the primary session and repair scrolling (`history-limit 50000`, `mouse on`) plus clipboard hooks and `if-shell -F` sync on every existing linked client `=${client}` (checking `assertAuthority()` after each runner call). Syncing after all agent windows are tagged guarantees that a linked client currently parked on `control` stays blocked from clipboard writes while one viewing any tagged agent window gets `COORD_COPY_TO_CLIPBOARD=1`.
- `test/tmux.test.ts`:
  - Update unit tests for `agentClientAttachCommand`, `ensureSession`, and `configureServerCopyCommand` to assert `mouse on` across all seven agents, `@coord-copy-to-clipboard 1` on agent windows only, session-scoped hooks (`session-window-changed`, `after-select-window`, `after-copy-mode`) and `if-shell -F` sync instead of unconditional `set-environment ... COORD_COPY_TO_CLIPBOARD 1`, unchanged `pane-scrollbars` scoping (`claude`/`cursor` only), and no `-g` or `bind-key`.
  - Extend the isolated live-`tmux` test (`pipes copy-mode selections to the clipboard sink only from coord sessions across all supported agents`) with a lightweight `python3` stdlib `pty` client helper (guarded on `tmux` and `python3` availability) that exercises real SGR mouse press/drag/release in all seven linked agent windows, real mouse wheel scrollback + drag-to-copy from scrollback, and switching a linked Muse client to `control` + copying (via both mouse drag and copy-mode `copy-pipe-and-cancel`) with an immediate switch back to `muse` against a delayed clipboard sink.

## Exact file list to be created

None. All production code changes stay inside `src/tmux.ts` and all unit and live-`tmux` regression tests extend `test/tmux.test.ts`.

## Reuse and Scope

- **Reused production code in `src/tmux.ts`**:
  - `shellQuote` (already imported from `./agentHookSync.js`) for shell-safe quoting of tmux hook/format arguments in `agentClientAttachCommand`.
  - `safeName`, `COORD_COPY_TO_CLIPBOARD_ENV`, `defaultClipboardCommand`, `scopedCopyCommand`, `sessionScrollOptions`, `windowScrollOptions`, `agentClientAttachCommand`, `ownerTerminalOpenAppleScript`, `runTmux`, `TmuxRunner`, and `TmuxController` methods (`configureSessionScrolling`, `configureServerCopyCommand`, `startSession`, `ensureSession`, `launchAgent`).
- **Reused test infrastructure in `test/tmux.test.ts`**:
  - Existing helpers `commandsIn`, `ok`, `noopSleep`, `tmuxInstalled`, and the existing unit tests (`builds one attach command per agent window with terminal profiles`, `ensureSession recreates missing agent windows and respawns a dead pane`, `configures scoped tmux copy-command across all supported agents without overwriting owner config`) plus the existing isolated tmux integration test (`pipes copy-mode selections to the clipboard sink only from coord sessions across all supported agents`).
  - System `python3` standard-library `pty` module inside the existing integration test to attach a pseudo-terminal client without adding any npm dependency or extra file.
- **Scope boundaries**:
  - No new files and no new dependencies.
  - No edits to `scripts/lib/launcher.sh`, `pane-scrollbars` agent selection, server-global `-g` options, key tables (`bind-key`), or `package.json` version.

## Tests

All new and updated cases join the existing file `test/tmux.test.ts`:

1. **Unit tests (updated in place)**:
   - `builds one attach command per agent window with terminal profiles`: verify all seven agents (`codex`, `cursor`, `claude`, `antigravity`, `muse`, `gemini`, `opencode`) emit `history-limit 50000`, `mouse on`, `@coord-copy-to-clipboard 1` on `${client}:${id}`, the three session-scoped hooks (`session-window-changed`, `after-select-window`, `after-copy-mode`), and the initial `if-shell -F` sync; verify only `claude` and `cursor` emit `pane-scrollbars on`; verify no `-g` or `bind-key`.
   - `ensureSession recreates missing agent windows and respawns a dead pane` and `configures scoped tmux copy-command across all supported agents without overwriting owner config`: verify all seven agent windows receive `@coord-copy-to-clipboard 1` (never `control`), all seven linked clients and the primary session receive `mouse on`, hooks, and `if-shell -F` sync (never unconditional `set-environment ... COORD_COPY_TO_CLIPBOARD 1`), existing owner `copy-command` / older tmux / null-or-blank `clipboardCommand` / authority-loss behavior remain preserved, and `ensureSession` tags agent windows before syncing existing linked clients.

2. **Isolated live-`tmux` PTY integration test (extended in place in `pipes copy-mode selections to the clipboard sink only from coord sessions across all supported agents`)**:
   - **Fails before change, passes after**:
     - Attach a real pseudo-terminal client using the actual `agentClientAttachCommand` shell command (via `/bin/sh -c`) for `muse`, and repair pre-existing linked sessions via `ensureSession` for the other six agents (also checking that an already-open linked client viewing `control` during `ensureSession` keeps clipboard writes blocked).
     - Across all seven linked agent windows (`codex`, `cursor`, `claude`, `antigravity`, `muse`, `gemini`, `opencode`), verify `#{mouse}` is `1` and `#{history_limit}` is `50000`, send real SGR left-button press, drag, and release sequences over the printed fixture text, and assert the clipboard file receives the exact selected text (`${id}-drag-selection`) and `#{pane_in_mode}` returns to `0`. (Before this fix, `muse`, `antigravity`, `gemini`, and `opencode` fail because `mouse` is `0`.)
     - Send real SGR mouse wheel-up (`64`) into scrollback in a window with 40+ filler lines (`codex`), verify `#{pane_in_mode}` becomes `1` and scrollback text is visible, drag-and-release across `codex-scrollback-history` to assert the exact scrollback text reaches the clipboard and copy mode exits, and verify wheel-up followed by wheel-down (`65`) exits copy mode cleanly.
     - Wrap the installed `copy-command` with a deliberate delay (`sleep 0.2`) plus a completion marker file. From the linked `muse` client, switch to shared `control` and:
       1. Drag-and-release across `control-window-text` and immediately switch back to `muse` in the same PTY write (`C-b` window switch). Assert the clipboard file keeps `"sentinel-untouched"` after the completion marker appears, while `show-buffer` contains `"control-window-text"`.
       2. Switch to `control`, copy via tmux copy-mode `copy-pipe-and-cancel` with an immediate `; select-window` back to `muse`. Assert the clipboard file keeps `"sentinel-untouched"` while `show-buffer` contains `"control-window-text"`.
       3. Immediately drag-and-release in `muse` again to assert `"muse-drag-selection"` reaches the clipboard.
       (Before this fix, both `control` copies through `coord-9-muse` overwrite the clipboard file.)
     - Retain assertions that copying from primary `coord-9:control` and unrelated `hook-holder` leaves the clipboard file untouched, that `list-keys -T root`, `-T copy-mode`, and `-T copy-mode-vi` remain identical to stock tmux, and that a pre-existing owner `copy-command` is preserved across `ensureSession`.

3. **Verification commands**:
   - Focused run during development: `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts`
   - Mandatory pre-commit suite (owned by the commit hook on product commits): `pnpm check:fast` (`pnpm lint && pnpm typecheck && pnpm test:fast && pnpm test:system`)
   - Final checks (`pnpm check`, including build and e2e) are owned by the coordinator at the approved pin.

## Alternatives Rejected

- **Querying the active window inside `copy-command` (e.g., `tmux display-message -p '#{@coord-copy-to-clipboard}'`)**: Rejected because `copy-command` runs asynchronously in a forked shell without `TMUX_PANE` or format expansion. Switching from `control` to an agent window immediately after copying races the shell process, causing `display-message` to inspect the newly selected agent window and leak `control` text to the clipboard.
- **Rebinding `copy-mode`, `copy-mode-vi`, and `root` keys via `bind-key`**: Rejected because tmux key tables are server-global (risking clobbering owner tmux configuration keybindings and violating the untouched key-table invariant), misses custom owner copy bindings (e.g., vi `y`), and is completely bypassed by direct `send-keys -X copy-pipe-and-cancel`.
- **Removing `control` from linked sessions (unlinking instead of `new-session -t`)**: Rejected because coord's session management relies on grouped linked sessions and the issue explicitly requires safe window switching to the shared `control` window from a linked client.
- **Gating clipboard writes on `#{window_name}` instead of `@coord-copy-to-clipboard`**: Rejected because window names can be renamed by the user or `automatic-rename`; an explicit coord-namespaced window option set only on managed agent windows survives renames and automatically denies both `control` and any newly created non-agent window.
- **Adding `node-pty` as a devDependency**: Rejected to avoid introducing a native dependency when `python3` stdlib `pty` is already available on macOS and Linux for the isolated tmux test.

## Risks and Mitigations

- **Shell quoting in `agentClientAttachCommand` (especially macOS `zsh`)**: Unquoted `=session:` triggers zsh `EQUALS` expansion (`zsh: coord-9-muse not found`), and unquoted `#` or `{,}` triggers comments or brace expansion.
  - *Mitigation*: Quote every non-trivial argument via `shellQuoteTmuxArg` (backed by existing `shellQuote`), keep AppleScript compatibility (no unescaped double quotes inside single-quoted args except those `appleScriptString` already escapes), and execute the real `agentClientAttachCommand` string through a shell in `test/tmux.test.ts`.
- **Sync ordering in `ensureSession` on pre-upgrade or already-open sessions**: Syncing a linked client before tagging agent windows with `@coord-copy-to-clipboard 1` would wrongly clear clipboard writes for an active agent window, whereas unconditionally setting `1` would leak clipboard writes on a client currently viewing `control`.
  - *Mitigation*: Tag all agent windows before running `configureSessionClipboard` on the primary session and existing linked clients, and cover this order in both unit and live-`tmux` tests.
- **Global environment pollution (`COORD_COPY_TO_CLIPBOARD=1` inherited by tmux server)**: `set-environment -u` only drops a session-level override and lets a global `1` fall through to `copy-command`.
  - *Mitigation*: Use `set-environment -r -t =${session} COORD_COPY_TO_CLIPBOARD` on the false branch, matching existing `-r` usage for `COORD_ISSUE`/`COORD_MANUAL`.
- **Same-batch `;`-chained window switches or targeting an inactive window**: `session-window-changed` queues after a `;`-chained command list finishes and does not fire if `copy-mode` targets an inactive window (`copy-mode -t coord-9-muse:control`).
  - *Mitigation*: Pair `session-window-changed` with `after-select-window` and `after-copy-mode` on each coord session so synchronous env updates precede `copy-pipe-and-cancel` in all three cases.
- **Session-level hooks shadowing owner global hooks on coord sessions**: Setting session-scoped hooks on `coord-*` sessions shadows global hooks of the same name only inside those coord sessions.
  - *Mitigation*: Never use `-g` or `bind-key`; unrelated sessions on the same tmux server (verified via `hook-holder`) and pre-existing owner `copy-command` remain completely untouched.
- **Mouse-tracking TUIs with `mouse on` across all seven agents**: Apps that enable terminal mouse tracking could lose mouse events if `MouseDrag1Pane` or `WheelUpPane` were overridden.
  - *Mitigation*: Keep all tmux key tables (`root`, `copy-mode`, `copy-mode-vi`) completely untouched so tmux's stock `#{mouse_any_flag}` and `#{alternate_on}` passthrough behavior stays intact.
- **PTY test timeout (`15_000` ms) or leaked processes**: Spawning many slow clients could flake or leave orphaned processes.
  - *Mitigation*: Reuse one private tmux server and switch a single PTY client across linked sessions after testing fresh `agentClientAttachCommand` attach, poll deterministic markers instead of blind waits, and clean up all PTY child processes and the private tmux server in `finally`.

## Conclusion

Enabling `mouse on` across all seven linked agent sessions fixes drag-to-copy and preserves mouse wheel scrolling in `muse`, `antigravity`, `gemini`, and `opencode`, while moving clipboard authorization to the `@coord-copy-to-clipboard` window option synchronized via session-scoped tmux hooks eliminates `control`-window clipboard leaks — including under immediate post-copy window switches — without touching global keybindings or owner configuration. The change is confined to `src/tmux.ts` and `test/tmux.test.ts` and is ready for review and implementation.
