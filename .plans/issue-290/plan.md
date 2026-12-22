# Issue 290 — Verify macOS Terminal attachments to agent windows

Terminal can title a tab even when the login shell receives only part of its startup command. Configure the linked session through tmux before opening the tab. Verify a new tab by its TTY and initial window. On resume, preserve any live client on the verified link, including a client whose owner changed windows or renamed the tab.

## Exact File List to be changed or deleted

- `src/tmux.ts` — Separate the automatic command from the printable fallback, check session identity before repair, prepare links, verify new attachments with bounded client queries, handle cleanup and diagnostics, and disable host Terminal defaults under Vitest.
- `src/runLoop.ts` — Pass the existing restore authority check through the asynchronous opening and verification steps.
- `test/tmux.test.ts` — Extend command, configuration, recovery and diagnostic cases and reuse the isolated tmux fixtures for slow-shell issue and manual attachments.
- `test/runLoop.test.ts` — Update opener and runner fixtures, fallback expectations and tests for interrupted or paused recovery.

No deletions.

## Exact file list to be created

None. Both implementation boundaries and the required test fixtures already exist.

## Reuse and Scope

Keep `defaultStartEffects` and `defaultManualUi` in `src/cli.ts` and `CoordinatorRunLoop.restoreTerminals` using `openOwnerAgentClients`. This covers issue start, resume, explicit attach, paused recovery and repeated manual launches. Preserve `SessionKey`, `AgentConfig`, `OwnerTerminalLaunch`, `OpenOwnerAgentClientsResult`, both reporters, serial Terminal opening and the existing primary session and agent lifecycles. Keep `sessionName`, `safeName`, `terminalTitleGroup`, `ownerTerminalWindowTitle` and `resolveTerminalProfile` for flat, nested and workspace-grouped manual sessions.

Use `TmuxRunner`, `runTmux`, `configureSessionOptions` and the injected sleep. Share the linked options between preparation and repair, and share client inspection between opening and diagnostics. Keep `configureServerCopyCommand`, `configureAntigravityWheel`, the existing pane launch and repair order, environment isolation, delivery and teardown. Retain `OwnerTerminalTitleProbe` for diagnostic wording only. No new dependencies, persistent state, launcher files or locks.

Reuse `commandsIn`, `ok`, `noopSleep`, `clipboardAgents`, the temporary executable pattern, the isolated runner and outer PTY server, the seven-agent drag and wheel test, and the run-loop `fixture` and `safetyFixture`. Keep host UI isolation consistent with `src/detachIssue.ts`.

## Implementation

### 1. Separate Terminal input from the printed fallback

Have `agentClientAttachCommand` and `agentAttachLaunches` produce only a command such as `tmux attach-session -t '=coord-7-claude'`. Derive the exact link name once from the primary and sanitized agent ID and quote the target with `shellQuote`. Keep title escaping and best-effort profile application in `ownerTerminalOpenAppleScript`. Return `tty of newTab as text` from inside the Terminal block. Have `openDarwinTerminalWindows` and the injected `OwnerTerminalOpener` return the trimmed TTY for each individual launch. An empty TTY or an AppleScript error fails that agent.

Keep the existing self-contained create-or-attach sequence as a separate printable command for an initialized shell. It must select the exact agent window and include link lifetime, scrolling, wheel and clipboard configuration even if the automatic attempt removed the link. Never pass this sequence to `do script`. With no opener, return `unsupported` and those commands before querying or preparing links. When `process.env.VITEST !== undefined`, default the opener, closer and title probe to `null` on every platform. Only explicitly injected implementations run in tests.

### 2. Distinguish a surviving client from a new launch

Read `#{client_tty}`, `#{session_name}`, `#{session_id}`, `#{session_group}` and `#{window_name}` together with `list-clients -F`. Use exact session names and IDs and compare the link's group with the actual nonempty group of the exact primary. Two ungrouped sessions do not establish membership. A primary can be ungrouped before its first link, so refresh group information after creation.

