# Implementation Plan — Issue #394

Close agents, tmux sessions, and idle browser servers when a workflow run ends without completing normally, prevent overlapping runs on shared clones, detect paused runs whose work was merged by hand, and offer crash recovery on the next workspace command.

## Exact File List to be changed or deleted

1. `src/coordinatorRunner.ts`
   - Export read-only runner inspection helpers reusing the existing private `records(root, null)`, `liveRunner`, and `inspectRunner` functions:
     - `listLiveRunners(root: string): RunnerRecord[]`: returns all currently live owner runner records across every issue (and `"all"`) in `root`.
     - `observeLiveRunners(root: string): Promise<RunnerRecord[]>`: async non-blocking equivalent using `inspectRunner` so the browser daemon's poll loop never blocks on `spawnSync("ps")`.
     - `listDeadCoordinatorRunners(root: string): RunnerRecord[]`: returns owner `coordinator` runner records with `issue !== null` whose process is no longer live (`!liveRunner(row)`), **without deleting the record files** (so non-interactive commands mutate nothing; `publishClaim` still sweeps dead records when an explicit claim is acquired).

2. `src/prepareAgentBranch.ts`
   - Export `AbandonedCloneResult` and `returnAbandonedClonesToBase(input: { agents: readonly { id: string; root: string }[]; issue: number; branchTemplate: string; baseBranch: string; mutateClones?: boolean; log?: (message: string) => void }): AbandonedCloneResult[]` reusing `snapshotCloneReadiness`, `planManualClone`, `checkOutCloneBase`, `issueBranchFor`, `blockingDirtyPaths`, `git`, and `isGitWorktree`.
   - Exact per-clone behavior (never calls `git reset --hard` or `git clean -fd`):
     - Missing / non-worktree clone -> `{ action: "skipped-missing", head: "", dirtyPaths: [] }`.
     - When `mutateClones === false` (e.g., another live run owns the workspace): inspect read-only without switching any clone; report `already-base` if `head === baseBranch` (recording `dirtyPaths` if any), otherwise `left-off-base` with `head` and reason.
     - When `mutateClones !== false`:
       - If `head === baseBranch`: leave untouched (`action: "already-base"`, recording any `dirtyPaths` without discarding them).
       - If `head !== issueBranch` (another issue's branch, scratch branch, or detached `HEAD`): leave untouched (`action: "left-off-base"`, reporting `head` and reason so another run's branch is never clobbered).
       - If `head === issueBranch`:
         - If `dirtyLines.length > 0`: leave untouched (`action: "left-off-base"`, reporting dirty paths; never discard uncommitted work).
         - If clean: run `planManualClone` (`fetch: true`) to verify `HEAD` is pushed to `origin/<baseBranch>` or `origin/<issueBranch>` and local `baseBranch` has no unpushed commits. If safe, call `checkOutCloneBase` with `discardedPaths: []` (`action: "checked-out"`). If unpushed commits exist or origin cannot be verified, leave untouched (`action: "left-off-base"`, reporting the reason).

3. `src/githubIssue.ts`
   - Export two read-only, fail-open helpers reusing `githubRepositoryFromOrigin` and `CommandRunner`:
     - `fetchGitHubIssueState({ origin, issue, cwd, runner })`: runs `gh issue view <issue> --repo <repo> --json state,stateReason,closedAt,url`, validates with zod (`state` matching `"OPEN"` or `"CLOSED"`), and returns `{ state: "OPEN" | "CLOSED"; stateReason: string | null; closedAt: string | null } | null`. Returns `null` for non-GitHub origins, command failure, or missing/invalid `state`.
     - `fetchGitHubPrState({ url, cwd, runner })`: validates a `https://github.com/<owner>/<repo>/pull/<n>` URL, runs `gh pr view <url> --json state,mergedAt`, and returns `{ state: "OPEN" | "CLOSED" | "MERGED"; mergedAt: string | null } | null`. Returns `null` for non-PR URLs or errors.

