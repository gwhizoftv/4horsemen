# Issue 290 Plan: Fix truncated tmux attach commands in macOS Terminal after #289

## Exact File List to be changed or deleted

- `src/tmux.ts` — Separate tmux linked-session creation and configuration from the macOS Terminal `do script` startup command; return opened tab TTYs from Terminal AppleScript; verify new attachments against `tmux list-clients` with a bounded wait; enable `destroy-unattached` on new links only after attachment succeeds; clean up newly created unused links on failure; check live tmux clients (not title matching alone) on resume/recovery and in `agentPlacementDiagnostics`; guard default Darwin Terminal opener/closer/probe under Vitest.
- `src/cli.ts` — Update `reportOwnerAgentClients` to report partial attachment success alongside per-agent attachment failures and manual fallback commands.
- `src/runLoop.ts` — Pass `assertCurrent` authority fencing into `openOwnerAgentClients` during `restoreTerminals` and log partial attachment success alongside per-agent failure details and manual fallback commands.
- `test/tmux.test.ts` — Update unit and isolated-tmux tests for the short `attach-session` command, TTY-returning `OwnerTerminalOpener`, and client-backed recovery; add focused regression tests for `do script` hook-payload independence, bounded TTY verification and unused-link cleanup, real slow-starting PTY Terminal-boundary launches (issue and manual sessions), and titled-tab-without-client failure detection and recovery.
- `test/runLoop.test.ts` — Update mocked opener/client fixtures in existing terminal-restore tests and add focused coverage for titled-tab-without-client recovery and partial attachment failure reporting in `restoreTerminals`.
- `test/cli.test.ts` — Add a focused case verifying `coord manual` surfaces partial attachment success together with per-agent missing-attachment details and manual attach commands via `reportOwnerAgentClients`.

No files are deleted.

## Exact file list to be created

None. All production edits belong in existing modules (`src/tmux.ts`, `src/cli.ts`, `src/runLoop.ts`) and all regression coverage joins existing test suites (`test/tmux.test.ts`, `test/runLoop.test.ts`, `test/cli.test.ts`).

## Reuse and Scope

### Existing code reused

- **`src/tmux.ts` configuration helpers**: Reuse `sessionScrollOptions`, `windowScrollOptions`, `clientWheelOptions`, `sessionClipboardSyncOptions`, `configureSessionOptions`, `configureAntigravityWheel`, `configureServerCopyCommand`, `safeName`, `resolveTerminalProfile`, `ownerTerminalWindowTitle`, `ownerTerminalTitlesToClose`, `appleScriptString`, `runTmux`, and `TmuxRunner` (plus imported `shellQuote` from `src/agentHookSync.ts`).
- **Existing session/repair entry points**: Reuse `TmuxController.startSession`, `TmuxController.ensureSession`, `TmuxController.openOwnerAgentClients`, `TmuxController.agentAttachLaunches`, `TmuxController.agentPlacementDiagnostics`, `ownerTerminalOpenAppleScript`, and `openDarwinTerminalWindows`.
- **Existing CLI and run-loop callers**: Reuse `defaultStartEffects`, `defaultManualUi`, `reportOwnerAgentClients` in `src/cli.ts`, and `CoordinatorRunLoop.restoreTerminals` in `src/runLoop.ts`.
- **Existing test suites and harnesses**: Reuse the unit fixtures and real isolated-tmux (`tmux -L <socket> -f /dev/null`) harness in `test/tmux.test.ts`, the `fixture()` / `CoordinatorRunLoop` tests in `test/runLoop.test.ts`, and the `manualUi` / `runCli` fixture in `test/cli.test.ts`.

### Scope boundaries and detailed design

All edits stay strictly within the 6 files listed in `## Exact File List to be changed or deleted` above. No new dependencies, no new files, no changes to product `githooks/`, and no `package.json` version bump.