Start the `onlyMissing` opening pass with a bounded listing. On a nonzero exit, rejection, unusable response or timeout, return `failed` naming the affected agents and the inspection error. Stop before link configuration, selection or opening. Never infer absence from failed inspection. A successful empty listing means there are no clients.

Any live row on the verified link is sufficient for recovery, regardless of TTY, terminal application, custom title or current window. Skip it entirely in the opening pass, with no reselection, reconfiguration, fallback or duplicate. Return `already-open` when all requested views survive. A titled tab with no client cannot suppress recovery. Open a replacement without typing into or closing the stale shell.

In `agentPlacementDiagnostics`, preserve the existing pane checks. Suppress Terminal warnings for healthy clients even if an old titled shell remains. Only use the existing title probe to distinguish a missing tab from a titled tab without a client. Report unknown client state on inspection failure. Suggest `coord attach N` or `coord manual` for a missing view. Keep diagnostics read-only.

### 3. Prepare and repair verified links

Verify the primary with `has-session -t =PRIMARY` and check the exact agent window before creating a view. Inspect existing sessions by exact name, ID, group and attachment count, including in the surviving-link loop of `ensureSession`. Skip unrelated sessions during repair and report a name collision when opening. Never configure, select, kill or offer a command that takes over an unrelated same-name session.

For a missing link use `new-session -d -P -F '#{session_id}' -s LINK -t =PRIMARY` with a link-local `destroy-unattached off` in that invocation. Record the returned ID immediately, including on partial failure, before any further configuration or authority check. Verify membership, then select and configure separately. For a reused idle link, remember its ID without claiming creation. Keep the link alive until verification. Only select `=LINK:=AGENT` for a new view on an idle link. Recheck occupancy before changing selection and preserve a newly attached client.

Apply the existing argument arrays directly through the runner. Keep shared window marking and scrollbars in `windowScrollOptions` on primary launch and repair, with exact window targets. Share `sessionScrollOptions`, `clientWheelOptions` and `sessionClipboardSyncOptions(link, primary)` with `ensureSession`. Preserve the copy group, four indexed hooks, owner hook slots and conditional Antigravity table. Sync clipboard permission after initial selection. The separate existing repair of settings on verified surviving links remains necessary for pre-upgrade sessions. That repair never selects a window and the opening pass does not repeat it for a healthy view.

### 4. Verify each new tab and bound the wait

Open prepared views serially. Retain each returned TTY and prepared ID, isolating opener errors so other agents can still succeed. Poll one client list for pending tabs immediately and then every 100 ms, with at most 50 attempts and a shared five-second elapsed deadline. Give the initial inspection its own five-second limit and each poll only the remaining verification time. Set a timer for each query and clear it when the query finishes. On expiry, return a timeout even if an injected runner never resolves. Cancel the local tmux query through an optional abort signal to `runTmux` and ignore late results. Preserve the existing environment argument and unrelated runner behavior. Avoid an unbounded final query.

For each new tab require the returned TTY, exact link name, prepared session ID, verified group and intended initial window on the same row. Retry missing rows within the deadline. Report an incorrect initial window on first attachment to the expected link. Never force a window back. After a verified attachment, set `destroy-unattached on` by ID for both newly created and reused idle links and check the write. Return `opened` with the verified count on success. Otherwise return the existing `failed` result naming failures and reasons, with usable commands only for missing views safe to attach. Preserve successful siblings.

### 5. Contain failures and respect recovery authority

From `restoreTerminals`, pass `assertCurrent` as an optional callback to `openOwnerAgentClients`. Check it after awaited operations and before subsequent effects, including between opens and during polling. Completion, abandonment or a roster drop stops additional launches. After cleanup rethrow the authority error. Routine state revisions remain allowed.

On preparation, launch, verification or finalization failure and on interrupted recovery, clean up only IDs created by this call that remain unused. Check `session_attached` equals zero and conditionally kill by that same ID in one tmux-side `if-shell -F` operation. A missing ID never permits a name-based kill. Preserve late clients, replacements, reused links, the primary and all agent panes. Bound cleanup following a stalled inspection and report cleanup errors alongside the original failure.

