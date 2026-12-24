# Review of issue 298 plans

Reviewed pins:

- codex: `efedbd4e5fd62a6de672fc14309f5eb57ccc8a36`
- claude: `da0a7ee156077a0a2e4f77fbf3a31f4ba5b82674` (my own plan)

## Findings

### Codex plan

**X1. Blocking: the selected Cursor binary still launches Grok on the affected machine.**

- Claim: Reuse and Scope 1, 2 and 4. Selecting the original executable, checking
  `--version` and `--help`, then executing it with the existing flags launches
  Cursor.
- Rule: the process that owns the pane after launch must be Cursor, not only the
  process that answers the noninteractive probes.
- Failure: Cursor 2026.12.10 reads `~/.cursor/grok-switch.json` at startup. With
  an active record and a TTY, a launch invoked as `cursor-agent` spawns
  `~/.local/bin/cursor-agent`, which is Grok here. Probes have no TTY and pass.
  I reproduced this with an isolated `HOME`, a copied record with rewritten
  paths, and stub Grok launchers: the 2026.12.10 binary with
  `--sandbox enabled --add-dir <dir>` printed "Starting the Grok CLI" and
  executed the stub. Following the plan, the owner sets the key, every check
  passes, the team starts, and Cursor's pane fails with the issue's original
  error. The plan's shell stubs do not model a handoff, so its tests stay green.
- Smallest correction: export `CURSOR_AGENT_HOST_HANDOFF=1` in the Cursor case
  of `launcher_command`, and assert it in the install test. In the same isolated
  setup this showed the Cursor login screen and never executed the stub. The
  variable is internal to Cursor, so record that risk.

**X2. Major: the tmux path handoff is based on a failure that does not occur.**

- Claim: Reuse and Scope 4. The validated path must travel through
  `defaultStartEffects`, `startSession`, `launchAgent` and a private
  `--coord-cursor-bin` argument because "an old tmux server's PATH" could select
  another host.
- Rule: do not extend working launch interfaces without a requirement or a
  demonstrated baseline failure.
- Failure: on tmux 3.7b I started a server with one PATH, then ran `new-window`
  and `respawn-pane` from a client with another. Both panes received the
  client's PATH, although the server's global PATH was unchanged. `launchAgent`
  uses `respawn-pane`, so preflight and pane already share PATH. The plan adds a
  parameter across three layers, a private launcher protocol, NUL-delimited
  result parsing and a tmux test for no reproduced benefit. Repairs and direct
  launches do not receive the argument, so it also creates two ways to resolve
  the executable.
- Smallest correction: remove the handoff. The launcher already resolves the
  same clone-local key and repeats the check. This also removes the
  `src/tmux.ts` launch change and its test.

**X3. Moderate: refusal comes after avoidable effects.**

- Claim: Reuse and Scope 3. The check runs after branch preparation, and "before
  its updater" within the existing roster-order update loop.
- Rule: an incompatibility knowable from local state should be reported before
  start changes clones or other installations.
- Failure: with `--agents codex,claude,cursor`, start switches all three clones
  to issue branches and runs the Codex and Claude updaters, each allowed three
  minutes, before reporting a Cursor link that was wrong from the beginning.
- Smallest correction: run the first check beside the `resolveAgentLauncher`
  loop at the top of `startIssue`. Keep the plan's recheck after updates.

**X4. Minor: requiring help text adds a refusal path without distinguishing hosts.**

- Claim: Reuse and Scope 2. Compatibility requires identity text and parsed
  `--sandbox` and `--add-dir` options from `--help`.
- Rule: each compatibility test should separate a supported host from an
  unsupported one.
- Failure: Grok advertises `--add-dir`, and the version already separates every
  installed host: `grok 2.0.25 ...` against `YYYY.MM.DD-<build>`. All three
  installed Cursor builds list both flags. A reworded or hidden option would
  stop every start, though the CLI still works.
- Smallest correction: use the version as the gate. If a capability check is
  kept, limit it to the two option tokens and omit prose identification.