1. **Short Terminal startup command vs. standalone manual fallback (`src/tmux.ts`)**
   - Add `export const agentClientSessionName = (session: string, agentId: string): string => \`${session}-${safeName(agentId)}\`;`.
   - Change `agentClientAttachCommand(session: string, agentId: string): string` to return ONLY the short attach command:
     ```ts
     `tmux attach-session -t ${shellQuote(`=${agentClientSessionName(session, agentId)}`)}`
     ```
     Its length depends solely on the session and agent names (~42 bytes for `coord-287-claude`) and never embeds clipboard hooks, scroll options, wheel options, or semicolons.
   - Add `export const agentClientManualAttachCommand(session: string, agentId: string): string` returning a short, hook-free, self-contained fallback command:
     ```ts
     [
       `tmux new-session -A -s ${shellQuote(client)} -t ${shellQuote(`=${session}`)}`,
       `select-window -t ${shellQuote(`=${client}:${window}`)}`,
       `set-option -t ${shellQuote(`=${client}:`)} destroy-unattached on`
     ].join(" ';' ")
     ```
     Use `agentClientAttachCommand` for `OwnerTerminalLaunch.command` (passed to Terminal.app `do script`) and use `agentClientManualAttachCommand` for the `commands` list returned when `status` is `"unsupported"` or `"failed"`, because on unsupported platforms or after cleaning up a newly created unused linked session on failure, the linked session does not exist and a bare `tmux attach-session` would fail if pasted by the owner.

2. **Shared linked-session configuration helpers (`src/tmux.ts`)**
   - On `TmuxController`, add:
     - `protected clipboardSyncOptions(session: string, primary = session): string[][]` delegating to `sessionClipboardSyncOptions(session, primary)`. (Provides a clean seam for tests to enlarge the clipboard hook payload delivered to tmux and prove `do script` is byte-for-byte unchanged, without adding speculative public config parameters.)
     - `protected linkedSessionOptions(primary: string, client: string, agentId: string): string[][]` returning `[...sessionScrollOptions(client), ...clientWheelOptions(client, agentId), ...this.clipboardSyncOptions(client, primary)]`.
   - Update `startSession` to use `this.clipboardSyncOptions(session)`.
   - Update `ensureSession` to use `this.clipboardSyncOptions(session)` for the primary session and `this.linkedSessionOptions(session, client, agent.id)` for every surviving linked session `client` (still without calling `select-window`, so any window the owner selected in a healthy client is preserved).
   - Add `private async prepareLinkedClient(session: string, agent: AgentConfig): Promise<{ clientSession: string; expectedWindow: string; createdNewLink: boolean }>`:
     - Verify the primary session exists (`has-session -t =${session}`) so `new-session -t` cannot silently create an unlinked group if primary is missing.
     - Check `has-session -t =${client}`:
       - If missing (`exitCode !== 0`), create the linked session detached and disable `destroy-unattached` atomically so even a global `destroy-unattached on` in `~/.tmux.conf` cannot reap it before Terminal attaches:
         `["new-session", "-d", "-s", client, "-t", \`=${session}\`, ";", "set-option", "-t", \`=${client}:\`, "destroy-unattached", "off"]`
         Set `createdNewLink = true`.
       - Otherwise reuse the existing link (`createdNewLink = false`).
     - Configure the new view directly via `this.configureSessionOptions(client, ...)` (which invokes `this.runner` with tmux argv arguments, bypassing any shell or PTY buffer):
       - `["select-window", "-t", \`=${client}:${window}\`]`
       - `...windowScrollOptions(\`=${client}:${window}\`, agent.id)` (idempotent on the shared window; guarantees `@coord-copy-to-clipboard 1` is set before the clipboard sync condition evaluates even if `openOwnerAgentClients` is called without a preceding `ensureSession`)
       - `...this.linkedSessionOptions(session, client, agent.id)` (scroll settings, Antigravity wheel `key-table`, and clipboard sync hooks + initial `if-shell` evaluation).
     - If configuration fails and `createdNewLink` is true, immediately kill `=${client}` (`kill-session -t =${client}`) before reporting failure so no unused link leaks and the primary session / running agent panes remain intact.