4. `src/interactive.ts`
   - Extend `stop` reason union to `"quit" | "quit-detach" | "interrupt" | "terminate" | "eof" | "error"`.
   - Add `"quit"` to the local `mode` union (`"keys" | "line" | "menu" | "confirm" | "quit"`).
   - When `q` is pressed (while `mode !== "line"` and `mode !== "quit"`), enter `mode = "quit"` and draw prompt:
     `Close agent terminals too? [y/N] (Enter/n: keep agents, y: close agents, Esc: cancel) > `
   - Handle keys in `mode === "quit"`:
     - `y` / `Y` -> `stop("quit-detach")` (stop coordinator and close agents/tmux/page).
     - `n` / `N` / `\r` / `\n` -> `stop("quit")` (default: stop only coordinator, leave agents running).
     - `\x1b` -> cancel back to `mode = "keys"` without stopping.
     - Other non-control keys -> stay in `mode = "quit"` and redraw prompt.
   - Keep `\x03` (Ctrl-C), `\x04` (Ctrl-D), stream `end`, stream `error`, `SIGINT`, and `SIGTERM` bypassing the quit prompt and calling `stop(...)` immediately.
   - Include `mode === "quit"` in the existing multi-character paste rejection guards so pasted `qy` cannot close agents.
   - Update the `q` line in `help` to describe the quit prompt and its default behavior.

5. `src/xtermDaemon.ts`
   - Add optional 5th parameter `options?: { idleGraceMs?: number; pollMs?: number }` to `serve(root, spawn, runner, now, options)` (defaults: `idleGraceMs = 5_000`, `pollMs = 2_000`, backward-compatible with all callers).
   - Track `idleSince: number | null` (initialized to `now()` at startup) and per-page `lastFeedClosedAt?: number` (set when `page.feed` closes).
   - Reset `idleSince = null` on any `/control` `register`, `/launch/`, `/p/` request, or WebSocket upgrade.
   - Add `isIdle(ignoreTokens?: readonly string[])` checking all four conditions:
     1. No page has an open `page.feed` or any open `page.views`.
     2. No page has unexpired `page.codes` (`until > now()`) or unexpired `page.pending` (`until > now()`).
     3. No non-finished page remains in `pages` (note: `poll(page)` already revokes non-finished pages whose primary tmux session is gone or whose issue became `abandoned`).
     4. `(await observeLiveRunners(root)).filter(r => !ignoreTokens?.includes(r.token)).length === 0`.
   - In the periodic `timer` callback (after polling all pages so expired codes are cleared and dead/abandoned primaries are revoked):
     - If `await isIdle()`: set `idleSince ??= now()`; if `now() - idleSince >= idleGraceMs`, call `stop()`.
     - Else: set `idleSince = null`.
   - Add `op === "check-idle"` to the `/control` handler (accepting optional `ignoreTokens?: string[]`):
     - If `await isIdle(input.ignoreTokens)` AND (`pages.size === 0` or every finished page has `lastFeedClosedAt === undefined || now() - lastFeedClosedAt >= idleGraceMs`), schedule `stop()` right after the HTTP 200 response finishes (`res.once("finish", stop)`) and return `{ idle: true }`; otherwise return `{ idle: false }`.
   - In `stop()`, call `server.closeIdleConnections?.()` after `server.close()` so HTTP keep-alive sockets do not delay daemon process exit.

6. `src/xtermOwnerUi.ts`
   - Extend `ViewerOperation` with `"check-idle"` and pass optional `ignoreTokens` through `controlViewer` / `viewerControl`. When `op === "check-idle"` returns `{ idle: true }`, wait up to 2000ms for `daemonFile(root)` to be removed (same pattern as `shutdown`, failing open if already absent).
   - In `browserBatch`, when `primary === null` (reopening a completed issue report), return `[]` as soon as `state.ready === true` because finished reports have no agent terminal views to verify.

7. `src/tmux.ts`
   - Export `tmuxListSessions(runner: ProcessRunner, cwd: string): Promise<string[]>` beside `tmuxSessionExists` (runs `tmux list-sessions -F #{session_name}`, returns `[]` on non-zero exit).
   - Extend `openOwnerAgentClients` options with optional `completed?: boolean`: when `options.completed === true` and `this.browserBatch` is set, skip `primaryIdentity(key)` and call `this.browserBatch(key, null, agents, check, !!options.onlyMissing)`, returning `{ status: "opened", count: 0, viewer: "xterm" }` when `failed.length === 0`.

