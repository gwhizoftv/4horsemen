# Issue 298 — Verify Cursor before starting the team

On the affected machine, both Cursor command names resolve to Grok. Even a direct launch of the original Cursor binary can hand the terminal back to Grok. Check which command will run, stop an incompatible start early and keep Cursor in control of its pane.

## Exact File List to be changed or deleted

- `scripts/lib/launcher.sh` — select and verify Cursor in the shared launcher code, mark the current template and guard interactive execution.
- `src/cli.ts` — check the selected roster before startup effects, protect Cursor maintenance and validate its final version.
- `src/tmux.ts` — recognize the Cursor executable's alternate foreground name.
- `test/install.test.ts` — exercise both aliases, owner selection, host handoff and scoped grants in the generated script.
- `test/cli.test.ts` — cover early refusal, stale launchers, maintenance and version recording.
- `test/onboard.test.ts` — update the default-roster runner fixture for mandatory Cursor checks.
- `test/tmux.test.ts` — extend the existing readiness assertions.
- `docs/coord-driver.md` — document selection, maintenance, launcher refresh, diagnostics, retry and a live smoke check.

No deletions.

## Exact file list to be created

None. The existing shell template, CLI runner, readiness helper and test suites cover the change.

## Reuse and Scope

### 1. Select and verify Cursor in one place

In `launcher_environment`, read `git config --local --get coord.cursorExecutable` only for Cursor, before product nvm setup. A present value must be an absolute path to an executable regular file. Distinguish an unset key from an empty or invalid selection. Never fall back on an invalid selection. With no key, retain `launcher_executable`'s `agent` default, coordination Node bin and PATH precedence and product-pin fallback. Preserve `coord.cliEntry`, shebang handling and the product PATH for interactive children. Retain the absolute vendor path for reporting even when `coord_agent_cmd` starts with an interpreter. Pass arguments as quoted array elements.

Document the owner commands in the driver guide. Choose a compatible installed Cursor binary with `git -C "/path/to/app-cursor" config --local coord.cursorExecutable "/absolute/path/to/cursor-agent"`. Restore discovery with `git -C "/path/to/app-cursor" config --local --unset coord.cursorExecutable`. The owner manages the key and selected build. Making this selection leaves global symlinks alone.

Add one Cursor check beside `launcher_environment`. Source it from the existing maintenance shell library and embed it with `declare -f` in Cursor's `write_launcher` output. Run the resolved command array with stdin closed to interaction for both probes. Require a successful `--version` whose first nonblank line is a Cursor date and nonempty build identifier, such as `2026.12.10-bbb5732`. Reject a Grok or unified version even if it advertises both flags. Require successful `--help` with the two distinct option tokens `--sandbox` and `--add-dir`. Ignore help descriptions, wrapping and branding. Keep probe output separate from interactive output and return only the verified version for the snapshot.

### 2. Check a fresh start before changing clones

For both `coord start N` and the first `coord N`, check Cursor only when it belongs to the resolved roster. At the top of `startIssue`, after the existing manual-session guard and `resolveAgentLauncher` loop, inspect the confined Cursor launcher and run the first compatibility check. This precedes mailbox creation, GitHub lookup, `prepareAgentIssueBranches` and every agent's updater.

Mark the new generated Cursor template. Recognize the previous generated `start-cursor.sh` by its combined template signatures, including its `launcher_environment "cursor" "agent"` call, managed grant construction and Cursor exec lines. Refuse that stale template without the new selection and handoff protection even when a compatible local key is set. Name the launcher and advise `coord install` or re-onboarding before retry. A missing marker alone cannot identify a custom launcher. Keep custom launcher arguments unchanged. Both `writeAgentLauncher` and post-merge regeneration already call `write_launcher`.