3. **Terminal AppleScript TTY return and Vitest side-effect guard (`src/tmux.ts`)**
   - Update `ownerTerminalOpenAppleScript(launch)` to append `return tty of newTab as text` before `end tell`, keeping the `do script`, `custom title`, and `try` around `current settings` intact.
   - Define:
     ```ts
     export type OwnerTerminalOpenedTab = {
       agentId: string;
       windowTitle: string;
       tty: string | null;
       error?: string;
     };
     export type OwnerTerminalOpener = (
       launches: readonly OwnerTerminalLaunch[]
     ) => Promise<readonly OwnerTerminalOpenedTab[]>;
     ```
   - Update `openDarwinTerminalWindows` to run `osascript` per launch, capture `stdout.trim()` as `tty`, and return `{ agentId, windowTitle, tty, error? }` for every launch (recording per-tab errors for non-zero exit or empty TTY so one tab's `osascript` error does not prevent opening or verifying sibling tabs).
   - Guard all three Darwin Terminal defaults consistently under Vitest (matching `src/detachIssue.ts`): `defaultOwnerTerminalOpener()`, `defaultOwnerTerminalCloser()`, and `defaultOwnerTerminalTitleProbe()` return `null` when `process.env.VITEST !== undefined`, and return the Darwin implementations on `platform() === "darwin"` otherwise. This ensures removing title-only suppression in `openOwnerAgentClients` can never spawn real macOS Terminal.app windows from Vitest runs.

4. **Client inspection, bounded TTY verification, post-attach `destroy-unattached`, failure cleanup, and recovery (`src/tmux.ts`)**
   - Define `export type TmuxClientInfo = { tty: string; sessionName: string; windowName: string; sessionGroup?: string }` and add `private async listClients(): Promise<TmuxClientInfo[] | null>` running `["list-clients", "-F", "#{client_tty}\t#{session_name}\t#{window_name}\t#{session_group}"]`. Return `null` on non-zero exit; parse 3- or 4-column lines otherwise.
   - Define a helper `clientMatchesSession(client: TmuxClientInfo, clientSession: string, primarySession: string): boolean` requiring `client.sessionName === clientSession && (client.sessionGroup === undefined || client.sessionGroup === primarySession)`.
   - Define:
     ```ts
     export const OWNER_ATTACH_TIMEOUT_MS = 5_000;
     export const OWNER_ATTACH_POLL_MS = 100;
     export type OwnerClientAttachFailure = {
       agentId: string;
       reason: string;
       tty?: string | null;
       command: string;
     };
     ```
     Extend the `"failed"` branch of `OpenOwnerAgentClientsResult` with optional `openedCount?: number` and `failedAgents?: readonly OwnerClientAttachFailure[]` (backwards-compatible with all existing callers).
   - Update `openOwnerAgentClients(key, agents, options?: { onlyMissing?: boolean; assertAuthority?: () => void; attachTimeoutMs?: number; attachPollMs?: number })`:
     1. Build `launches = this.agentAttachLaunches(key, agents)` and `manualCommands = launches.map((l) => agentClientManualAttachCommand(session, l.agentId))`.
     2. If `this.ownerTerminalOpener === null`, return `{ status: "unsupported", commands: manualCommands }`.
     3. If `options.onlyMissing === true`:
        - Query `const liveClients = (await this.listClients()) ?? [];` and call `options.assertAuthority?.()`.
        - Filter `toOpen` to agents that do **not** have any live client matching `clientMatchesSession(c, clientSession, session)`.
        - Title matching alone (`titleProbe`) is **never** used to suppress opening, so a broken titled tab with no tmux client is always recovered. Conversely, any agent with a live client on its linked session is preserved untouched (including whatever window the owner has since selected).
        - If `toOpen.length === 0`, return `{ status: "already-open", count: launches.length }`.
     4. If `toOpen.length === 0`, return `{ status: "opened", count: 0 }`.
     5. Prepare linked sessions for each launch in `toOpen` via `prepareLinkedClient`, collecting `prepared` launches and per-agent `failedAgents`. Wrap opening and polling in `try/catch` so an unexpected opener exception or `assertAuthority` error cleans up every newly created unused link before returning `"failed"` or rethrowing `StateConflictError`.
     6. Call `this.ownerTerminalOpener(prepared.map((p) => p.launch))` (when `prepared.length > 0`).
     7. Partition opened tabs into immediate failures (missing tab record, `tab.error`, or blank `tab.tty`) and `pending` verifications (non-empty `tty`). Clean up newly created unused links for immediate failures.
     8. Run a bounded verification loop over `pending`:
        - Poll `this.listClients()` up to `maxAttempts = Math.max(1, Math.ceil(timeoutMs / pollMs))` iterations and `Date.now() - startedAt < timeoutMs`, sleeping `pollMs` via `this.sleep` between polls (so tests with `noopSleep` complete in milliseconds without wall-clock spinning).
        - For each pending agent, check whether a client has `c.tty === item.tty`:
          - Record `item.lastSeen = matched` for accurate failure diagnostics.
          - When `clientMatchesSession(matched, item.clientSession, session) && matched.windowName === item.expectedWindow`:
            - If `item.createdNewLink`, run `set-option -t =${item.clientSession}: destroy-unattached on`. If that command fails, record a failure for the agent; otherwise increment `openedCount`.
            - If `!item.createdNewLink`, increment `openedCount`.
            - Remove the agent from `pending`.
        - Exit the loop immediately once `pending.size === 0`.
     9. After the loop, for any remaining unverified agents in `pending`:
        - Fetch a final `listClients()` snapshot.
        - Record a specific per-agent failure reason in `failedAgents` (did not attach, wrong session, unlinked session, or wrong initial window) with its manual attach command.
        - If `item.createdNewLink` and NO live client is attached to `item.clientSession` (`!finalClients.some((c) => c.sessionName === item.clientSession)`), kill `=${item.clientSession}` (`kill-session -t =${item.clientSession}`). Never kill pre-existing reused links, never kill a link with an attached client, and never touch the primary session or running agent panes.
     10. If `failedAgents.length > 0`, return `{ status: "failed", error: formatFailureSummary(failedAgents), commands: failedAgents.map((f) => f.command), openedCount, failedAgents }`. Otherwise return `{ status: "opened", count: openedCount }`.

5. **Read-only startup diagnostics (`src/tmux.ts`)**
   - In `agentPlacementDiagnostics`, when `this.titleProbe !== null`, also query `const clients = await this.listClients()` (read-only).
   - For each agent:
     - If the Terminal title is absent and no live client matches `clientMatchesSession`, keep the existing `[WARN] <agent>: no Terminal window titled ...; run coord attach ... to reopen it.` line.
     - If the Terminal title IS present, `clients !== null`, and no live client matches `clientMatchesSession`, emit `[WARN] <agent>: Terminal window titled <title> has no attached tmux client (<clientSession>); run coord attach<key> to reopen it.`.

6. **Caller reporting (`src/cli.ts`, `src/runLoop.ts`)**
   - In `src/cli.ts` (`reportOwnerAgentClients`) and `src/runLoop.ts` (`restoreTerminals`):
     - When `result.status === "failed"` and `(result.openedCount ?? 0) > 0`, log `Opened ${result.openedCount} Terminal window(s), one per agent tmux client.` before logging the failure summary and manual attach commands for the unattached agents.
     - In `src/runLoop.ts` (`restoreTerminals`), pass `{ onlyMissing: true, assertAuthority: assertCurrent }` to `openOwnerAgentClients`.

## Tests

Focused tests that fail before the change and pass after it, all joining existing test files:

1. **`test/tmux.test.ts` (unit tests)**
   - **Short `do script` input independent of clipboard hook payload**: Update the launch-command and AppleScript tests and add a dedicated test inspecting the actual `do script "..."` argument in `ownerTerminalOpenAppleScript(launch)` for issue and manual sessions. Enlarge both the clipboard hook payload (by overriding `clipboardSyncOptions` on a `TmuxController` subclass to add >4 KB of hook payload) and `clipboardCommand` (>4 KB), run `openOwnerAgentClients`, and assert that `this.runner` receives the enlarged hooks directly as tmux args while the `do script` startup command is byte-for-byte unchanged and short.
   - **Bounded TTY verification, `destroy-unattached` timing, per-agent reporting, and unused-link cleanup**: Test (a) happy path verifies `destroy-unattached off` at creation, `select-window` + shared `linkedSessionOptions` before open, bounded poll waiting across ticks until TTY attaches to expected session and window, and `destroy-unattached on` only after verified attach; (b) partial and full failures (osascript error, missing TTY, timeout, wrong session, wrong initial window, unlinked session) report failed agents by name, return manual attach commands for failed agents only, kill newly created unused links, preserve pre-existing reused links and healthy clients, and never kill the primary session.
   - **Titled tab without tmux client (unit)**: Update the `onlyMissing` and `agentPlacementDiagnostics` tests so `titleProbe` reports a matching title while `list-clients` has no client for that agent; verify `agentPlacementDiagnostics` warns about the unattached titled tab (using only read-only `display-message`/`list-clients` commands) and `openOwnerAgentClients(..., { onlyMissing: true })` recovers that agent while preserving healthy clients even when switched to another window (e.g., `control`).

2. **`test/tmux.test.ts` (real isolated-tmux integration tests under `describe.skipIf(!tmuxInstalled)`)**
   - **Real Terminal launch boundary with slow-starting PTY shell (issue and manual sessions)**: Using an isolated tmux server (`-L <socket> -f /dev/null`) and a PTY host running `sh -c 'sleep 0.3; exec /bin/sh'` (reproducing the macOS 1,024-byte canonical-mode PTY truncation before shell startup completes), inject an `OwnerTerminalOpener` that generates `ownerTerminalOpenAppleScript(launch)`, extracts the exact `do script` command, feeds it into the slow-starting PTY before shell init finishes, and returns the PTY's real `#{pane_tty}`. Verify initial launch, reattachment, and manual sessions (`coord-manual-<group>`) attach real tmux clients showing each agent's own window with preserved titles/profiles, independent window selection, scrolling (`mouse=1`, `history-limit=50000`, `pane-scrollbars` where supported), Antigravity wheel translation on alternate screen, #289 clipboard behavior across window switches, and `destroy-unattached on` cleanup on client disconnect while keeping the primary session intact.
   - **Update existing 7-agent clipboard/wheel/scrollback isolated-tmux test**: Drive Muse's fresh launch through `controller.openOwnerAgentClients` with the PTY opener so all 7 agents' #289 drag/control/wheel/scrollback invariants are verified end-to-end via coordinator-configured linked sessions.
   - **Real tmux titled-tab-without-client failure detection and recovery**: Simulate an initial launch where one agent's Terminal tab opens with the expected title and PTY but never attaches (leaving no tmux client) while a sibling agent attaches normally. Verify `openOwnerAgentClients` reports the missing agent by name, cleans up its newly created unused linked session, keeps the primary session and both agents' `#{pane_pid}` untouched, and `agentPlacementDiagnostics` warns despite the matching title. Then switch the healthy client to `control`, run `ensureSession` + `openOwnerAgentClients(..., { onlyMissing: true })` with `titleProbe` still reporting both titles, and verify ONLY the missing agent is opened and attached (no duplicate view, healthy client remains on `control`, neither `#{pane_pid}` changed, and a subsequent `onlyMissing` call returns `already-open`).

3. **`test/runLoop.test.ts`**
   - Update existing `restoreTerminals` / `initializeEffects` tests (`lines ~543, 582-603, 2494-2514`) to return opened tab TTYs and reply to `list-clients` for healthy clients, and add a focused assertion that `restoreTerminals` recovers a titled tab with no tmux client and logs partial attachment failures by agent name.

4. **`test/cli.test.ts`**
   - Add a focused test verifying `coord manual` logs both the opened count and per-agent missing-attachment error + manual attach command when `manualUi` returns a partial failure.

### Verification commands

- Focused tests during development:
  - `pnpm vitest run test/tmux.test.ts test/runLoop.test.ts`
  - `pnpm vitest run --config vitest.system.config.ts test/cli.test.ts`
- Product pre-commit hook owns `pnpm check:fast` (`pnpm lint && pnpm typecheck && pnpm test:fast && pnpm test:system`), and the coordinator owns final checks (`pnpm check`).

## Alternatives Rejected

1. **Shortening or compressing the inline hook command / adding a shell startup delay**: Rejected per issue #290. Any inline configuration or fixed sleep keeps attachment fragile to shell startup timing, `.zshrc` complexity, and PTY canonical buffer size (the observed 1,024-byte limit is not a safe budget).
2. **Writing a per-launch temporary shell script file on disk for `do script` to execute**: Rejected as unnecessary file/cleanup complexity and permissions surface when `TmuxController` already has `this.runner` to configure tmux sessions directly via argv (the same mechanism `ensureSession` already uses for repair).
3. **Setting `destroy-unattached on` during `new-session -d` before Terminal starts**: Rejected because empirically verified tmux 3.7b immediately destroys a detached session when `destroy-unattached on` is set, and a global `destroy-unattached on` in `~/.tmux.conf` would race Terminal startup unless `destroy-unattached off` is held until attachment is verified.
4. **Closing broken titled Terminal windows automatically before recovery**: Rejected because `ownerTerminalCloseAppleScript` closes entire Terminal windows containing a matching title, which could destroy unrelated tabs or shell diagnostics the owner is inspecting. Opening a verified view for unattached agents recovers cleanly without destroying user tabs, and `detachIssue` still closes all matching windows on teardown.
5. **Requiring both matching Terminal title AND live tmux client to treat a client as healthy on resume**: Rejected because an owner who attached from another terminal or renamed a tab already has a working client on the linked session; gating `onlyMissing` on live tmux clients avoids duplicating working views while guaranteeing a titled tab with no tmux client never suppresses recovery.

## Risks and Mitigations

- **Risk: Vitest runs on macOS accidentally spawning real Terminal.app windows once `titleProbe` no longer suppresses `onlyMissing`**.
  *Mitigation*: Guard `defaultOwnerTerminalOpener()`, `defaultOwnerTerminalCloser()`, and `defaultOwnerTerminalTitleProbe()` with `process.env.VITEST !== undefined ? null : ...` (matching `src/detachIssue.ts`), so tests only invoke Terminal actions when explicitly injected.
- **Risk: Bounded wait loop busy-spinning for 5 real seconds in unit tests using `noopSleep`**.
  *Mitigation*: Cap polling by both `maxAttempts = Math.max(1, Math.ceil(timeoutMs / pollMs))` and elapsed wall clock (`Date.now() - startedAt >= timeoutMs`), so failure tests with `noopSleep` finish in milliseconds while real runs wait up to the configured timeout.
- **Risk: Killing a pre-existing or newly attached linked session on timeout/failure**.
  *Mitigation*: Track `createdNewLink` per agent and perform a final `listClients()` check before calling `kill-session -t =${client}`; only newly created links with zero attached clients are removed, and the primary session is never killed.
- **Risk: `tmux` target ambiguity (`=session` vs `=session:` vs `=client:window`) or global `destroy-unattached on` in `~/.tmux.conf`**.
  *Mitigation*: Use exact target syntax verified on tmux 3.7b (`-t =${session}` for `has-session`/`new-session -t`/`attach-session`/`kill-session`, `-t =${client}:` for session `set-option`/`set-hook`, `-t =${client}:${window}` for `select-window`/window options), chain `destroy-unattached off` on creation, and cover all interactions in real isolated-tmux tests.
- **Risk: Manual fallback commands failing when `status` is `"unsupported"` or `"failed"` after unused-link cleanup**.
  *Mitigation*: Return `agentClientManualAttachCommand` (`new-session -A` + `select-window` + `destroy-unattached on`, hook-free) in `result.commands` for manual fallback, while keeping `OwnerTerminalLaunch.command` (`do script`) as the minimal `tmux attach-session -t '=${client}'`.

## Conclusion

Moving linked-session creation, window selection, scroll settings, Antigravity wheel setup, and #289 clipboard hooks into `TmuxController` via `this.runner` reduces macOS Terminal's `do script` input to a constant-size `tmux attach-session -t '=<client>'` command that cannot truncate under slow login-shell startup. Returning each new tab's TTY from AppleScript, verifying attachment against `tmux list-clients` with a bounded wait, enabling `destroy-unattached` only after attachment, cleaning up unused new links on failure, and basing resume recovery on live tmux clients rather than titles alone closes both the root cause and the silent-failure recovery gap across issue and manual sessions with minimal, well-tested changes.