## Tests

1. **Terminal input and configuration** in `test/tmux.test.ts`. Extend the existing command and AppleScript cases. Capture the actual `osascript -e` argument with an explicitly injected Darwin opener and a temporary stub returning a TTY. Assert the exact attach-only input, title, profile and TTY return. Compare flat issue 7 with agent `workspace1-codex` and namespace `workspace1` with agent `codex` on separate fake servers. The link name is identical. Assert increased bytes in the real group-revocation hook arguments and byte-identical unmodified `do script` text. Move automatic hook, scrollbar and wheel expectations to runner arguments across `clipboardAgents`. Retain full fallback assertions for unsupported and failed openings after cleanup.
2. **Recovery and failure cases** in `test/tmux.test.ts`. Extend the existing opener and diagnostics cases. Recover a titled tab without a client beside a renamed or manually attached client switched to control. Assert no warning, fallback, selection or duplicate for the survivor, no warnings after recovery despite the stale tab, and `already-open` on repeat. Exercise a nonzero initial listing with an attached client and a stalled probe using fake timers. Assert bounded named failure and no opening or link changes. Check unrelated same-name sessions in both repair and open. Cover delayed success, wrong TTY, link, group, ID or window, opener failure and timeout using table-driven variants. Verify lifetime ordering on new and reused links and guarded cleanup after failed selection, including a prefix-only window match, late client and replacement ID.
3. **Real clients at shell startup** in `test/tmux.test.ts`. Reuse the isolated tmux servers for issue and `coord-manual-<group>` launch and reattachment. Clear inherited tmux variables and start each outer PTY with a delayed interactive shell. Use the existing temporary executable pattern on the PTY's PATH to route tmux to the isolated inner socket. Before the shell starts reading, type the exact extracted `do script` text with `send-keys -l` followed by Enter. Return the outer `#{pane_tty}` independently of the inner client listing. Confirm initial TTY, session and window for concurrent views. Simulate one titled PTY that never attaches, check named failure and unused-link removal, switch its healthy sibling to control, then recover only the missing client. Check independent selections, unchanged primary pane IDs and PIDs, idempotent resume and link removal on detach. Keep the existing seven-agent clipboard test on the production Muse opening path with explicit PTY targets. Retain drag, denied control copies, scrollback, wheel, owner settings and repair assertions. Clean up both servers. Keep real timeout recovery separate from the longer drag sequence to fit the existing test timeout.
4. **Run-loop behavior** in `test/runLoop.test.ts`. Update the existing paused, routine-revision and initialization fixtures for client rows and TTY results. Verify named failures, usable fallback output and no duplicate launch, live pane restart, send or workflow change. Exercise loss of authority during preparation and confirm no later tab opens. Keep the default UI disabled in the existing safety fixture.
5. **Manual macOS check before release.** In a test workspace with several agents, run `coord manual` or `coord attach N`. Confirm the actual AppleScript returns a nonempty TTY immediately for each new tab. Compare those TTYs with `tmux list-clients -F '#{client_tty} #{session_name} #{window_name}'`, the titles, profiles and initial agent windows. Change one client's window, close another and repeat. Only the missing view should reopen. Automated tests never drive Terminal.app.

During implementation run `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/runLoop.test.ts` with tmux installed and confirm the real-client cases execute. A skipped PTY case leaves that verification outstanding. The full product command is `pnpm check`. Leave mandatory hook and coordinator suites to their configured owners.

## Alternatives Rejected

Delaying input or shrinking the hook text still depends on shell timing. The observed 1,024 bytes give no safe command budget. Temporary production scripts add file cleanup and quoting work. Requiring a title on resume incorrectly rejects working manual clients. A hook-free printed fallback loses per-session configuration when it creates a link.

## Risks and Mitigations