Reuse the Bash setup in `updateAgentVersions`, the injected `ProcessRunner`, the Cursor clone as cwd, `io.env` and the existing bounded version-probe timeout. Keep setup chatter out of captured version stdout. Treat discovery, invalid selection, Node selector, spawn, timeout, nonzero probe, missing option and malformed or empty result failures as fatal to startup. Keep these errors outside the updater's warning catch. Capture the invocation path and available symlink target before probing, then the observed version before checking help. Surface these details on failure, or name the unresolved command and explain unavailable values. Include the failing requirement, the clone-local selection command and retry steps.

### 3. Verify the command used during maintenance

Branch preparation can change the product Node pin. At Cursor's normal update turn, run the same bounded check in the prepared clone before invoking any Cursor updater. For this check only, return an explicit skip indication for a verified owner selection or the verified absolute vendor path for discovery. Skip the automatic update for an owner selection and explain why. For discovery, supply the path literally as the existing executable operand to the maintenance shell, preserving the Node wrapper and updater timeout. Never substitute a different command between this check and the update.

After all updaters finish, use the same mandatory check for Cursor's entry in the version loop. Resolve afresh to catch an updater that retargeted the link. Store only the resulting version line in `agentVersions`. Refuse an incompatible result before `createIssueRuntime`, mirror or tmux effects. An ordinary updater failure still warns and allows startup if the installed CLI passes verification. Keep all other vendors' maintenance order and error policy. Attach, resume, numeric continuation, recovery and manual mode do not run maintenance or replace the snapshot.

### 4. Keep the selected host in the pane

The generated launcher resolves the local key or PATH through the same helper and verifies the command again before interactive launch, including direct launches and repairs. In `launcher_command` export `CURSOR_AGENT_HOST_HANDOFF=1` only in Cursor's interactive branch before either exec. Comment that a TTY and an active switch record can send an otherwise verified build back to Grok. Preserve `--sandbox enabled` and the four separate `coord_grant` pairs for the current Cursor completion drop, private responses, issue inputs and worktrees. Preserve manual no-grant behavior and the Git shim. Never broaden grants or retry without sandboxing.

In `harnessLooksReady`, accept `cursor-agent` alongside `agent` and `node` only when the expected process is `agent`. Keep the existing tmux launch interfaces, delivery gates, hooks, session lifecycle and runtime schema. No new dependency or path argument is needed.

## Tests

1. **Generated launcher.** Extend the completion mailbox fixture in `test/install.test.ts` using `product("plain")`, `installOnce`, `git`, an isolated HOME and bin directory, and `/bin/bash`. Link both names to one logging Grok stub that advertises both options. Without a selection, require a nonzero exit naming the path, version and correction. Set the local key to a Cursor stub in a path containing spaces that would hand off unless guarded. Assert it receives `CURSOR_AGENT_HOST_HANDOFF=1`, sandbox enabled and exactly the existing four ordered grants. The Grok stub must receive no interactive call and both symlinks must remain unchanged. Check invalid selection without fallback. Retain manual, peer-exclusion and other vendor assertions.
2. **Startup and maintenance.** Extend `test/cli.test.ts` using `setup`, `successfulStartGit`, `fakeLoop`, `fixtureGit`, `writeAgentLauncher`, `runArgv` and the same-installation stubs. Exercise both fresh entry points. An initial collision, a dated stub missing a required token, a failed or timed-out check, and a stale generated launcher with a valid selection must return exit 2 before branch preparation or any updater. Assert useful diagnostics, no issue directory or issue mailbox and no `startEffects`. Include success with reworded help and a selected build that skips update and records its version.
3. **Changed resolution.** In the same maintenance fixture, change the resolved target before Cursor's update turn and assert Grok is never updated. Have a compatible updater retarget the alias to Grok and require refusal before runtime or launch. Preserve the existing ordering, Node selection, recovery and warning assertions, including a failed updater followed by successful verification. Adapt the CLI fake runners, including the leftover-session and unreadable-issue cases, to answer the earlier check without masking their intended errors. Update the `runner` in `test/onboard.test.ts` for Cursor starts. Keep all probes independent of host vendor installations.
4. **Readiness.** Add one assertion beside the existing process checks in `test/tmux.test.ts` that `harnessLooksReady("cursor-agent", "agent")` succeeds.

