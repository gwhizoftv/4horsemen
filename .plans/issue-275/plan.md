# Issue 275 — Drag to copy from the selected agent window

Two decisions currently depend on the linked session. Only three clients enable mouse input, and every linked client grants clipboard access even while showing `control`. Enable mouse delivery for all seven macOS clients and resolve the clipboard destination in tmux as it copies the selected text.

## Exact File List to be changed or deleted

- `src/tmux.ts` — fix fresh attach and resume options, replace the session-wide clipboard grant with a window-local destination, and migrate the previous coordinator command.
- `test/tmux.test.ts` — update the existing command and repair assertions and exercise real mouse input and window switches on the isolated server.

No deletions.

## Exact file list to be created

None. The controller and its existing isolated tmux fixture cover both changes.

## Reuse and Scope

1. **Deliver the gesture.** Reuse `agentClientAttachCommand`, `agentAttachLaunches`, `sessionScrollOptions` and `configureSessionScrolling` for both new linked clients and the exact existing client found by `ensureSession`. Extend the existing mouse policy to Codex, Cursor, Claude, Muse, Antigravity, Gemini and OpenCode when the macOS clipboard is enabled, including an injected test sink. Keep the existing three clients' mouse behavior when the sink is disabled. Use the same enabled check for generated attach commands and repair. Preserve quoted separators, independent window selection, primary scrolling, 50,000-line history before pane creation, and the Claude/Cursor-only optional scrollbars. Leave root keys, application mouse forwarding, wheel bindings and global mouse settings alone.

2. **Retire the old grant.** Stop exporting `COORD_COPY_TO_CLIPBOARD=1` in attach and repair. Remove the stale grant on already linked clients during repair. Reuse `defaultClipboardCommand`, the injected `clipboardCommand` and the existing server option probe in `startSession` and `ensureSession`. Recognize the exact old `scopedCopyCommand` output for the coordinator sink and reset only that value to the empty server default. Compare the complete value after removing the output line ending. This migration matters even when an old client stays attached. Never install a new session-based default. Preserve every other nonempty owner command, tolerate unsupported options, skip clipboard setup for a null or blank sink, and retain `assertAuthority` after awaits before further mutations.

3. **Bind the destination to the window.** Set a private window option such as `@coord-copy-command` to the trusted sink as a single tmux argument on the managed agent window. Reuse the window setup in `launchAgent` for new and respawned panes and the live-window repair branch of `ensureSession` for existing panes, including manual sessions. The linked clients share these windows. Never set the option on `control`, a session or a global default. Keep the sink out of the Terminal shell command. Preserve recorder setup and the final respawn order.

4. **Choose the pipe at copy time.** On an empty or migrated server, inspect `list-keys` once. In `copy-mode` and `copy-mode-vi`, extend only the stock `MouseDragEnd1Pane` action and the stock single-command keyboard copies that also relied on the old default (Emacs C-w, M-w, C-k and vi Enter, C-j, D). Keep each original `send-keys -X` action, including end-of-line variants, and append one explicit tmux format argument, `#{?#{==:#{copy-command},},#{@coord-copy-command},}`. Match the table, key and exact stock command, preserve repeat flags and notes by skipping customized entries, and skip missing or already updated bindings. Use a small shared installer in the existing controller because these tables are server-wide. Batch recognized changes with the existing `TmuxRunner` argument convention. Fail safely on an unrecognized table and check mutation errors.

   tmux expands this explicit argument in the copying pane's context and pipes the selection itself to that command. An unmarked window yields an empty argument and falls back to normal tmux behavior. A later owner-defined server command also takes precedence. No selected text, window name or session name is interpolated into shell code. A bare programmatic `copy-pipe-and-cancel` still populates the tmux buffer and has no coordinator-wide clipboard fallback.

## Tests

Extend the following existing coverage in `test/tmux.test.ts`. No new suite, launcher files in the repository, npm dependency or real pasteboard access is needed.

