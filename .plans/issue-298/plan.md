# Issue 298 — Check the Cursor executable before starting the team

Both `agent` and `cursor-agent` can point to the same Grok host. Today the coordinator can run that host's updater, record its version as Cursor's and start the other panes before Cursor rejects the first external directory. Check the executable before updating it and carry the checked path through to launch.

## Exact File List to be changed or deleted

- `scripts/lib/launcher.sh` — share Cursor selection and compatibility checks between maintenance and generated launchers. Keep the sandbox and scoped grants.
- `src/cli.ts` — enforce the Cursor check on fresh starts and pass the selected path to startup effects.
- `src/tmux.ts` — deliver that path literally to the generated Cursor launcher.
- `test/install.test.ts` — exercise both aliases and the explicit selection with the real generated launcher.
- `test/cli.test.ts` — verify refusal before startup, maintenance order and successful version capture.
- `test/onboard.test.ts` — teach the existing fake runner to answer the Cursor check for default-roster starts.
- `test/tmux.test.ts` — check the exact path passed into a pane.
- `docs/coord-driver.md` — document selection, compatibility failures, launcher refresh and retry.

No deletions.

## Exact file list to be created

None. The existing launcher template, startup path and test fixtures cover this change.

## Reuse and Scope

1. **Select one executable.** In `launcher_environment`, only for Cursor, read the optional clone-local Git key `coord.cursorExecutable` in the Cursor clone, alongside the existing `coord.cliEntry` lookup. Document setting it with `git -C "/path/to/app-cursor" config --local coord.cursorExecutable "/absolute/path/to/cursor-agent"` and restoring discovery with `git -C "/path/to/app-cursor" config --local --unset coord.cursorExecutable`. A set value must name an absolute, executable regular file. Reject empty, relative, missing and unusable selections without falling back. Otherwise keep `launcher_executable`'s default `agent`, existing Node-bin/PATH order, product-pin fallback and shebang handling. Keep the absolute vendor path separate from the interpreter in `coord_agent_cmd`. Never evaluate path text as shell code.

2. **Check the selected command.** Add one Cursor-specific shell helper beside `launcher_environment`. Source it for maintenance and embed it with `declare -f` in `write_launcher` for Cursor. Use the resolved command array with closed stdin for `--version` and `--help`. Require a successful nonblank version and Cursor Agent identification in help with actual options for `--sandbox` supporting `enabled` and `--add-dir`. Accept Cursor's bare date-and-build version. Reject Grok or a unified-host version explicitly, even when help lists both flags. Keep probes out of interactive argv and normal version stdout. On refusal, report the absolute invocation path, symlink target where available, observed version or why unavailable, failed requirement and the clone-local selection command. If discovery fails, name the missing command. Show how to check the replacement and retry.

3. **Gate fresh startup.** Use the selected roster in `startIssue` and the existing `updateAgentVersions` Bash runner in the clone, after branch preparation and before `createIssueRuntime`. Both `coord start N` and the first `coord N` take this path. Run the Cursor check before its updater and repeat it as its final version read after all updates. Use `ProcessRunner` with `io.env` and the existing five-second probe timeout. Return the absolute path, selection source and version as separate NUL-delimited fields, with setup chatter redirected. Propagate failed, timed-out or malformed checks as startup errors outside the warning-only maintenance catch. Emit the path before probing and the version before checking help into captured diagnostics so they survive timeouts.

   Treat an explicit selection as owner-maintained and skip its updater to keep a chosen version and global links intact. For normal discovery, run the existing updater on the checked path, retain its warning policy, and recheck that path in case the update changed its target. Keep all other agents' ordering and failure handling. Save only the final version in `agentVersions`. No Cursor on the roster means no Cursor probe. Leave attach, resume and recovery free of maintenance.

4. **Launch the checked path.** Pass the validated absolute path as an optional fresh-start value through `defaultStartEffects`, `TmuxController.startSession` and `launchAgent`. Use the existing `shellQuote` pattern for the launcher and a private `--coord-cursor-bin` argument, consumed only by the generated Cursor script before resolution. This prevents an old tmux server's PATH from selecting another host. Keep custom launcher argv unchanged. Mark the new generated Cursor template, recognize the previous generated template by its existing launcher setup and Cursor exec lines, and refuse stale generated copies before launch with a `coord install` or re-onboarding remedy. Both `writeAgentLauncher` and post-merge regeneration already use `write_launcher`.

   Recheck the selected command before interactive exec, including direct launches and pane repairs, which use the same clone-local key when no path is handed in. Apply the same validation to a handed-in path. Keep `launcher_command`'s automated `--sandbox enabled` and the four separate `coord_grant` pairs for Cursor's completion drop, private responses, issue inputs and worktrees. Never retry with a weaker sandbox or wider grants. Preserve manual no-grant behavior, the Git shim and the existing Node/product PATH split. No changes to roster selection, lifecycle, hooks, runtime schema or dependencies.

## Tests

- Extend the completion mailbox test in `test/install.test.ts` using `product("plain")`, `installOnce`, `git`, the isolated bin directory and `/bin/bash`. Symlink both names to one logging host that prints the issue's Grok version and advertises both flags. Assert a nonzero exit with path, version and remedy, and no interactive invocation. Set the local key to a compatible fixture under a path containing spaces. Assert only that fixture launches with exactly the existing four ordered grants and sandbox enabled. Check an invalid override fails without fallback. Preserve manual and peer-exclusion assertions.
- In `test/cli.test.ts` reuse `setup`, `successfulStartGit`, `fakeLoop`, `runArgv` and the same-installation fixture. Exercise the real maintenance script with isolated stubs. Cover an initial collision, missing grant support in help and an updater switching to the unified host. Require exit 2, no update of Grok, no `startEffects`, issue directory or issue mailbox. For a compatible explicit selection check that it skips the updater, that startup effects receive the exact path and that the snapshot contains the version. Check the previous generated template gives the refresh remedy. Adapt the existing ordering and recovery tests and the `runner` in `test/onboard.test.ts` for the probe contract. Keep tests independent of host vendor installations.
- In `test/tmux.test.ts` reuse `commandsIn` and the OpenCode literal-argument test pattern. Execute the captured respawn command against a stub with a path containing quotes and spaces. Verify one intact path reaches Cursor alone.
- During implementation run `pnpm test:system test/install.test.ts test/cli.test.ts test/onboard.test.ts` and `pnpm test:fast test/tmux.test.ts`. The coordinator owns the configured final `pnpm run check` at the approved commit.

## Alternatives Rejected

Changing the command name leaves both aliases pointing at Grok. Scanning installed versions could silently choose an obsolete build. Disabling sandboxing, broadening grants or removing the external roots defeats the mailbox and ballot boundaries. A pane-only check would still let the wrong updater run and the other agents start.

## Risks and Mitigations

- Help text can change. Match option tokens and Cursor identity independently of wrapping or a specific build. Include the version and failed capability in the error. Refresh generated launchers after upgrading because a pull only regenerates missing scripts.
- Vendor metadata establishes identity and advertised features. It cannot prove live sandbox writes. Document a smoke check in a disposable workspace with the external mailbox, confirming Cursor joins, writes its completion marker and submits a private ballot while sandboxing remains enabled. Keep automated tests local and deterministic.

## Conclusion

An incompatible Cursor selection stops a fresh run before any team pane starts. The owner can select a compatible executable for this clone without changing shared symlinks, and the generated launcher uses that selection with the existing scoped access.
