# Issue 290 — Verify macOS Terminal attachments to agent windows

The current opener types the clipboard hooks into a fresh login shell. Terminal can set the tab title even when the shell receives only part of that command. Move configuration into the coordinator and count a new view as open only when tmux reports the right client, session and window.

## Exact File List to be changed or deleted

- `src/tmux.ts` — Prepare linked sessions, shorten the Terminal command, capture tab TTYs, verify clients, recover missing views and keep manual fallback commands usable.
- `src/runLoop.ts` — Pass the existing restore authority check through the new asynchronous recovery steps.
- `test/tmux.test.ts` — Extend the opener, diagnostics, linked-session configuration and isolated real-client coverage.
- `test/runLoop.test.ts` — Update injected opener and probe fixtures, recovery assertions and fallback reporting expectations.

No deletions.

## Exact file list to be created

None. The existing controller owns both boundaries and the existing tests supply the tmux server and terminal fixtures.

## Reuse and Scope

Keep `defaultStartEffects`, `defaultManualUi` in `src/cli.ts` and `CoordinatorRunLoop.restoreTerminals` on the same `openOwnerAgentClients` path. This covers start, resume, explicit attach, paused recovery and repeated manual launches. Keep `SessionKey`, `AgentConfig`, `OwnerTerminalLaunch`, `OpenOwnerAgentClientsResult`, `sessionName`, `safeName`, `terminalTitleGroup`, `ownerTerminalWindowTitle` and `resolveTerminalProfile`. Flat sessions still use grouped titles. Manual session names still require the workspace group.

Reuse `TmuxRunner`, `configureSessionOptions` and the controller's injected sleep. Factor only the shared linked-session options and client matching needed by both launch and repair. Keep primary creation, live/dead pane handling, `configureServerCopyCommand`, `configureAntigravityWheel`, environment isolation, teardown and delivery unchanged. Reuse `commandsIn`, `ok`, `noopSleep`, `clipboardAgents`, the temporary executable pattern, the two isolated tmux servers, drag and wheel assertions, and the run-loop `fixture`. No new dependency, launcher script, persistent receipt or workflow state.

## Implementation

1. **Separate automatic and manual commands.** Have `agentClientAttachCommand` and `agentAttachLaunches` supply only `tmux attach-session -t '=coord-7-claude'` with the actual exact link name escaped by `shellQuote`. Keep the current self-contained create-or-attach sequence as a separate printable fallback built from the same option helpers. Use it only for unsupported platforms and failed views, never as input to `do script`. Returning unsupported must require no pre-created links or Terminal calls. A failed view's fallback must work after cleanup. Keep the existing result and logging contracts.

2. **Identify surviving views.** Extend `ownerTerminalListOpenAppleScript` and the injected title probe to return each matching tab's exact custom title and its own TTY, retaining duplicate titles. A window-name substring cannot identify a tab. Read tab-separated `#{client_tty}`, `#{session_name}`, `#{window_name}` and `#{session_id}` from `list-clients -F` through the runner. For `onlyMissing`, join the expected title and TTY to a live row for the exact link. Accept any current window for a surviving client, including control. Skip it without selecting or opening anything. Reuse this check in read-only `agentPlacementDiagnostics` to warn by agent about a missing tab or a titled but unattached tab. Recommend `coord attach N` or `coord manual` as appropriate. Keep test defaults off the host UI.

3. **Prepare each missing view before opening it.** Derive the link from the primary name and sanitized agent ID. Check the exact primary and agent window exist. Inspect existing links by exact name, session ID, group and attachment count before repair or reuse. An unrelated session must never be reconfigured. For a missing link use `new-session -d -P -F '#{session_id}' -s LINK -t PRIMARY`. Keep its returned ID for cleanup even if a later option fails. Keep `destroy-unattached` off while waiting for Terminal, setting it locally in the creation sequence. For a reused idle link, retain its ID separately from those created by this attempt. Select `=LINK:=AGENT` only for a new view on an unoccupied link. Leave attached links in place if their tab identity cannot be confirmed and report the conflict. A stale title with no client on the link is recoverable. Open a fresh tab without typing into or closing the stale shell.

   Send the existing option arrays directly as tmux arguments. Keep shared `windowScrollOptions` applied by primary launch and repair before configuring links. Share `sessionScrollOptions`, `clientWheelOptions` and `sessionClipboardSyncOptions(link, primary)` with the surviving-link loop in `ensureSession`. Run the initial clipboard sync after selection. Preserve the group marker, all four indexed hooks, owner hook slots, conditional wheel table and per-window copy policy. Repair must never select a window on an occupied link.

