# Issue 317 plan review

## Findings

Line numbers refer to the exported plans. I checked the three exports against their manifest and traced the proposals through the current owner-view, lifecycle and install code.

### Grok — `24d5d9a54f1075797aa5f1b1e104e82714d0ece7`

1. **Lifecycle, lines 31, 67 and 94–95, keeps the opener and missing-view logic unchanged.** A browser must be able to join an issue already visible in Terminal. With one existing client, my in-memory controller check returned `already-open` with zero calls to the injected opener for both values of `onlyMissing`. The filter at `src/tmux.ts:1279` skips occupied links and `prepareView` at lines 1152–55 marks them attached even without that filter. A retained PTY similarly prevents the opener from revealing a closed page. Include `src/tmux.ts` in scope and test Terminal-first attach and reopening with no missing clients.

2. **Dependencies and file map, lines 15–16, 76 and 145.** Installation and build must succeed even if the native module cannot be built. This workspace approves only esbuild. Under [pnpm's build policy](https://pnpm.io/settings/build#allowbuilds) the unreviewed node-pty install script can fail installation before doctor or the manual fallback can run. Include `pnpm-workspace.yaml`, approve the build, make node-pty optional and avoid compile-time resolution of a missing module. Verify a frozen install and build without native support.

3. **Attention, lines 97–104 and 123, maps a ready prompt to idle and only trust dialogs to permission.** An unanswered tool approval must surface on an unfocused tab, and a current accepted action must inform the state. I passed a Claude approval with a selected “1. Yes” and a Codex “Would you like to run the following command?” menu through the existing helpers. Both returned ready with no busy indicator. Both would appear idle, with no notification. Add positive approval evidence at the shared coordinator classifier, retain nudge results and test the transition through answering while the tab stays hidden.

### Claude — `9cb7740cdc28d9692f0e43ea3020f52aed408a50`

4. **Changes in the tmux module, lines 176–178, and reuse, lines 246–248, join another viewer's link.** Independent agent tabs must keep their own selected window. Even after correcting the occupied-link skip in finding 1, two clients of the same linked session share its current window. If Terminal selects agent B in A's link after verification, the browser's A tab sends the next draft to B. The real-view fixture already switches a live link at `test/tmux.test.ts:2141`. Test that switch after both viewers connect. Give each UI an independent selection without moving the other client.

5. **Views and PTYs, lines 149–171, verify the initial PTY and hand off on first output.** Every input-bearing PTY needs verified TTY, session ID, group and window, and a failed browser must leave a usable manual command. A fresh attach can emit a tmux error before exiting. Its output would retire the verified client without proving a replacement. Also, reopening with only retained clients and a failed reveal leaves no newly opened clients to close. The retained client makes `agentClientManualCommand` refuse the link at `src/tmux.ts:645–649`. Verify the actual socket PTY before enabling input, require a bounded page acknowledgment and test a failed reveal after disconnect with the printed command.

6. **Permission evidence, lines 61–65 and 206–210, treats lifecycle updates as display only.** Viewing a prompt must not change workflow or quota recovery. A new field persisted via `mutateAgentLifecycle` increments the shared revision (`src/agentLifecycle.ts:232–246`). If Claude requests permission during a Codex quota read, `src/runLoop.ts:1753–1763` discards the result as stale after spending the reservation, even if delivery fields are identical. Keep display-only observations outside that revision or use the shared pane classification. Test that a concurrent permission update leaves the quota result applicable.

7. **Attention, lines 194 and 206–215, relies on a request hook for Claude and Codex.** A visible approval must remain visible in the UI until resolved. Manual sessions have no issue to record the event against (`src/agentEvent.ts:293–315`), so a real permission menu there never meets the proposed rule. In issue mode an unrelated tool finishing can clear an unrecognized menu while the prompt remains. A five-second silence also cannot establish a visible request. Cover manual mode and parallel completions with direct, positive permission evidence and use unknown for ambiguous observations.

### Codex — `9b6d418349cd8cc862fe5fbe48d07d307d3f7fa6`

8. **Opening, line 56, strips nested-tmux environment markers.** PTY attach, client verification and attention polling must address the server that prepared the link. If coord runs inside a non-default tmux server, clearing TMUX and running a bare attach loses its socket. The new client can miss the live link or target a namesake on the default server. Resolve the [server socket](https://man.openbsd.org/tmux) through the trusted runner and pass it explicitly across daemon operations. Exercise the existing isolated-server fixture without relying on a global default.

9. **Doctor, line 44, checks native load.** Availability must reflect whether a usable viewer can start. Claude reports at line 20 that node-pty 1.1.0 loaded on macOS while its non-executable helper prevented every spawn. Checking only the import would incorrectly report support in that case, also affecting Grok line 110. Probe a short-lived real PTY in a bounded child and reap it. Test successful import followed by spawn failure and document a working packaging remedy. I did not independently reproduce the reported helper mode.

### Shared findings

10. **All three plans reuse `readAgentLifecycle` for attention (Grok 55, Claude 251, Codex 63).** Status polling must be read-only and treat missing evidence as unavailable. For a legacy issue with no lifecycle file this helper calls `initializeAgentLifecycle` and writes a new file (`src/agentLifecycle.ts:213–228`). Merely opening the browser would create coordinator state. Read and validate the existing file with the exported `agentLifecycleStateSchema` without initialization. Assert a missing file stays absent after polling.

11. **Grok 99–104 and Claude 192–199 equate negative pane or wait signals with definite states.** Failed inspection must yield unknown and an allowance alert requires evidence of exhaustion. A simulated nonzero tmux inspection returned `alive: false` at `src/tmux.ts:1680`. The existing classifier also returned `claude-usage-wait` for “Your usage limit has reset” and “Continuing automatically”. These rules would report gone on an inspection error and exhausted after reset. Preserve failure information in the observation runner and distinguish live exhaustion from continuation without changing the send gate.

12. **Grok 89 and 150 rely on a null sink, and Claude 179–181 skips installing hooks on a shared link.** Xterm copy must never invoke coord's pbcopy sink, including after migration. Grok's unchanged `linkedSessionOptions` still grants clipboard access. Claude's existing Terminal link already has that grant and the hooks that renew it. The printed fallback reinstalls the hooks too (`src/tmux.ts:581–618,635–644`). Test a server with the scoped command already present. Keep browser and fallback copy permissions separate from a simultaneous Terminal viewer.

13. **Grok 108–112 and Claude 231–238 add install preflight and installed doctor checks.** The owner must be able to run doctor before wiring the first clone. In a fresh checkout the CLI first requires a workspace locator, and an explicit runtime without a config fails at `src/doctor.ts:476–483`. Neither path reaches an installed xterm check. Expose the same read-only preflight directly from doctor and test an empty runtime without creating a config or starting a daemon.

## Conclusion

Revise before implementation. All three plans preserve tmux as the agent host and reuse the existing controller and test fixtures. Grok's daemon, adapter, attention and theme separation is reasonable, but its file map excludes required integration edits and leaves two asset directories open-ended. Name the concrete assets. Its focused Vitest command also needs the system configuration for CLI, onboard and install suites.

Claude's new daemon, adapter, theme, page and test files have distinct purposes. Its native probe and explicit socket handling address real gaps. The additional hook work needs the isolation in finding 6. Codex's separate viewer links address the shared-window failure, and its new files and focused tests stay within the issue. Both plans can use the existing `realOwnerViews` fixture for client isolation. Claude can extend `quotaFixture` in `test/runLoop.recovery.test.ts` for finding 6 if it adds that file to its map.

This review used static tracing and focused in-memory checks of the baseline. Desktop acceptance and product verification remain implementation work.