- **Attach, repair and configuration tests.** Reuse `commandsIn`, `ok`, `runSession`, `noopSleep`, the seven-agent list and the fake runner. Replace the four mouse-off expectations and session grants with per-client mouse and per-window destination checks. Cover new, live and respawned windows, exact legacy migration, repeated ensure, a custom binding and owner command, unsupported/disabled configurations and loss of authority. Keep the root-table, history, scrollbar, no-global-mouse and unrelated-session checks. The baseline leaves four clients without mouse delivery and tags whole sessions.
- **One private-server regression.** Extend the existing seven-agent clipboard test using `runTmux`, `cleanEnv`, the temporary launchers, file sink, `expect.poll()` and `finally` teardown. On macOS use the system `script -q /dev/null` with `spawn` to give a real tmux client a fixed-size pseudo-terminal, `TERM=xterm-256color`, the fixture's private socket and empty config. Drain output, wait for the selected client and rendered marker, and detach/reap clients even on failure. Keep the portable isolated copy checks on other hosts by sending a bound copy key to the selected pane. Exercise a fresh generated attach for one of the four affected clients before repair can mask it, then repair preexisting links with mouse off, including Muse.
  - In each linked window reset the sink, send ordinary SGR left press, drag motions and release (0M, 32M, 0m with one-based coordinates) through the client. Select a known substring with unselected neighbors. Check exact bytes and copy-mode exit for each agent. Do not pre-enter copy mode for the visible-line gestures. Also send wheel-up events over Codex's filler lines, wait for positive scroll position and the history marker, and drag across that marker. The old direct `copyLine` helper bypasses the four failing gestures.
  - Keep primary control and unrelated negatives. From the linked Muse client actually select `control`, copy its distinctive line, then repeat with `select-window` back to Muse immediately after copying in the same tmux command list. Exercise both the original bare copy and a real bound copy key such as C-w after selecting the line. Check that the expected text reached the tmux buffer, the switch happened, and the sentinel survived. Use distinct buffers or clear the previous one, and wait for the private server's copy jobs to finish (`show-messages -J` after confirming the copy) before checking the file. Include the inverse agent-to-control switch with exact agent bytes. Seed the old command and linked grant before repair so a stale default cannot silently pass. The baseline writes control text through the linked session.

Run `pnpm run test:fast test/tmux.test.ts` while implementing, with tmux installed on macOS so the gesture path runs. The configured product hooks own `pnpm run check:fast` and `pnpm run test:e2e`. The coordinator owns `pnpm run check` at the approved pin. This plan publication requires only artifact validation.

## Alternatives Rejected

- Enabling mouse alone leaves the shared control window authorized. A session marker or a shell query for the current window can also choose a different window after a switch.
- Putting a window format directly in server `copy-command` fails on tmux 3.7b. A private-server probe received the literal format there. The [tmux copy implementation](https://github.com/tmux/tmux/blob/3.7b/window-copy.c#L2265-L2271) expands the explicit pipe argument before the [server default is considered](https://github.com/tmux/tmux/blob/3.7b/window-copy.c#L5215-L5229).
- A window clipboard hook reading the newest buffer can copy control text. In a private-server probe, an agent copy followed by a control copy in one command list made the agent hook see the control buffer. Passing the selection directly avoids that race.

## Risks and Mitigations

- **Shared key tables.** Change only recognized stock copy actions. Verify owner overrides, untouched root keys and ordinary tmux buffers on unmarked windows. Keep the default handling of applications that request mouse events and avoid hijacking their wheel or click handling.
- **Gesture timing.** Use stable terminal dimensions and known row positions, pin the fixture's mode keys for predictable endpoints, and poll observable state with bounded timeouts. Check both copy tables. A private tmux 3.7b pseudo-terminal probe verified exact substrings on a visible line and after wheel scrolling. The implementation test must still exercise all seven links.

## Conclusion

The acceptance criteria are exact clipboard bytes after real drag release in all seven linked windows and from scrollback, plus an unchanged clipboard for control copies through either session, even across an immediate window switch.