4. **Verify actual attachments.** Keep the serial Terminal opens. Have `ownerTerminalOpenAppleScript` return `tty of newTab` after setting the custom title and attempting the profile. Propagate the nonempty TTY from `openDarwinTerminalWindows` through `OwnerTerminalOpener` for each launch. Handle each launch separately so a refusal cannot lose earlier results or prevent later attempts. Poll one client list for the pending launches, checking immediately and then every 100 ms for at most five seconds with a finite attempt cap and bounded probe time. Require the returned TTY, exact link name, prepared ID and intended initial window on the same row. Empty client lists are retryable. A missing opener TTY, mismatched client at the deadline or wrong initial window fails verification. Once attached, enable `destroy-unattached` on the prepared link by ID. Check the option write. Count only verified launches and return already-open only when every requested view survived.

5. **Contain failures.** Collect agent-specific errors for preparation, opening, inspection, timeout or finalization and return failed with actionable fallbacks. Preserve successful siblings. On every failed attempt, remove only a link created by this operation that is still unattached. Use a tmux-side conditional on the recorded session ID and `session_attached` so a late client or same-name replacement survives. Never kill a reused link, the primary or any agent pane. Report cleanup errors without hiding the launch failure. Treat an unavailable probe as unknown and avoid duplicating live clients. Pass `restoreTerminals`' existing `assertCurrent` as an optional callback, checking after awaits before subsequent effects. Propagate loss of authority through cleanup and stop further launches. Retain the current tolerance of routine state revisions.

## Tests

- In `test/tmux.test.ts`, replace inline-hook expectations with runner assertions for creation, targeted selection, settings, hook bodies and lifetime ordering across `clipboardAgents`. Capture the actual `osascript -e` argument with a temporary stub returning a TTY. Check the entire `do script` input, title, profile and TTY return. Exercise real hook growth without a production test switch. Compare flat issue 7 with agent `workspace1-codex` and namespace `workspace1` with agent `codex` on separate fake servers. Both produce the same link. The longer primary increases the group-revocation hook bytes. Assert that increase on captured `set-hook` arguments and byte-identical attach-only input. Include grouped manual launch and recovery.
- Extend the existing opener, resume and diagnostic cases with delayed success and a titled tab lacking a client beside a healthy client switched to control. Simulate a wrong TTY, session or initial window, opener failure and timeout using the fake runner and sleep. Assert bounded failure naming the agent, safe cleanup, preservation of reused or newly occupied links, recovery of only the missing view, then idempotent resume. Check the unsupported and failed commands remain runnable without a prepared link.
- In the existing isolated clipboard test in `test/tmux.test.ts`, replace the direct long Muse shell launch with the production preparation and verification path. Supply actual PTYs from the second server, route only the tmux socket to the isolated server and return each outer `pane_tty` independently of the inner client list. Keep at least two clients live together. Check their initial TTY/session/window rows, independent selection, unchanged primary pane IDs and processes, and link removal on detach. Exercise recovery with a titled PTY that never attached, preserving the switched sibling. Target PTY input and capture explicitly. Retain all seven agents' real drag, control-copy denial, scrollback, wheel, owner binding and repair assertions and both servers' cleanup.
- In `test/runLoop.test.ts`, extend the existing paused recovery and routine state-change cases with correlated client rows and returned TTYs. Check named failures and usable fallback output, no duplicate opens or live pane restarts, and no sends or workflow changes. Extend the existing revocation case to lose authority during preparation and verify no subsequent tab opens.

Run `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/runLoop.test.ts` with tmux installed and confirm the isolated cases execute. A skipped PTY test leaves real-client verification outstanding. Leave mandatory hook and coordinator checks to their configured owners. The repository's full product command is `pnpm check`.

## Alternatives Rejected

Shortening hooks or delaying shell input leaves startup dependent on shell timing. The observed 1,024 bytes provide no safe budget. Temporary command files add cleanup and quoting work. A title, successful AppleScript exit or unrelated tmux client cannot prove that a particular new tab attached.

## Risks and Mitigations

An owner may switch windows immediately after startup. Check the intended window only during initial verification and never force it back on resume. A slow shell may outlast the bounded wait. Report the affected agent, guard cleanup against late attachment and let the next recovery inspect live clients again. Keep retries independent of agent launch and never close whole Terminal windows during repair.

## Conclusion

Terminal receives a short exact attach command for every automatic view. The coordinator configures tmux directly, verifies each new tab by TTY and repairs missing views while preserving running agents and owner selections.