8. `src/terminal.ts`
   - Extend `TerminalAdapter.openOwnerAgentClients` options type with optional `completed?: boolean`.
   - Extend `TerminalBackend` with optional `listSessions?(runner: ProcessRunner, cwd: string): Promise<string[]>` and `checkIdleViewer?(root: string, ignoreTokens?: readonly string[]): void` (both optional so all existing test doubles stay valid).
   - Implement `listSessions` on `defaultTerminalBackend` (returns `[]` under `VITEST`, delegates to `tmuxListSessions` outside `VITEST`) and `checkIdleViewer` (no-op under `VITEST`, best-effort `viewerControl(root, "check-idle", [], ignoreTokens)` outside `VITEST`).
   - In `defaultTerminalBackend.detachIssue`, call best-effort `checkIdleViewer(options.root)` after killing tmux sessions when `!options.dryRun && options.root && process.env.VITEST === undefined`.

9. `src/cli.ts`
   - Add shared cleanup and formatting helpers (usable directly by #392 as well):
     - `detachCommand(issue: number, configPath: string, coordRoot: string): string`: returns `coord detach ${issue} --config ${shellQuote(configPath)} --coord-runtime ${shellQuote(coordRoot)}`.
     - `detachIssueSession(paths, io, backend, mode: "hosted" | "foreground" | "cli", options?: { finish?: boolean })`: unified detach path shared by `quit-detach` (`q` + `y`), `detachAbandonedIssue`, and `coord detach`. In hosted mode calls `terminal.stopAgents` then `backend.detachIssue({ ..., agentIds: [], terminalCloser: null })`; in foreground/cli mode calls `backend.detachIssue(...)`.
     - `detachAbandonedIssue(paths, io, backend, mode: "hosted" | "foreground" | "cli", workspace?: ResolvedWorkspace)`:
       - Closes agents, tmux session, and browser page (`finish: false`, revoking the page rather than retaining a completion report).
       - Attempts a workspace clone claim (`claimWorkspace(resolved, null, "detach", { held: claim?.tokens })`), catching `Occupied` to fall back to read-only inspection (`mutateClones: false`).
       - Calls `returnAbandonedClonesToBase` and logs every clone returned to base and every clone left off `start.baseBranch` (with current branch and reason). Never discards uncommitted or unpushed work; preserves runtime state and logs.
     - `abandonIssue(paths, io, backend, details?: Record<string, unknown>)`:
       - Checks `currentRunner(paths.coordRoot, paths.issue)`: refuses with `Occupied` if a non-coordinator operation is active.
       - Mutates `cursors.json` idempotently (`abandoned: true`, `ownerQuestion: null`), appending the `abandoned` journal event only if `!current.abandoned`.
       - Stops any live `coordinator` runner via `stopRunner(owner, 30000)` (returning exit code 1 with retry guidance if it does not stop in time).
       - Acquires `claimRunner(paths.coordRoot, paths.issue, "detach")` (when not already held), runs `detachAbandonedIssue(..., "cli")`, releases the claim, and triggers best-effort `terminalBackend.checkIdleViewer?.(paths.coordRoot)`.
   - Wire `abandonIssue` into `coord abandon` and `coord answer <id> abandon`.
   - Wire `runForeground`:
     - Track `quitDetach` when `startInteractiveSession`'s `stop` receives `"quit-detach"`.
     - On `controller.signal.aborted`: if `quitDetach`, run `detachIssueSession(paths, io, terminalBackend, log ? "hosted" : "foreground", { finish: false })`, print detach confirmation, and return `0`; otherwise return `stopCode` (leaving agents running).
     - On normal loop return (`!controller.signal.aborted`): if `readCursorsState(paths).abandoned`, call `detachAbandonedIssue(...)`; otherwise call `detachCompletedIssue(...)`.
   - In `runCli`'s `finally` block: after `claim?.release()`, if teardown ran during this invocation, trigger best-effort `terminalBackend.checkIdleViewer?.(teardownRoot)` so a completing/abandoning/detaching hosted coordinator exits any idle browser server immediately once its own runner claim is gone.
   - Add startup conflict & stale-session checks (Requirement 3):
     - `canonicalClonePaths(configPath, agents)`: resolves agent roots (via `realpathSync` with `resolve` fallback) for overlap comparison.
     - `assertNoLiveCloneConflict(currentIssue, cloneRoots, resolution, heldTokens)`: inspects `listLiveRunners` across `resolution.runtimeRoot`, `legacyRoot(...)`, and any workspace config referenced by `coord.workspaceConfig` on those clones. If another live `coordinator`, `start`, or `manual` runner uses any overlapping clone path (or has no `start.json` yet in the same root), throws an error naming that run (issue number, purpose, PID, overlapping agent IDs, and exact `detachCommand` / `coord <N>`). Disjoint clone subsets are allowed.
     - `discoverOtherWorkspaceIssueSessions(currentIssue, resolution)`: enumerates other issues belonging **only** to this workspace (`listIssueNumbersInWorkspace(runtimeRoot)` filtered by `matchesConfig` when `start.json` exists, `matchingLegacyIssues(outer, configPath)` for nested layouts, and—only when `tmuxNamespace !== null`—`discoverCoordIssues(await terminalBackend.listSessions?.(...), tmuxNamespace)`), and filters to sessions where `await sessionExists(name)` is true.
     - `assertNoOtherIssueSessions(currentIssue, resolution)`: lists all leftover sessions from other issues (excluding live coordinators already rejected above) with their state label (`abandoned`, `completed`, `paused (runtime state kept)`, `held (runtime state kept)`, `waiting for owner (runtime state kept)`, or `stopped (runtime state kept)`). In an interactive terminal (`canConfirm`), prompts via `confirm` to close them using `terminalBackend.detachIssue` (never mutating their state or clones). Without an interactive terminal (or if declined), changes nothing extra and throws an error printing the exact `detachCommand` for each leftover issue.
     - Call `assertNoLiveCloneConflict` and `assertNoOtherIssueSessions` in `startIssue` (after profile/roster validation, before any Git/runtime mutation) and call `assertNoLiveCloneConflict` in `runIssue` / `run` / `resume --run` before running an unfinished issue.
   - Add work-merged-by-hand detection (Requirement 4):
     - `detectPausedRunMergedOrClosed(paths, start, cursors)`: runs only when `!cursors.completed && !cursors.abandoned && (cursors.paused || cursors.ownerQuestion !== null)`. Checks (fail-open, skipping live `gh` under `VITEST` unless `dependencies.processRunner` is provided):
       1. `cursors.publication.url` via `fetchGitHubPrState` (`state === "MERGED"`).
       2. GitHub issue state via `fetchGitHubIssueState` (`state === "CLOSED"`).
       3. Non-baseline product commits recorded in `cursors` (`publication.finalSha`, `derived.consensus.consensusPin`, `derived.implementationSelection.implementationPin`, accepted `R7.finalize`/`R6.revise`/`R4.implement` `productPin`s) against `origin/<start.baseBranch>` (checking read-only in `paths.mirror` or an existing clone via `git merge-base --is-ancestor`).
     - `checkPausedRunMergedOrClosed(paths, allowPrompt)`: if detected, prints what was found. If `allowPrompt && canConfirm`, asks via `confirm` whether to end the run and clean up; if yes, calls `abandonIssue(paths, io, terminalBackend, { reason: detected.reason })` and returns `"ended"`. Never ends the run without asking. If declined, non-interactive, or `allowPrompt === false`, changes nothing extra and prints the exact cleanup command `issueCommand("abandon", start.issue, start.coordRoot)`.
     - Invoke in `coord <issue>` (existing paused/waiting run, when `!joined && !reply`), `coord run` (non-handover), `coord resume`, and `coord status` (`allowPrompt: false`, read-only).
   - Add crash recovery on the next workspace command (Requirement 5):
     - `detectCrashedWorkspaceRuns(resolution)`: read-only check run **before** `claimWorkspace` sweeps dead runner records. For each issue in this workspace (`listIssueNumbersInWorkspace` filtered by `matchesConfig`, `matchingLegacyIssues`, plus any `issue` from `listDeadCoordinatorRunners`), checks:
       1. `start.json` and `cursors.json` exist and `!cursors.completed && !cursors.abandoned`.
       2. No live runner exists for that issue (`currentRunner(root, issue) === undefined`).
       3. Leftover tmux session exists (`await sessionExists(sessionName(issue, identity))`).
       4. Crash indicator holds: either `listDeadCoordinatorRunners(root)` contains that issue, OR `stoppedConsole(paths)` shows `stopped === true && (exitCode === null || (exitCode !== 0 && exitCode !== 130 && exitCode !== 143))`.
     - `handleWorkspaceCrashRecovery(resolution, options: { targetIssue?: number; allowPrompt: boolean })`:
       - Reports each crashed issue, its session name, active/configured agent IDs, and exit code/diagnostic.
       - If `allowPrompt && canChoose`: prompts via `choose` to either close the leftover agents (calls `claimRunner(..., "detach")` + `terminalBackend.detachIssue`, keeping runtime state and clones intact) or resume the crashed issue (or cancel).
       - If `!allowPrompt` (`coord status`) or `!canChoose` (non-interactive): changes nothing extra (preserves dead runner record, state, sessions, clones) and prints the exact cleanup command (`detachCommand(...)`) and resume command (`coord <issue>`). Returns `"read-only"` for `status`, or throws/returns non-zero for mutating/starting commands (`coord <N>`, `start`, `run`, `attach`, `manual`, `resume`) so nothing starts over leftover agents silently.
       - Never blocks explicit cleanup commands (`detach`, `abandon`, `wipe-issue`, `reset-clones`, `uninstall`).
   - In `coord attach <issue>`: if `cursors.completed && !cursors.abandoned` and resolved `ownerUi.kind === "xterm"`, reopen the finished report via `terminal.openOwnerAgentClients(issue, start.agents, { completed: true })` (restarting the browser server if it exited) and update `reportOwnerAgentClients` for `count === 0` finished report opens.
   - Update CLI `help` / `commandDescriptions` for `abandon` and `q` to match the new behavior.

10. `docs/coord-driver.md`
    - Add a dedicated subsection and summary table describing what each way of ending or stopping a run leaves behind (agents, tmux session, browser page/server, runtime state & logs, agent clones): normal completion, abandon, quit (`q` keeping agents vs closing agents, Ctrl-C/EOF/SIGTERM), detach (`coord detach N` and `coord detach manual`), pause/holds/waiting (including hand-merged detection), coordinator crash (and next-command recovery), and wipe (`coord wipe-issue N`).
    - Update the Browser views section to document that the browser server exits once no run or manual session is active and no page is open, restarts on the next open, and keeps finished reports readable.

11. `test/interactive.test.ts`
    - Update existing `q` assertions to account for the quit confirmation prompt (`q` + `\r` / `n`).
    - Add focused tests covering quit with every answer (`n`, Enter default, `y`, Escape cancel, pasted `qy` ignored) and confirming Ctrl-C, Ctrl-D, `end`, and `SIGTERM` stop immediately without prompting.

12. `test/prepareAgentBranch.test.ts`
    - Add focused tests for `returnAbandonedClonesToBase` covering clean pushed clone returned to base, dirty clone untouched and reported, unpushed commit clone untouched and reported, clone on another issue's branch untouched and reported, and `mutateClones: false` read-only reporting.

13. `test/githubIssue.test.ts`
    - Add focused unit tests for `fetchGitHubIssueState` and `fetchGitHubPrState` (open/closed/merged, non-GitHub origin skipped, malformed/failing `gh` fail-open to `null`).

14. `test/xtermDaemon.test.ts`
    - Add focused tests for browser server idle exit: exits after `idleGraceMs` when no run/manual session is active and no page is open (removing `daemon.json`); stays alive while an active run, live runner, manual session, or open finished report page exists; survives finished-report reload within `idleGraceMs`; exits after tab close; next open starts a fresh daemon and serves the finished report from disk; `check-idle` exits immediately only when truly idle.

15. `test/cli.test.ts`
    - Update the hosted `q` test to send `q` + Enter (default keeps agents) and cover `q` + `y` (closes session, keeps runtime).
    - Add focused tests covering:
      - `coord abandon`, `coord answer <id> abandon`, and hosted/foreground abandonment (closes agents/tmux/page with `finish: false`, keeps state/logs, never discards uncommitted/unpushed work, reports off-base clones, idempotent repeat).
      - Quit with each answer in `runForeground` (`q`+`n`/Enter keeps agents, `q`+`y` detaches without abandoning, Ctrl-C/EOF/SIGTERM no prompt).
      - Starting beside a stale session (lists leftover workspace session, interactive yes closes only workspace session and continues, interactive no and non-interactive change nothing and print exact `coord detach` command; paused/held/waiting runs are never marked ended; other workspaces untouched).
      - Starting beside a live run (refuses and names overlapping live coordinator; allows disjoint clones).
      - Work merged by hand on a paused run (closed GitHub issue, merged PR, and commit merged into `origin/<baseBranch>`: interactive yes ends and cleans up, interactive no leaves paused, non-interactive changes nothing and prints exact `coord abandon` command, `coord status` stays read-only).
      - Recovery after a crash (dead coordinator claim and abnormal/missing `stoppedConsole` exit with live session: reports leftover agents, interactive close detaches and preserves runtime, interactive resume resumes, non-interactive changes nothing and prints exact `coord detach` command; clean `q`/Ctrl-C exit not flagged as crash).
      - Reopening a completed issue report via `coord attach <issue> --owner-ui xterm`.

## Exact file list to be created

None. Every change extends an existing source module, documentation file, or test suite.

## Reuse and Scope

- **Runner claims and crash signals (`src/coordinatorRunner.ts`)**: Reuse existing private `records(root, issue)`, `liveRunner`, `inspectRunner`, `currentRunner`, `stopRunner`, `claimRunner`, `claimWorkspace`, `Occupied`, and `stoppedConsole` rather than inventing a second process-tracking file or PID lock format.
- **Clone inspection and non-destructive base return (`src/prepareAgentBranch.ts`)**: Reuse `snapshotCloneReadiness`, `planManualClone`, `checkOutCloneBase`, `issueBranchFor`, `blockingDirtyPaths`, `git`, and `isGitWorktree`. Never duplicate Git status/ancestry logic in `src/cli.ts`.
- **UI and session teardown (`src/detachIssue.ts`, `src/terminal.ts`, `src/tmux.ts`)**: Reuse `detachIssue`, `discoverCoordIssues`, `closerFor`, `issueTerminalWorkspace`, `terminalWorkspace`, `TmuxController.stopAgents`, and `tmuxSessionExists`. Keep `src/detachIssue.ts` unchanged.
- **Browser daemon and client (`src/xtermDaemon.ts`, `src/xtermOwnerUi.ts`)**: Reuse existing `serve`, `poll`, `current`, `revoke`, `stop`, `discoverDaemon`, `viewerControl`, `controlViewer`, `browserBatch`, and `remoteLink`. No changes to `templates/xterm/client.js`.
- **GitHub queries (`src/githubIssue.ts`, `src/githubAuth.ts`)**: Reuse `githubRepositoryFromOrigin`, `CommandRunner`, and `withGitHubAccount`.
- **Workspace scoping (`src/workspace.ts`, `src/paths.ts`, `src/issueReport.ts`)**: Reuse `listIssueNumbersInWorkspace`, `matchingLegacyIssues`, `matchesConfig`, `legacyRoot`, `existingIssueRuntime`, `withStoredMailbox`, `issueRuntimePaths`, and `issueCommand`.
- **Interactive terminal & CLI prompts (`src/interactive.ts`, `src/cli.ts`)**: Reuse `startInteractiveSession`'s existing mode machine and paste containment, plus `CliDependencies.confirm`, `CliDependencies.choose`, `defaultConfirm`, and `defaultChoose`.
- **Test fixtures (`test/cli.test.ts`, `test/interactive.test.ts`, `test/xtermDaemon.test.ts`, `test/prepareAgentBranch.test.ts`, `test/githubIssue.test.ts`)**: Reuse existing `setup()`, `pausedSoloIssue()`, `fakeLoop`, `successfulStartGit`, `fixture()` (interactive), `runtime()`/`mockRunner`/`fake` (xtermDaemon), and `originTemplate`/`seedClone`/`copyClone` (prepareAgentBranch).
- **Out of scope**: SSH tunnel shutdown (#393), dropped-agent teardown (#371), and the extra single-key bindings `t`/`f`/`b`/`x` (#392, though the shared `detachIssueSession` and `abandonIssue` helpers are factored cleanly so #392 can call them directly). No changes to `src/agentEvent.ts`, `src/runLoop.ts`, `src/state.ts`, `src/issueReport.ts`, `src/detachIssue.ts`, `src/workspace.ts`, or `githooks/`.

## Tests

Use the least expensive fixture per test (in-memory streams and mock runners for interactive/CLI/GitHub/daemon tests; local `originTemplate` Git clones only for clone-preservation tests; no unnecessary loops or sleep retries).

1. `test/interactive.test.ts`:
   - Quit prompt answers: `q` + `n` and `q` + `\r` call `stop("quit")`; `q` + `y` calls `stop("quit-detach")`; `q` + `\x1b` cancels without stopping; pasted `qy` is ignored.
   - Non-prompting stops: `\x03` (Ctrl-C), `\x04` (Ctrl-D), `end`, and `SIGTERM` call `stop(...)` immediately without entering quit mode.
2. `test/prepareAgentBranch.test.ts`:
   - `returnAbandonedClonesToBase`: returns clean pushed `issue-N/<agent>` clone to base; leaves dirty clone (staged/unstaged/untracked) untouched and reports it; leaves unpushed-commit clone untouched and reports it; leaves clone on another issue's branch untouched and reports it; `mutateClones: false` reports off-base clones without modifying any worktree.
3. `test/githubIssue.test.ts`:
   - `fetchGitHubIssueState` and `fetchGitHubPrState`: parses `OPEN`/`CLOSED`/`MERGED`, skips non-GitHub origins without spawning `gh`, and returns `null` on errors or unexpected JSON.
4. `test/xtermDaemon.test.ts`:
   - Idle exit using injected `now` clock and short `idleGraceMs`/`pollMs`: daemon exits and removes `daemon.json` once no run/manual session is active and no page is open; stays alive while a manual session, active issue page, live runner record, or open finished-report `feed` exists; survives finished-report reload within `idleGraceMs`; exits after tab close; subsequent `serve`/reopen serves the finished report from disk; `check-idle` exits immediately only when 0 active runs/pages remain.
5. `test/cli.test.ts`:
   - **Abandon**: `coord abandon --issue N`, `coord answer <id> abandon`, and hosted/foreground coordinator seeing `abandoned: true` stop any live coordinator, call `detachIssue` with `finish: false`, keep runtime state/logs, preserve uncommitted/unpushed clone work, report off-base clones, return clean pushed clones to base, and are safe to repeat.
   - **Quit with each answer**: `runForeground` with injected TTY handles `q`+Enter/`n` (agents kept, `detachIssue` not called), `q`+`y` (detaches agents/tmux/page, keeps runtime state intact and `abandoned: false`), and Ctrl-C/EOF/SIGTERM (immediate exit, no prompt, agents kept); update the isolated-tmux hosted `q` test to cover default keep and `y` close.
   - **Starting beside a stale session**: starting issue 2 while issue 1's session is open with no live coordinator lists issue 1; `confirm: true` detaches only this workspace's session and proceeds (preserving paused/held/waiting state); `confirm: false` and non-interactive (no `confirm`) change nothing and print the exact `coord detach 1 --config ... --coord-runtime ...` command; sessions of another workspace are untouched.
   - **Starting beside a live run**: starting issue 2 while issue 1 has a live `coordinator` runner sharing clones refuses before prompting and names issue 1, its PID, shared clones, and cleanup command; disjoint clone subsets are permitted.
   - **Work merged by hand**: paused run with closed GitHub issue, merged PR, or accepted commit merged into `origin/<baseBranch>`: `confirm: true` marks abandoned and cleans up; `confirm: false` leaves paused; non-interactive leaves paused and prints exact `coord abandon --issue ... --coord-runtime ...`; `coord status` stays read-only and prints the notice and command.
   - **Recovery after a crash**: dead `coordinator` claim or abnormal/missing `stoppedConsole` exit with live session: next command (`coord <same>`, `coord <other>`, `coord start <other>`, `coord manual`) reports leftover agents; interactive `choose` close detaches and preserves runtime; interactive `choose` resume resumes; non-interactive changes nothing (keeps dead claim and session) and prints exact `coord detach` command; clean `q` (exit 0) and Ctrl-C (exit 130) stops are not treated as crashes.
   - **Finished report reopen**: `coord attach <completed-issue> --owner-ui xterm` invokes `openOwnerAgentClients(..., { completed: true })`.

During implementation, run the modified test files directly with Vitest:
```bash
pnpm vitest run test/interactive.test.ts test/prepareAgentBranch.test.ts test/githubIssue.test.ts test/xtermDaemon.test.ts test/cli.test.ts
```

## Alternatives Rejected

1. **Discarding clone work on abandon (reusing `makeAgentClonesBaseReady` directly)**: Rejected because `makeAgentClonesBaseReady` executes `git reset --hard HEAD && git clean -fd` on `issue-N/<agent>`, which violates Requirement 1 ("It never discards uncommitted work in a clone") and AC 3 ("Uncommitted or unpushed work is never discarded without confirmation"). Reusing `planManualClone` per-clone guarantees zero data loss while still returning clean, pushed clones to base and reporting every clone left off base.
2. **Checking `agentEvent.ts` to ignore paused runs**: Rejected because a paused or held run is explicitly not ended (AC 5) and may still emit hook observations during owner inspection; properly ending abandoned and hand-merged runs fixes the #327 misattribution at its root without breaking paused-run lifecycle visibility.
3. **Making `claimWorkspace(resolution, issue, "start")` globally lock `issue: null` across all runs**: Rejected because it would block legitimately disjoint agent subsets and alter the existing per-issue lock hierarchy for `detach`/`wipe`/`coordinator` handover. Checking `listLiveRunners` for overlapping canonical clone paths closes the #381/#338 gap while preserving existing concurrency and handover mechanisms.
4. **Shutting down `xtermDaemon` synchronously inside `op === "close"`**: Rejected because existing callers and tests (`test/xtermDaemon.test.ts`) verify that revoked credentials immediately return HTTP `403` right after `close`, and a finished report tab needs a short reload grace period. Combining a `5_000` ms timer-driven idle exit with an explicit `check-idle` control op invoked after `detachIssue`/teardown completes satisfies both immediate post-cleanup exit and safe finished-report reloads.
5. **Scraping un-namespaced `coord-<N>` sessions from global `tmux list-sessions` for flat workspaces**: Rejected because flat workspaces share un-namespaced session names across products; scoping discovery to `listIssueNumbersInWorkspace` + `matchesConfig` + `matchingLegacyIssues` (and using `discoverCoordIssues` only when `tmuxNamespace !== null`) guarantees AC 2.
6. **Auto-ending a paused run when its GitHub issue is closed or PR is merged**: Rejected because Requirement 4 explicitly states "It never ends the run without asking" and AC 5 forbids treating paused/held/waiting runs as ended automatically.

## Risks and Mitigations

1. **Race between `coord abandon` and a live hosted coordinator**: If the hosted coordinator observes `abandoned: true` while `coord abandon` sends `SIGTERM`, both could attempt cleanup. *Mitigation*: `runForeground` already ignores `SIGTERM`/`SIGHUP` (`finishStep`) during hosted teardown, so `stopRunner` waits cleanly until the hosted coordinator exits and releases its claim; `coord abandon` then runs idempotent `detachAbandonedIssue` under a `detach` claim.
2. **Existing tests pressing `q` without answering the new quit prompt**: `test/interactive.test.ts` and `test/cli.test.ts` (hosted tmux test) currently send bare `"q"` expecting immediate exit. *Mitigation*: Update those exact tests to send `"q"` + `"\r"` (default keep agents) and add coverage for `"y"`, `"n"`, and Escape.
3. **False crash detection on cleanly stopped or freshly started runs**: A run stopped cleanly via `q` (exit 0) or Ctrl-C (exit 130), or started via `coord start` (no `coordinator.log`), still has open tmux sessions. *Mitigation*: Require either a dead `coordinator` claim file in `coordinators/` OR `stoppedConsole(paths)` with `stopped === true` and `exitCode` neither `0`, `130`, nor `143`.
4. **Network latency or offline failures in merged-by-hand checks**: Calling `gh` or `git ls-remote` could fail or hang when offline or in unit tests. *Mitigation*: Gate checks strictly to unfinished paused/waiting runs, apply short timeouts (10s), fail open (`null` / not detected) on any error, and skip live `gh` under `VITEST` unless `dependencies.processRunner` is explicitly provided.
5. **Daemon exiting mid-reload or mid-startup**: A freshly spawned daemon starts with 0 pages, and a browser refreshing a finished report briefly disconnects its WebSocket. *Mitigation*: Initialize `idleSince = now()` at startup, reset `idleSince` on every HTTP/control/WS activity, track `lastFeedClosedAt` on feed disconnect, and require `idleGraceMs` (default 5s) before timer-driven or `check-idle` exit for recently disconnected finished pages.
6. **Cross-workspace session interference**: Closing stale sessions or crashed runs must never touch another repository's sessions. *Mitigation*: Scope flat workspaces strictly by `matchesConfig` runtime directories and legacy matching issues; scope global tmux listing strictly by non-null `tmuxNamespace` via `discoverCoordIssues`.

## Conclusion

This plan closes all six lifecycle gaps in #394 with minimal, focused changes across existing modules and zero new source or test files: unified non-destructive abandon cleanup, an interactive `q` prompt defaulting to keeping agents (with non-prompting signal exits), startup detection of overlapping live coordinators and workspace-scoped stale sessions, opt-in end-and-cleanup prompts for hand-merged paused runs, read-only crash detection with close-or-resume recovery, automatic idle exit and seamless finished-report reopening for the browser server, complete documentation in `docs/coord-driver.md`, and targeted unit/CLI tests for every scenario.