**Strengths to keep.** The recheck after updates, refusal of stale generated
launchers, fail-closed treatment of a missing Cursor CLI, clone-local selection,
skipping updates for a selected executable, and correct `test:system` /
`test:fast` commands. It creates no files, and its tests extend existing suites.

### Claude plan

**C1. Major: two of the three focused test commands run no tests.**

- Claim: Tests, Commands. `pnpm exec vitest run test/install.test.ts` and
  `pnpm exec vitest run test/cli.test.ts` are the development checks.
- Rule: a plan must name commands that execute the named tests.
- Failure: both files are excluded by the default `vitest.config.ts`. I ran the
  install command: "No test files found, exiting with code 1". `test/cli.test.ts`
  is in the same exclude list.
- Smallest correction: `pnpm test:system test/install.test.ts test/cli.test.ts`
  and `pnpm test:fast test/tmux.test.ts`.

**C2. Major: an upgraded coordinator can still start the team with an old launcher.**

- Claim: Risks. Existing launchers lacking the check and guard are handled by
  documentation and the diagnostic.
- Rule: an incompatible Cursor launch must be refused before the team starts.
- Failure: the owner upgrades and sets `coord.cursorExecutable` without running
  `coord install`. Preflight uses the new shell library and passes, so no
  diagnostic appears. The old `start-cursor.sh` ignores the key, launches Grok
  from PATH, and Cursor's pane exits after the other agents have started. That is
  the reported failure.
- Smallest correction: adopt Codex's stale-template refusal in preflight, with
  `coord install` as the remedy. Leave custom launchers alone.

**C3. Major: an update can change the executable after the only pre-start check.**

- Claim: `src/cli.ts`. One preflight runs before updates; maintenance then
  records whatever `--version` returns.
- Rule: compatibility must hold for the executable that will launch.
- Failure: `agent` passes preflight, `agent update` leaves the link pointing at
  the unified host, and start records a Grok version and launches the team. Only
  the pane's own check then refuses.
- Smallest correction: require the final Cursor `--version` result to pass the
  same check before `createIssueRuntime`, as Codex proposes.

**C4. Moderate: a missing Cursor CLI still starts the team.**

- Claim: `src/cli.ts`. Only status 3 is fatal; a missing CLI or rejected Node
  selector warns and continues.
- Rule: a Cursor launch already known to be impossible should be reported before
  the team starts.
- Failure: with no `agent` on PATH, preflight knows the launcher will exit 1, but
  start proceeds and the run pauses on a `harness-gone` hold for Cursor.
- Smallest correction: treat any failed Cursor preflight as fatal and answer the
  probe in the existing runner fixtures, including `test/onboard.test.ts`, which
  must then join the file list. Other vendors keep warn-and-continue.

**Strengths to keep.** The handoff finding and guard, the check before any
effect, version-based identity, and unchanged tmux launch interfaces. It creates
no files.

### Shared limitation

Neither plan proves that a signed-in Cursor session can write to the external
mailbox and response directories under its sandbox. My isolated run reached only
the login screen. Both plans correctly call for one live check; it should be
reported as outstanding until performed.

## Conclusion

Neither plan should be implemented unchanged. Codex's plan has the stronger
startup gate, but X1 leaves the reported failure in place on the affected
machine. My plan fixes the launch, but C1 to C4 must be corrected.

Recommended basis: the Claude plan, with these changes:

1. Use the working `test:system` and `test:fast` commands (C1).
2. Refuse stale generated Cursor launchers in preflight (C2).
3. Recheck Cursor after updates and before runtime creation (C3).
4. Make any failed Cursor preflight fatal, adding `test/onboard.test.ts` to the
   file list for its fixture (C4).
5. Do not add Codex's tmux path handoff (X2) or help-text identity check (X4).

If Codex's plan is selected instead, X1 is a required change and X2 and X3
should be applied. Both plans stay within the issue, reuse the existing resolver
and fixtures, and create no files.
