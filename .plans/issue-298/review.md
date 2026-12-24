# Issue 298 plan review

## Findings

### Codex — `efedbd4e5fd62a6de672fc14309f5eb57ccc8a36`

1. **Reuse and Scope, steps 2 and 4, checks the executable and then runs it interactively.** The selected Cursor CLI must remain the host in the tmux pane. With the active host switch described in Claude's findings 2–3, Cursor 2026.12.10 passes both noninteractive probes, then starts the Grok alias when all three streams are terminals. Grok rejects the mailbox again. The installed build's host-switch code confirms the TTY condition and the handoff guard. Set `CURSOR_AGENT_HOST_HANDOFF=1` for Cursor's interactive exec paths only. Extend the dual-alias launcher fixture so the selected stub would hand off unless guarded, and assert the four grants reach Cursor and the Grok stub receives no interactive call.

2. **Step 4 passes the selected path to tmux while retaining the existing foreground check.** A ready Cursor pane must be eligible for automatic delivery under the installed `harnessProcess` value of `agent`. When tmux reports the selected basename `cursor-agent`, `harnessLooksReady` accepts only `agent` or `node` for that setting, so the gate at `src/tmux.ts:1731` returns `foreground-mismatch` and withholds the action. Include Claude's narrow alias check and readiness assertion.

### Claude — `da0a7ee156077a0a2e4f77fbf3a31f4ba5b82674`

3. **Reuse and Scope claims sharing the resolver guarantees the same executable.** The checked selection must reach the updater and the pane, and the final check must cover what the updater leaves installed. With a compatible owner PATH and an older tmux server whose PATH resolves both aliases to Grok, the two calls to `launcher_environment` can choose different programs. The pane check then fails after teammates have started. Similarly, an updater that relinks `agent` to Grok leaves the current version loop at `src/cli.ts:212–220` recording a successful Grok version. Carry the absolute invocation path through maintenance and generated launch, validate it again after updates and refuse stale generated launchers that ignore the selection. Cover a changed link and a different pane PATH.

4. **The proposed preflight accepts a date prefix and continues on every failure except status 3.** Fresh startup must establish that Cursor supports the required sandbox arguments before starting the team. A date-stamped executable missing `--add-dir` passes both checks, then exits in its pane. A timed-out probe returns 124 and even permits the unchecked updater to run. Require successful identity and advertised option checks or stop with path, version if available and remediation. Preserve ordinary updater warnings when the installed CLI still passes. With a mandatory check, add `test/onboard.test.ts` to the map and adapt its runner along with `successfulStartGit`. The former returns exit 1 for unknown commands and its default-roster test starts Cursor twice.

5. **Tests lists bare Vitest runs for the install and CLI suites.** The focused commands must collect the proposed cases. The default configuration excludes both files, so those two runs find no tests. Use `pnpm test:system test/install.test.ts test/cli.test.ts test/onboard.test.ts` and `pnpm test:fast test/tmux.test.ts`.

6. **The file list and conclusion specify eight files.** The extracted approval scope must contain only intended edits. Running `extractApprovedPaths` on the bound plan returned 14 entries. The three build identifiers, `coord.cursorExecutable`, `io.env` and the generated `start-cursor.sh` become extra authorized root paths. Move incidental dotted tokens into Reuse and Scope or remove their backticks, then compare the extracted list with the revised file map.

## Conclusion

Revise before implementation. Use the Codex plan's checked path, post-update validation and scoped launcher tests with Claude's interactive handoff protection and foreground alias. Both plans reuse the launcher template, startup runner and existing fixtures, preserve the sandbox and team lifecycle, and need no new files or dependencies. The tests target the issue directly. The Codex map extracts exactly its eight intended paths. Claude's isolated login-screen result establishes a useful boundary for the handoff fix. Signed-in mailbox and ballot writes remain unverified.