A slow shell can attach near timeout. Guard cleanup by ID and live attachment count and inspect again on retry. Preserve a client's selected window after initial verification. A startup tab can remain beside a recovered one, so diagnose the agent's live client before using title information. Never close whole Terminal windows during recovery.

## Conclusion

Terminal receives a short exact attachment command. The coordinator verifies each new tab, preserves working views across recovery and leaves running agents in place when a view fails.

## Review Dispositions

This revises the selected plan `6732f0db55d72bde36c3c47a3e15801e1a13a7f2`. All 16 changes from ballot commit `f76e6a6318337655e3629817ba2a97c19f08c4e8` are incorporated within the four-file map.

### Reviews

- **Claude** `fdd5c6fdebb3626f07bbd1c1830cbda4b592e96c` — Incorporated C1 in steps 2–4 and test 2. A live verified link survives without a title match. Incorporated the slow-shell and macOS checks in tests 3 and 5. The applicable A1–A5 and L1–L3 concerns are covered by the configured fallback, inspection failure handling, reused-link lifetime, guarded cleanup, Vitest defaults, authority checks and unchanged-input test. Existing reporting suffices without additional CLI result fields.
- **Codex** `5ca5a39a54f84ea86fecbfb0dda01cf2a504f3ea` — Incorporated the surviving-client finding in step 2 and test 2, and the recommended slow-shell check in test 3. Steps 1–5 also cover the cross-plan concerns about partial creation, late clients, exact targets, bounded probes, host UI isolation, fallback settings and authority. Test 1 grows the actual hooks without normalization. The map contains only the four intended paths.
- **Antigravity** `a3bc534f4d598fe7dc24118a52e9070f11a2834a` — Incorporated finding 1 in step 2 and test 2, finding 2 in test 3 and finding 3 in steps 2–4 and test 2. Adopted the default UI guards, separate creation and selection, elapsed and attempt limits, authority checks and ID-based cleanup. Test 1 needs no production override. The manual case reuses the real PTY fixture.

### Required changes

| Change ID | Incorporated in the revision |
| --- | --- |
| [ballot:antigravity#1] | Steps 2 and 4 and test 2 separate live-link recovery from strict verification of new tabs. Titles only affect diagnostics. |
| [ballot:antigravity#2] | Steps 1 and 3 specify all three Vitest defaults and exact primary lookup and creation. Tests 2 and 4 cover isolation. |
| [ballot:antigravity#3] | Test 3 sends literal input and Enter before shell startup for real issue and manual sessions. |
| [ballot:claude#1] | Steps 2–4 skip existing clients in the opening pass and check the returned TTY, link, ID and initial window for new tabs. |
| [ballot:claude#2] | Test 2 preserves the renamed client on control while recovering the titled shell without a client. |
| [ballot:claude#3] | Step 2 and test 2 stop recovery on a nonzero client listing without touching working views. |
| [ballot:claude#4] | Steps 2 and 3 verify group membership on client and session inspection and require an exact primary before creation. |
| [ballot:claude#5] | Test 3 types the unmodified extracted input into a delayed shell's PTY. |
| [ballot:claude#6] | Test 3 covers real grouped manual launch and reattachment with the same servers. |
| [ballot:claude#7] | Step 1 and tests 1 and 4 disable the default opener and allow explicit injection. |
| [ballot:claude#8] | Test 5 checks immediate TTY return and compares several real Terminal tabs with tmux before release. |
| [ballot:codex#1] | Step 2 and test 2 remove the title requirement, suppress stale warnings and preserve the owner's window. |
| [ballot:codex#2] | Steps 2–3 and test 2 check primary, group and link identity during repair and opening, protecting unrelated sessions. |
| [ballot:codex#3] | Steps 2, 4 and 5 and test 2 bound initial and stalled inspection, name failures and preserve working clients. |
| [ballot:codex#4] | Step 1 and test 4 keep macOS UI defaults inactive in Vitest. |
| [ballot:codex#5] | Tests 1 and 3 verify unchanged input and correlate the outer TTY with real issue and manual clients during launch and recovery. |
