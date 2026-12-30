# Issue 377 — Return the local shell after browser handoff

## Exact File List to be changed or deleted

- `src/cli.ts` — carry viewer confirmation and a same-run completion predicate into the hosted run decision and print the handoff message.
- `src/runLoop.ts` — return the result of restoring owner views.
- `src/coordinatorRunner.ts` — buffer output through restoration and route completion conflicts to teardown before deciding handoff or attach.
- `test/cli.test.ts` — exercise default startup, pending hooks and handoff without a console adapter.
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

   Extend this optional argument to pair the message callback with a saved-completion predicate. Only the local interactive xterm path supplies it. Use the following order inside the existing descriptor lifetime.

   - Before the first drain initialize a mutable buffering flag from the presence of either attach or the handoff option. Use it in `readRemaining` even without a pane or console adapter. Keep the existing bounded tail, decoder and rotation offsets. Restore once with both descriptors pinned.
   - In the restore catch, drain first and preserve final-result handling for an exited or replaced runner. For the live selected runner, suppress only terminal recovery's completion `StateConflictError` corroborated by saved completion. Check the linked log and captured token and use the CLI's `currentState()` identity guard to read completed state independently of outstanding hooks. Preserve unrelated errors, including active roster conflicts. Never infer success from replacement state.
   - After successful restoration or a suppressed conflict, check liveness and drain again after the await. Recheck linkage, trailer, token and saved completion before evaluating the message or invoking fallback. On completion bypass both callbacks and the attached still-running return, even with hooks pending. Flush retained text once with the trailer stripped, disable buffering and use the existing final wait, drain and exit-code logic. An exited run retains final diagnostics without a live hint. Leave the shared `completing()` predicate unchanged for other callers.
   - For a current live run print only the confirmed handoff line after startup diagnostics and return through normal cleanup. On unconfirmed opening with no attach callback, flush and disable buffering as above and enter ordinary streaming with signal forwarding. Use the mutable mode for final tail printing and crash formatting to prevent duplicate output.

5. In both docs explain when the shell returns, where controls and reports appear, how to detach or reopen, and the fallback and redirected exceptions.

## Tests

- **Fresh start.** In `test/cli.test.ts` run numeric start with `setup`, `successfulStartGit` and a stubbed terminal backend. Omit both `startEffects` and `makeRunLoop` because injecting even the latter bypasses `defaultStartEffects`. Stub `BareMirror.prototype.initialize`, session operations and `openOwnerAgentClients` returning `{ status: "opened", count: 1, viewer: "xterm" }`. Emit a confirmLaunch warning and simulate host claim and log creation. Assert one open, warning before browser and attach/detach hints, exit 0 with live owner, no controls or followConsole. Restore spies and release claims. Losing the optional result anywhere through startIssue must fail this case.
- **Continuation.** In `test/cli.test.ts` adapt the “joins a start without touching its clones” setup with `setup`, `successfulStartGit`, `fakeLoop`, injected terminal streams, backend spies, `claimRunner` and `openRunnerLog`. Use local calls without remoteReply. Parameterize stopped run, resume --run and live numeric rejoin. Exercise configured, saved and explicit xterm selection, including a reused viewer. Assert restoration exactly once where needed, no duplicate host or console attach, warning before hints, zero return with owner live and no replay of controls. Release claims and restore environment in cleanup.
- Use the same fixture for failed and unsupported opening, none/terminal overrides and each redirected stream. Verify fallback attaches once with the selected pane, while redirected runs drain a known log and return its nonzero result without attaching. Simulate consoleExit before claim and assert the diagnostic and failure with no success hint.
- **No console.** In the same CLI fixture omit followConsole and seed the log with controls before restoration. Confirmed reuse must return 0 without replay. On unsupported opening verify that the initial text and a later line each appear once and the recorded nonzero code propagates.
- **Pending hooks.** Parameterize a live xterm rejoin that saves same-issue completion with an outstanding post-completion hook during restore. Once return confirmed xterm and once throw the recovery completion conflict. Keep the claim live until a later teardown log and exit 7. Both must show teardown and return 7 without browser hints or console attachment. Include a live unrelated-error assertion to guard against swallowing failures.
- Extend existing CLI log replacement and teardown coverage with exit during restore with a nonzero trailer, and completed-but-joined teardown. Assert final output and code from the selected run, no attach or browser success hint and no successor output.
- In `test/runLoop.runner.test.ts` extend the existing skipOwnerViews and ownerViews cases to check null, confirmed viewer and actual result statuses in place of the undefined expectation. Keep existing warning assertions.
- During implementation run `pnpm test:system test/cli.test.ts` and `pnpm test:fast test/runLoop.runner.test.ts` in full. No new repos, real browser or tmux server needed.

## Alternatives Rejected

Returning on xterm configuration alone strands owners on headless hosts. Streaming a successful interactive launch keeps the shell occupied and forwards interrupts. Moving live restoration ahead of opening the logs risks reading a successor's output. A no-op attach still prints the old tail and rejoin hint.

## Risks and Mitigations

Keep both log descriptors pinned before asynchronous restore. For the optional handoff path, check the selected runner's liveness, drain again after awaiting it, and check the exit trailer, linked file, current token and completion before allowing either handoff or fallback attach. If completion begins during restore, skip attachment and drain through teardown even when restoration throws. Preserve live unrelated restoration errors. Use the existing exit trailer, pane diagnostics and finally cleanup for ended runs. Keep ordinary follower behavior unchanged when the callback is absent. This narrow change to the follower avoids duplicating log ownership and race handling in the CLI.

## Conclusion

A confirmed local browser and live coordinator free the launching shell. Startup failures remain visible, and owners retain console access when the browser cannot connect.

## Review Dispositions

All changes below are incorporated into the existing seven-file map. The selected plan is `b5ac31e8b8164c86443f6cec4dc7d9ca9702b866`. The ballots are bound at `8dd0c727eb7391d2a785bb125a38752cf85ac40e`.

- [ballot:codex#1] [ballot:claude#2] [ballot:claude#3] [ballot:grok#1] [ballot:grok#2] [ballot:antigravity#1] [ballot:muse#1] — Incorporated in step 4 and Pending hooks. Saved completion takes precedence on both restore outcomes and routes to the selected final result.
- [ballot:codex#2] [ballot:claude#4] [ballot:antigravity#3] — Incorporated in step 4 and No console. Independent buffering permits handoff even without an attach adapter and preserves streaming on failure.
- [ballot:codex#3] [ballot:claude#1] [ballot:grok#3] [ballot:antigravity#2] [ballot:muse#2] — Incorporated in Fresh start. The real default effects supply the optional result.

Review findings for the selected plan are resolved as follows.

- Codex `d853facd0fadc68fcc57957cc097de80f7fe88ad` — Incorporated the pending-hook boundary in both restoration outcomes. The existing log replacement, fallback and separate test configurations retain the safeguards discussed for other plans.
- Claude `d14e412f41fead8fa4ab84feda1979475830f021` — Incorporated C1 in Fresh start by stubbing the mirror and terminal below the default effects.
- Muse `e3b7de9f42b72e4a0e76846cea0180edb0595d7a` — Incorporated finding 3 in step 4's restore catch and drain branch, exercised with the completion conflict.
- Antigravity `5e00fc396b2b6614b603ae69ca6b40520685f0ee` — Incorporated findings 1 and 3 in step 4, No console and Pending hooks. Finding 2 is covered by Fresh start.
- Grok `a633d61bc218a4054f554925b1c6005209052aef` — No objection to this plan. Retained the pinned-log ordering and fallback checks in step 4 and the continuation tests.
