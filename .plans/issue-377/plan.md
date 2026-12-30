# Issue 377 — Return the local shell after browser handoff

## Exact File List to be changed or deleted

- `src/cli.ts` — carry viewer confirmation into the hosted run decision and print the handoff message.
- `src/runLoop.ts` — return the result of restoring owner views.
- `src/coordinatorRunner.ts` — let the caller finish a live browser handoff between restoration and console attachment.
- `test/cli.test.ts` — cover local hosted runs and races.
- `test/runLoop.runner.test.ts` — verify restoration results alongside existing diagnostics.
- `docs/coord-driver.md` — update Browser views and attention and Foreground interactive controls.
- `docs/setup-workspace.md` — update Browser terminals.

No deletions.

## Exact file list to be created

None. Existing modules and fixtures cover all required behavior.

## Reuse and Scope

1. In `defaultStartEffects`, save the single `openOwnerAgentClients` result, keep `reportOwnerAgentClients`, `confirmLaunch`, rollback and cleanup in their current order, and return the result alongside cleanup. Make it optional on the injected start effects contract and corresponding local effects type. Pass it through `startIssue` to `runIssue` with the fresh numeric launch's loop. Headless or omitted results give no confirmation. Leave standalone start unchanged.
2. Return `OpenOwnerAgentClientsResult | null` from async `CoordinatorRunLoop.restoreTerminals` after existing authority checks, warnings and logging, with null for skipped views or no terminal. Allow void from existing injected `CliRunLoop` fakes. Return that value from `attachIssue`, discarding it explicitly for void interactive callbacks. Capture it in a per-run variable in the existing async restore closure. Keep stopped-run restoration before hosting and live local restoration inside `followRunner`.
3. Reuse the settings from `issueTerminalWorkspace(paths, ownerUi)` used to create the backend. Respect the saved start settings, workspace defaults at start and supported CLI overrides. Keep the existing resume flag surface. Preserve foreground/handover, remote reply, preflight, claim polling, immediate pane diagnostics, timeout and claim release. Only consider browser handoff after the local hosted owner is known, with both streams TTY and effective kind xterm. For an already completed joined xterm run pass undefined attach and stream teardown. Leave completed recovery without a runner unchanged.
4. Give `followRunner` an optional callback returning a handoff message or undefined. Supply it only for active interactive local xterm candidates. Evaluate it after restore and its log drain, before attach. It supplies a message only for status opened with viewer xterm, including reuse regardless of count. On success print one line naming the browser Coord tab, `coord detach N` and `coord attach N`, then return 0 through normal cleanup. Keep the existing guarded `followConsole` callback available for failed, unsupported, missing or unconfirmed results. Keep terminal and none modes on their existing attach path. Redirected streams retain plain output, signal forwarding and exit propagation.
5. In both docs explain when the shell returns, where controls and reports appear, how to detach or reopen, and the fallback and redirected exceptions.

## Tests

- In `test/cli.test.ts` adapt the “joins a start without touching its clones” setup with `setup`, `successfulStartGit`, `fakeLoop`, injected terminal streams, backend spies, `claimRunner` and `openRunnerLog`. Use local calls without remoteReply. Parameterize fresh numeric start, stopped run, resume --run and live numeric rejoin. Exercise configured, saved and explicit xterm selection, including a reused viewer. Assert restoration exactly once where needed, no duplicate host or console attach, warning before hints, zero return with owner live and no replay of controls. Release claims and restore environment in cleanup.
- Use the same fixture for failed and unsupported opening, none/terminal overrides and each redirected stream. Verify fallback attaches once with the selected pane, while redirected runs drain a known log and return its nonzero result without attaching. Simulate consoleExit before claim and assert the diagnostic and failure with no success hint.
- Extend existing CLI log replacement and teardown coverage with completion during restore (including a restore conflict), exit during restore with a nonzero trailer, and completed-but-joined teardown. Assert final output and code from the selected run, no attach or browser success hint and no successor output.
- In `test/runLoop.runner.test.ts` extend the existing skipOwnerViews and ownerViews cases to check null, confirmed viewer and actual result statuses in place of the undefined expectation. Keep existing warning assertions.
- During implementation run `pnpm test:system test/cli.test.ts` and `pnpm test:fast test/runLoop.runner.test.ts` in full. No new repos, real browser or tmux server needed.

## Alternatives Rejected

Returning on xterm configuration alone strands owners on headless hosts. Streaming a successful interactive launch keeps the shell occupied and forwards interrupts. Moving live restoration ahead of opening the logs risks reading a successor's output. A no-op attach still prints the old tail and rejoin hint.

## Risks and Mitigations

Keep both log descriptors pinned before asynchronous restore. For the optional handoff path, check the selected runner's liveness, drain again after awaiting it, and check the exit trailer, linked file, current token and completion before allowing either handoff or fallback attach. If completion begins during restore, skip attachment and drain through teardown even when restoration throws. Preserve live unrelated restoration errors. Use the existing exit trailer, pane diagnostics and finally cleanup for ended runs. Keep ordinary follower behavior unchanged when the callback is absent. This narrow change to the follower avoids duplicating log ownership and race handling in the CLI.

## Conclusion

A confirmed local browser and live coordinator free the launching shell. Startup failures remain visible, and owners retain console access when the browser cannot connect.