During implementation run `pnpm test:system test/install.test.ts test/cli.test.ts test/onboard.test.ts` and `pnpm test:fast test/tmux.test.ts`. The coordinator owns the configured final `pnpm run check` at the approved commit.

## Alternatives Rejected

Renaming the command still selects Grok when both aliases share a target. Automatically choosing a version directory overrides the owner's selection. A version check alone misses unsupported options and the interactive switch. A pane-only refusal starts the other agents too early. Disabling the sandbox or widening its grants defeats the mailbox and ballot boundaries.

## Risks and Mitigations

- The handoff variable is internal to Cursor. Its behavior was verified only on the 2026.12.10 build, up to the login screen. Document a disposable, signed-in consensus run with an external mailbox. Confirm Cursor stays in the pane, joins, writes its completion marker and submits a private ballot under sandboxing. Real sandboxed writes remain unverified until that check succeeds.
- A future CLI could change its version format or option names. Report what failed and how to choose a compatible build. Refresh existing generated launchers during upgrade because post-merge only replaces missing launchers.

## Conclusion

An incompatible Cursor selection stops fresh startup before the team launches. The owner can select a compatible build per clone, and the interactive guard keeps the verified host in control with the existing scoped access.

## Review Dispositions

Reviewed the selected Codex plan `efedbd4e5fd62a6de672fc14309f5eb57ccc8a36` against the Claude review `f72823e7a1ac1f3bdc4cbbfad0091fab7702dbf3`, the Codex review `1ce12c2924ec231dce76aa73d9c9bcc5ecfbcca6` and both ballots at `0ab653a1b31f6281d6480dfe4a9b3d019e2595a6`.

- [ballot:claude#1] Incorporated Claude X1 and Codex finding 1 in step 4 and Risks. The guard covers both interactive exec paths and its verified build and limitations are explicit.
- [ballot:claude#2] Incorporated the handoff regression in test 1, including the exact grants and absence of an interactive Grok invocation.
- [ballot:claude#3] Incorporated Codex finding 2 in step 4 and test 4 with the narrow foreground alias.
- [ballot:claude#4] Incorporated Claude X2. Rejected the tmux path transport portion of Codex finding 3. In isolated tmux 3.7b checks both new-window and respawn-pane used the client's PATH despite a different server PATH. Removed the private flag, launch plumbing, NUL-delimited transport and corresponding argument test. Step 4 repeats verification in the actual pane.
- [ballot:claude#5] Incorporated Claude X3 in steps 2–3 and tests 2–3. Early refusal precedes branch changes and all updates. Final verification precedes runtime creation.
- [ballot:claude#6] Incorporated Claude X4 in step 1 and test 2. Date and build identify the host. Help prose is irrelevant.
- [ballot:codex#1] Incorporated Claude C4 and Codex finding 4 in steps 2–3 and tests 2–3. Mandatory check failures stop startup while recoverable updater failures still warn.
- [ballot:codex#2] Incorporated the capability portion of Codex finding 4 in step 1 and test 2. Both option tokens are required even with a matching version.
- [ballot:codex#3] Incorporated Claude C3 and the changed-target portion of Codex finding 3 in steps 3–4 and test 3. Check the prepared clone's command before update and resolve again after updates.
- [ballot:codex#4] Incorporated Claude C2 and the stale-launcher portion of Codex finding 3 in step 2 and test 2. Recognizable old generated scripts require refresh. Custom launcher arguments remain untouched.
- [ballot:codex#5] Incorporated Claude C1, the fixture portion of C4 and Codex finding 5 in the file map and Tests. The system and fast commands select the correct suites.
- [ballot:codex#6] Incorporated Codex finding 6 in the eight-file map. Keep incidental dotted identifiers out of extracted scope and check `extractApprovedPaths` against the list.
- Both reviews' live verification limitation is recorded in Risks. The signed-in smoke check is deferred to an implementation with a compatible authenticated installation. An isolated login screen cannot establish mailbox or ballot writes.
