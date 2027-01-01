# Plan Review — Issue #394

Reviewed bound plans:
- Codex (`8c9416295ae5b609071f88337a14036c3fc8c1ee`)
- Claude (`8725f0f40fd6865e9c58ed6665a2076c3f28b47f`)
- Antigravity (`39b5f82168f1788b896723d61c8f5c442f06a26a`)

## Findings

### Codex (`8c9416295ae5b609071f88337a14036c3fc8c1ee`)

1. **Flat-workspace prefix collision in numeric issue teardown**
   - **Plan claim / section**: `Exact File List` (omits `src/detachIssue.ts` and `src/tmux.ts`) and `Reuse and Scope` #1 ("Use IssueRuntimePaths, readStartState, all original agent IDs, issueTerminalWorkspace and TerminalBackend.detachIssue with normal close semantics").
   - **Rule that must hold**: Cleanup must close only tmux sessions that belong to the workspace and issue being cleaned (Acceptance Criterion 2).
   - **Concrete failure**: In `src/detachIssue.ts:154-155` and `src/tmux.ts:1972-1979`, `listIssueSessions` passes `agentIds` only for `"manual"` and falls back to `name === session || name.startsWith(session + "-")` for numeric issues. In a flat workspace (`tmuxNamespace: null`), calling `detachIssue` for issue `2` (`session = "coord-2"`) matches and kills another nested workspace's `coord-2-<group>` and `coord-2-<group>-<agent>` sessions (and a namespace `app` matches `app-2`).
   - **Smallest correction**: Add `src/detachIssue.ts`, `src/tmux.ts`, and `src/wipeIssue.ts` to the file map and match exact primary and `agentLinks(...)` session names (for the issue's agents plus `"control"`) on numeric issues, just as manual mode already does.

2. **Non-runnable cleanup and resume commands printed in non-interactive mode**
   - **Plan claim / section**: `Reuse and Scope` #6 ("For noninteractive use print shell-quoted commands such as `coord detach 12 --coord-runtime <root>` and `coord 12 --coord-runtime <root>` with actual selectors, without implicit changes").
   - **Rule that must hold**: Without an interactive terminal, coord must print the exact runnable cleanup (and resume) command (Acceptance Criterion 4).
   - **Concrete failure**: Both `coord detach <issue>` (`src/cli.ts:2642`) and `coord <issue>` (`src/cli.ts:2221`, via `prepareIssueStart` -> `resolveStart`) call `resolveStart` (`src/cli.ts:782-786`), which rejects `--coord-runtime` without `--config` with `"--coord-runtime needs --config"`. Copy-pasting either printed example command fails immediately with exit code 2.
   - **Smallest correction**: Format `resolveStart`-based commands with `--config <quotedConfigPath> --coord-runtime <quotedRuntimeRoot>` (matching `readyClones` in `src/cli.ts:1375`) or `--product <quotedProductRoot>`.

3. **Probing tmux sessions inside `xtermDaemon` without a socket breaks existing tests and multi-server setups**
   - **Plan claim / section**: `Reuse and Scope` #8 ("After polling, count live workspace runners and scoped manual/issue tmux sessions even without a feed").
   - **Rule that must hold**: `xtermDaemon`'s `serve()` must remain compatible with its injected `TmuxRunner` contract (`test/xtermDaemon.test.ts:37-43`, where `mockRunner` asserts every invocation starts with `["-S", primary.socket]`) and must query the right tmux server when sessions use a non-default socket.
   - **Concrete failure**: Running `runner(["list-sessions", ...])` without `-S <socket>` fails `test/xtermDaemon.test.ts`'s `mockRunner` assertion and misses sessions on non-default tmux sockets (such as isolated `-L`/`-S` servers) while falsely seeing unrelated sessions on the default socket.
   - **Smallest correction**: Determine active sessions in `serve()` from live non-finished `pages` (which `poll(page)` already verifies via `samePrimary(page)` over each page's `-S` socket) plus `observeLiveRunners(root)` from `src/coordinatorRunner.ts`.

4. **Local desktop `--owner-ui xterm` cannot reopen finished reports after idle daemon exit**
   - **Plan claim / section**: `Exact File List` (lists `src/xtermDaemon.ts` only; omits `src/xtermOwnerUi.ts`, `src/tmux.ts`, and `src/terminal.ts`) and `Reuse and Scope` #8 ("Rebuild finished reports from durable state on reopen").
   - **Rule that must hold**: After the browser server exits, the next open must start it again and keep finished reports readable (Requirement 6), and the daemon must not linger on idle keep-alive sockets after stopping.
   - **Concrete failure**: After the idle daemon exits, `coord remote` can reopen a completed report via `remoteLink(..., completed: true)`, but local desktop users running `coord attach <completed-issue>` hit `runLoop.restoreTerminals()` which throws `"there are no agent terminals to restore"`, and `browserBatch` (`src/xtermOwnerUi.ts:249-256`) waits for every agent ID in `state.verified` (always `[]` for a finished report) and times out when called with `primary: null`. In addition, `serve`'s `stop()` omits `server.closeIdleConnections?.()`, leaving Node's default 5s HTTP keep-alive timer holding the daemon process open.
   - **Smallest correction**: Add `src/xtermOwnerUi.ts`, `src/tmux.ts`, and `src/terminal.ts` so `browserBatch` returns immediately on `primary === null && state.ready`, `coord attach <completed-issue>` in `xterm` mode reopens the finished report, and `stop()` calls `server.closeIdleConnections?.()`.

5. **Conflating deliberate `q`/Ctrl-C stops with coordinator crashes and prompting inside read-only `coord status`**
   - **Plan claim / section**: `Reuse and Scope` #6 ("For a session without a live runner after a crash or deliberate stop, offer close, resume via the existing numbered issue path, or leave alone. ... On the next workspace owner command including status, surface the same recovery once").
   - **Rule that must hold**: Deliberately stopping the coordinator with `q` (default keep agents) or Ctrl-C must not be treated as a crash (Requirements 2 & 5), and `coord status` must remain strictly read-only (`src/cli.ts:514`: "without changing work").
   - **Concrete failure**: After an owner quits with `q` + Enter (leaving agents running as requested), running `coord status --issue N` interactively prompts to detach or resume and mutates the workspace from a read-only command, and running `coord N` to rejoin triggers crash recovery instead of resuming normally.
   - **Smallest correction**: Distinguish crashes (a dead `coordinator` claim file in `coordinators/` OR `stoppedConsole(paths)` showing `stopped: true` with `exitCode === null` or abnormal exit outside `{0, 130, 143}`) from deliberate stops (`exitCode` `0`/`130` with no dead claim), and keep `coord status` strictly read-only (printing crash/leftover warnings and exact commands without prompting or mutating).

6. **Hand-merged work detection misses direct merges into `<baseBranch>` without a merged GitHub PR**
   - **Plan claim / section**: `Reuse and Scope` #7 ("check issue state and merged PR evidence tied to this run (recorded PR or exact final commit associated with a merged PR into the saved base)").
   - **Rule that must hold**: When a paused run's work is merged by hand (even via direct `git merge` / push to `origin/<baseBranch>` without a GitHub PR or closing the issue), coord must detect it and offer to end the run and clean up (Requirement 4).
   - **Concrete failure**: An owner who merges the winning branch directly into `main` and pushes to `origin` without creating/merging a GitHub PR or closing the issue gets no detection or cleanup offer, leaving the paused run open and continuing to misattribute unrelated hook events in `src/agentEvent.ts`.
   - **Smallest correction**: Also check whether any non-baseline accepted product commit recorded in `cursors.json` (`publication.finalSha`, `consensusPin`, `implementationPin`, or accepted `R4.implement`/`R6.revise`/`R7.finalize` `productPin`) is already an ancestor of `origin/<start.baseBranch>`.

- **Scope, reuse, and tests evaluation (Codex)**: Stays tightly within issue #394, creates no new files, reuses existing runner/terminal/daemon modules and test fixtures, and proposes focused tests with the right split between `vitest.config.ts` and `vitest.system.config.ts`.

---

### Claude (`8725f0f40fd6865e9c58ed6665a2076c3f28b47f`)

1. **Crash detection misses both foreground crashes and hosted uncaught-exception crashes**
   - **Plan claim / section**: Top definitions ("**Crashed**: leftover, and `stoppedConsole(paths)` returns `stopped: true` with `exitCode: null` (a log without its `[coord exit N]` line)") and `src/cli.ts` item 6 (`attach`, `resume`, and `status` cover "Crashed only").
   - **Rule that must hold**: After any coordinator crash (killed process or unhandled fatal failure, hosted or foreground), the next workspace command must report the leftover agents and offer recovery (Requirement 5).
   - **Concrete failure**:
     1. A foreground coordinator (`runForeground` without `handover`) never calls `openRunnerLog` (`src/cli.ts:2787`), so `coordinator.log` does not exist and `stoppedConsole(paths)` returns `{ stopped: false, exitCode: null }`; killing it with `SIGKILL` leaves a dead `coordinator` claim file and live agent sessions that are never classified as crashed.
     2. A hosted coordinator that crashes via an uncaught error enters `runCli`'s `catch`/`finally` (`src/cli.ts:2983-2990`), which writes `[coord exit 2]` (or `[coord exit 1]`) via `log?.finish(exit)`, so `stoppedConsole(paths)` returns `exitCode: 2`, not `null`. `coord status`, `coord attach`, and `coord resume` ("Crashed only") fail to detect the crash or report the leftover agents.
   - **Smallest correction**: Classify a leftover run as crashed when EITHER a read-only check of `coordinators/` finds a dead `coordinator` claim (`!liveRunner(row)`) for that issue (inspected before `publishClaim` sweeps dead files) OR `stoppedConsole(paths)` returns `stopped: true` with `exitCode === null` or an abnormal non-zero exit outside `{0, 130, 143}`.

2. **60-second browser server idle timer leaves an idle server running after `abandon`/`complete` and omits local finished-report reopening**
   - **Plan claim / section**: `src/xtermDaemon.ts` ("Any control request counts. ... The existing two-second timer calls the existing `stop()` after 60 seconds without use. ... After it exits, `coord N` prints the saved report and `coord remote` opens it in a new page.") and `Risks and Mitigations` ("An idle server is still visible just after a run ends | It exits within about 62 seconds").
   - **Rule that must hold**: After a completed or abandoned run, no idle browser server from it remains (Acceptance Criterion 1); the browser server exits once no run or manual session is active and no page is open, and the next open restarts it while keeping finished reports readable (Requirement 6).
   - **Concrete failure**:
     1. Because `close` and `finish` are control requests that reset the 60-second timer, every `coord abandon` and completed run leaves an idle browser server running for 60–62 seconds after the command returns (plus up to 5s of Node HTTP keep-alive without `server.closeIdleConnections?.()`), violating Acceptance Criterion 1.
     2. Checking only registered `pages` ignores live workspace runners (`liveRunners(root)`), so an active headless run or a newly starting run without a registered page is invisible to idle checks.
     3. Without updating `src/xtermOwnerUi.ts`, `src/tmux.ts`, and `coord attach`, local desktop `--owner-ui xterm` users cannot reopen a finished report in the browser after the server exits (`coord attach N` throws `"there are no agent terminals to restore"`).
   - **Smallest correction**: Check `observeLiveRunners(root)` alongside `pages`, add a `check-idle` control operation invoked after teardown releases its claim (exiting immediately when 0 active pages/runners and no recently disconnected finished report remain, while keeping a short ~5s timer grace for browser reloads), call `server.closeIdleConnections?.()` in `stop()`, and support `browserBatch(..., primary: null)` from local `coord attach <completed-issue>` in `xterm` mode.

3. **`reviewRuns` mutates state from read-only `coord status` and starts new runs over crashed leftover agents when non-interactive**
   - **Plan claim / section**: `src/cli.ts` item 6 (`reviewRuns` runs `confirm`/`choose` on `status` for crashed runs and merged-by-hand runs, invoking `endRun`, `closeIssue`, or `runCli(["<issue>"])`) and `Tests` #3 ("The last two [`leave` and `null`] start, detach nothing and print the command").
   - **Rule that must hold**: `coord status` must remain strictly read-only (`src/cli.ts:514`: "without changing work"); and starting a new issue without a terminal when crashed or leftover agents are still running with relaxed/off approvals in the same clones must not silently launch a second set of agents into those occupied clones.
   - **Concrete failure**:
     1. Running `coord status --issue N` interactively after a crash or hand-merge prompts and mutates workflow state (`abandoned: true`, detaching sessions, or launching a coordinator run) from a command documented to change nothing.
     2. When issue 1 crashed (leaving agents with relaxed/off approvals alive in the clones) and `coord 2` runs non-interactively (`choose` returns `null`), `reviewRuns` prints the detach command and then **starts issue 2 in the exact same clones**, running two live agent sets concurrently on the same worktrees.
   - **Smallest correction**: Make `coord status` strictly read-only (`allowPrompt: false`: report the crash/merged-work state and exact commands without prompting or mutating). When a crashed or leftover session occupies clones needed by a new start and the owner has no TTY (or declines), print the exact cleanup command and refuse to start.

4. **`reportClones` using `makeAgentClonesBaseReady({ dryRun: true })` masks actual branch names and misleads on non-issue branches**
   - **Plan claim / section**: `src/cli.ts` item 3 ("`reportClones(paths)`. Read-only. Calls `makeAgentClonesBaseReady` with `dryRun: true` and no log. Names each clone that is not on the base branch or has uncommitted files... and gives the `reset-clones` command").
   - **Rule that must hold**: Abandon must accurately report every clone it leaves off the base branch without misidentifying another run's branch or nudging the owner to overwrite it (Requirement 1).
   - **Concrete failure**: In `src/prepareAgentBranch.ts:325-415`, `CloneBaseReadyResult.branch` is always `snapshot.branch` (`issue-N/<agent>`), not `snapshot.head` (the clone's actual current branch). If a clone is clean on `issue-381/claude` or a manual scratch branch when issue 328 is abandoned, `makeAgentClonesBaseReady({ dryRun: true })` returns `{ action: "checked-out", branch: "issue-328/claude", discardedPaths: [] }`, hiding the actual branch `issue-381/claude` and printing a `coord reset-clones 328` command that would switch `issue-381/claude` off its branch.
   - **Smallest correction**: Read each clone's actual `HEAD` (`git rev-parse --abbrev-ref HEAD`) and `blockingDirtyPaths(clone)` directly (or via a dedicated helper in `src/prepareAgentBranch.ts`) so each off-base clone reports its real branch (or detached `HEAD`) and dirty paths, and only suggests `reset-clones` for clones still on `issue-N/<agent>`.

5. **`finishedOnGitHub` misses direct merges into `<baseBranch>` and scans every historical non-live run on unrelated commands**
   - **Plan claim / section**: `src/cli.ts` item 6 ("For an unfinished run that is paused, has a pending owner question or is not live, call `finishedOnGitHub`") and `src/githubIssue.ts` (`gh pr list --state merged --base <base> ...`: matches only `headRefName` equal to `issue-N/<agent>` or `*-final`).
   - **Rule that must hold**: Hand-merged work must be detected even when merged directly to `<baseBranch>` or from a differently named owner branch (Requirement 4), without adding unbounded network latency to unrelated commands.
   - **Concrete failure**:
     1. If the owner checks out the winning commit on a manual branch or merges/pushes it directly to `main` without closing the issue, `headRefName` does not match `issue-N/<agent>` or `*-final`, so `finishedOnGitHub` misses the merge and leaves the paused run open.
     2. In a workspace with several historical unfinished/paused issue directories, every unrelated `coord <other>` or `coord manual` executes `2 * K` sequential `gh` network calls (up to `20 * K` seconds when offline/slow).
   - **Smallest correction**: Scope merged-by-hand checks to the target paused/waiting run (and any leftover paused run that still has an open session), and check GitHub issue state, recorded `cursors.publication.url` PR state, and git ancestry of non-baseline accepted product commits against `origin/<baseBranch>`.

6. **Interactive quit prompt accepts arbitrary mistyped keys as confirming quit**
   - **Plan claim / section**: `src/interactive.ts` ("Enter, `n`, a second `q` or any other key stops with `'quit'`").
   - **Rule that must hold**: Confirmation prompts must not silently stop the coordinator on an accidental or mistyped key, and a typo adjacent to `y` (such as `u` or `t`) must not silently execute the opposite action (leaving agents running when the owner tried to close them).
   - **Concrete failure**: Pressing `q` then mistyping `u` (intending `y` to close agents) immediately stops the coordinator and leaves all agents running without warning; pressing `q` then `?` or `s` stops the coordinator instead of keeping the prompt or cancelling.
   - **Smallest correction**: In `quit` mode, handle only `y`/`Y` (stop and close agents), `n`/`N`/Enter (default: stop coordinator only), and `Esc` (cancel); ignore all other non-control keys and redraw the prompt.

- **Scope, reuse, and tests evaluation (Claude)**: Strong reuse of existing detach/tmux/runner/test infrastructure, zero new files, and an important catch on exact numeric session matching in `src/detachIssue.ts`/`src/tmux.ts`/`src/wipeIssue.ts` (which also improves AC 2 over both other plans). Test selection is focused and properly split across `vitest.config.ts` and `vitest.system.config.ts`.

---

### Self-audit note on Antigravity (`39b5f82168f1788b896723d61c8f5c442f06a26a`)

Comparing against peer plans surfaced three concrete gaps in `39b5f82168f1788b896723d61c8f5c442f06a26a` that should be addressed if selected:
1. Like Codex's plan, it did not include `src/detachIssue.ts` and `src/wipeIssue.ts` for exact numeric session matching (needed to prevent flat-workspace `coord-N-` prefix collisions against `coord-N-<group>`).
2. Its `Tests` command listed `test/cli.test.ts` under plain `pnpm vitest run`, whereas `vitest.config.ts` excludes `test/cli.test.ts` and runs it under `vitest.system.config.ts` (it must specify `--config vitest.system.config.ts` for `test/cli.test.ts` and `--config vitest.config.ts` for the fast suites).
3. It should explicitly note revalidating `startIdentity` and runner state under claim after interactive `confirm`/`choose` prompts before executing cleanup.

## Conclusion

Both peer plans stay within issue #394, create no new files, and reuse the existing architecture well, but each has concrete defects that should be fixed before implementation:

- **Codex (`8c9416295ae5b609071f88337a14036c3fc8c1ee`)** needs fixes for flat-workspace prefix matching in `detachIssue`/`tmux`, non-runnable `--coord-runtime` commands without `--config`, socket-less `tmux list-sessions` inside `xtermDaemon`, local desktop reopening of finished reports (`xtermOwnerUi`/`tmux`/`terminal`) and `closeIdleConnections()`, distinguishing crashes from deliberate `q`/Ctrl-C stops (and keeping `coord status` read-only), and detecting direct merges to `<baseBranch>`.
- **Claude (`8725f0f40fd6865e9c58ed6665a2076c3f28b47f`)** caught the important flat-workspace exact-matching bug in `detachIssue.ts`/`tmux.ts`/`wipeIssue.ts`, but needs fixes for crash detection (foreground crashes and hosted non-zero uncaught crashes), immediate idle browser server exit after teardown plus local finished-report reopening, keeping `coord status` read-only and refusing to start over crashed agents without confirmation, accurate branch reporting in `reportClones` (without relying on `makeAgentClonesBaseReady({ dryRun: true })`'s issue-branch field), direct-merge detection without scanning every historical issue directory on unrelated commands, and rejecting mistyped keys in the interactive quit prompt.
