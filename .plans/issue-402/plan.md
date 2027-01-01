# Plan — issue 402: starting model and effort per agent

Coord already stores, freezes and passes a model for Grok, Copilot and OpenCode. This
plan extends that path to every agent and adds `effort` beside it. Coord always sends
the launcher the same two options, `--model <id>` and `--effort <level>`. The launcher
template translates them into each vendor's flags, because it is already the only place
those flags are recorded.

The first revision fixed the Codex value's type, the OpenCode check, Copilot's issue-mode
rules and the test commands. This one moves the bad-argument tests onto the Grok and Copilot
launchers, and states which launchers embed the shared help matcher. The file map is unchanged.

## What was measured

Installed CLIs on this machine, 2027-01-01. Help output unless noted.

| Agent | Version | Model | Effort |
| --- | --- | --- | --- |
| claude | 2.1.358 | `--model` | `--effort` |
| antigravity | 1.6.7 | `--model` | `--effort` |
| muse | 1.5.5 | `--model` | `--reasoning-effort` |
| grok / cursor | 2.0.31 | `--model` | `--reasoning-effort` |
| copilot | 1.0.129 | `--model` | `--reasoning-effort` |
| codex | 0.180.0 | `--model` | `-c 'model_reasoning_effort="<level>"'` (help marks `-c` deprecated) |
| opencode | 2.2.2 | only on `mini` and `run` | none |

- **Outdated launchers hide the problem.** A launcher from the current template, given a
  model and effort, passed neither to a stub Claude and reported nothing.
- **OpenCode is broken today when a model is set.** Bare `opencode --model x/y` exits 1
  with "Unrecognized flag: --model". In an isolated home with a stub provider,
  `opencode mini --standalone --model <id>` opened and showed the requested model instead
  of the configured default. The same check against OpenCode's background service gave
  only a blank screen, so service mode is unverified.
- **Codex needs a quoted value.** It parses the override as TOML. An unquoted `true` exits 1
  with "invalid type: boolean"; the same value in TOML quotes exits 0. An invented level
  also exits 0, so that command does not validate levels. No live Codex session was started.
- **Antigravity ids are single tokens.** `agy models` lists ids such as
  `gemini-4-neon-high` beside display names with spaces. The existing no-whitespace rule
  works if the owner uses the id.
- **The shell design works on Bash 3.2.** A prototype outside the repository covered the
  parser, the Codex quoting and the OpenCode check. It gave the right result for the
  installed OpenCode, an older help layout, a hung probe and help that only mentions
  `--model` in prose.

## Exact File List to be changed or deleted

No files are deleted.

### `src/state.ts`

- Add optional `effort` to `agentConfigSchema`, matching `^[A-Za-z][A-Za-z0-9_-]*$`.
  The vendor decides which levels exist.
- Accept `model` on claude, codex, antigravity, muse, grok/cursor, copilot and opencode.
  Accept `effort` on the same list without opencode. Compare through `agentSeat`, so
  cursor follows grok. Any other id is refused with a message listing the supported agents.
- For opencode the effort message says its interactive CLI has no effort option.
- Keep Copilot's rule against `auto` and OpenCode's provider/model rule.
- `startStateSchema` uses the same agent schema, so both values are frozen with no
  further change.

### `src/setupWorkspace.ts`

- Add `effort: "owner"` to `settingGroups`, which preserves it on reinstall as `model` is.
- Export the marker `# coord-start-settings-v1` beside the Grok and Copilot markers.

### `scripts/lib/launcher.sh`

**Shared parser**
- Add `launcher_settings`. It accepts `--model <value>` and `--effort <value>`, each at
  most once and in either order, and sets `coord_model` and `coord_effort`.
- Values must match the same patterns as the config schema. A missing, malformed or repeated
  option, or any other argument, stops the launch before the vendor starts.
- `write_launcher` copies it into every launcher and writes the marker. For claude, codex,
  antigravity and muse it calls `launcher_settings "$@"` before resolving the vendor. These
  four ignore arguments today; now they pass or refuse them.

**Vendor flags**
- `launcher_command` adds the flags from the table, each omitted when its variable is empty.
  Use `${coord_model:+--model "$coord_model"}`, which is safe in Bash 3.2 under `set -u`.
- Codex gets `-c` and then one argument with literal TOML quotes:
  `${coord_effort:+-c "model_reasoning_effort=\"$coord_effort\""}`. The effort pattern
  excludes quotes and backslashes, so the value cannot end the string early.

**Grok and Copilot**
- `launcher_prepare_grok` and `launcher_prepare_copilot` replace their own argument checks
  with `launcher_settings`. They collect the `model=` and `effort=` lines from `grok-launch`
  or `copilot-launch` and pass them through the same function, so a repeated or malformed
  saved line is refused too.
- The launch uses the saved values. A supplied value is only compared with them, and omitting
  it still applies the saved one.
- Grok, in both modes: a supplied value that differs from the saved one, or has no saved
  counterpart, stops the launch.
- Copilot in issue mode: the same rule for both settings. Today's fallback to a supplied
  model is limited to manual mode, so it can no longer hide a missing saved model from the
  completeness check.
- Copilot in manual mode: a supplied value is accepted when none is saved, and refused when
  it differs from a saved one. Hook conflict checks are unchanged.
- Without a coordinator installation, manual launches keep using the supplied values.
- Both pass `--reasoning-effort`.

**OpenCode**
- Move the option-line expression out of `launcher_check_grok` into `launcher_help_lists`,
  used by Grok's check and the new one. `write_launcher` must embed it in both the Grok and
  OpenCode launchers; without it, every Grok launch would fail its option check.
- Add `launcher_prepare_opencode`. It acts only when the first argument starts with `-` and
  `--model`, `--model=...` or `-m` appears before `--`. An explicit subcommand or directory is
  left alone, and a launch without a model runs no probe.
- It reads bare `--help` through the existing five-second `launcher_probe`. If that succeeds
  without listing `--model`, it reads `mini --help`. Only if that lists `--model` does the
  launcher run `opencode mini` with the original arguments.
- In every other case, including a failed or timed-out probe, it runs the command as given,
  so older releases keep working and the CLI reports its own errors.
- OpenCode's launcher also embeds `launcher_prepare_opencode` and `launcher_probe`, which only
  Grok's launcher receives today. The call goes in OpenCode's launch command, not in
  `prepare`, because setting `prepare` would drop the mailbox messages and warnings.

### `src/tmux.ts`

- `launchCommands` builds `--model` and `--effort` for any agent that has them, quoted with
  the existing `shellQuote`. An agent with neither keeps exactly today's command, including
  the unquoted path. Start, manual mode, dead-pane repair and the final-review restart all
  use this function.
- `resolveAgentLauncher` refuses a launcher without the marker when `effort` is set, or
  when `model` is set on claude, codex, antigravity or muse. The message says to run
  `coord install`. Agents that could already take a model keep working with their current
  launcher.

### `src/cli.ts`

- `prepareGrokLaunch` and `prepareCopilotLaunch` print `effort=<level>` when it is set:
  from the workspace config in manual mode, from the frozen issue state otherwise.
- `coord remote` needs no code. `remote-host` runs the ordinary command on the server,
  which reads the server's own config.

### `src/issueReport.ts`

- Keep the "Starting models:" line and add a matching "Starting effort:" line. Each appears
  only when at least one agent has that setting. `coord status` prints this report.

### Documentation

- `docs/setup-workspace.md`: one "Starting model and effort" section with the table above
  and a config example. It covers:
  - Codex's deprecated `-c` mechanism
  - OpenCode's lack of effort, and that a model opens its minimal interface on 2.x
  - that this was verified on 2.2.2 with a private server only, and that the default
    background service still needs an owner-attended check
  - Antigravity ids
  - the need to run `coord install` after upgrading
  - that a running issue keeps its frozen values, and that the owner can still switch
    mid-session
  - that a directly run launcher does not read the config, except for Grok and Copilot

  Also correct the OpenCode passage saying only it supports `model`, add `effort` to the
  preserved settings, and say in the remote section that these values belong in the
  server's workspace config.
- `docs/coord-driver.md`: mention both settings in the `agents[]` entry, the launcher
  refresh note and the Grok launch description.
- `README.md`: a short pointer to that section, including the remote-host rule.

### Tests

- `test/state.test.ts`
- `test/install.configuration.test.ts`
- `test/install.launchers.test.ts`
- `test/install.mailbox.test.ts`
- `test/tmux.test.ts`
- `test/cli.test.ts`
- `test/issueReport.test.ts`

## Exact file list to be created

None. Every change belongs in an existing file.

## Reuse and Scope

Reused code:

- `agentConfigSchema`, `agentSeat` and `isGrokSeat` for validation
- `settingGroups` and `agentSettings` for reinstall
- `resolveAgentLauncher`, `launchCommands` and `shellQuote` for delivery
- `launcher_command`, `write_launcher`, `launcher_probe`, the Grok option expression and both
  prepare functions for launch
- the line format that `grok-launch` and `copilot-launch` already print

Reused fixtures: `configuredWorkspace`, `generatedFiles`, `fakeGit`, `ensureBuilt`, the stub
vendor executables, the scripted tmux runner, the existing real-tmux reviewer test, and the
Grok, Copilot and remote-host CLI fixtures. No new Git repositories or clones are needed.

New shell functions, all in the existing template:

- `launcher_settings` replaces two copies of the same argument check, serves four more agents
  and also validates saved values.
- `launcher_help_lists` is moved code, shared so the expression is not copied.
- `launcher_prepare_opencode` holds the one check specific to OpenCode.

Out of scope: syncing config over `coord remote`, onboarding prompts for these values,
per-vendor lists of levels, switching a running session, and a new `coord doctor` finding.

## Tests

All cases extend existing tests or tables, and use stub executables unless noted.

1. `test/state.test.ts`: a table over the eight agent ids accepts a model, and accepts
   effort on all but opencode, in both config and frozen start state. It rejects an empty,
   option-like, spaced, quoted or control-character effort, and either setting on an unknown
   agent. The existing assertion that claude rejects a model is replaced.
2. `test/install.configuration.test.ts`: the existing "keeps overrides across two builds"
   table sets a model for every agent and effort for all but opencode.
3. `test/install.mailbox.test.ts`:
   - The generated Claude, Codex and Antigravity launchers run under `/bin/bash` in the
     existing manual-mode loop with both settings, asserting exact arguments. Codex's must
     contain the literal TOML quotes. The existing issue-mode runs still prove that omission
     changes nothing.
   - Through the Claude launcher, one run with an unknown option. The vendor must not start.
   - Grok: saved effort applies with and without matching arguments, which also runs the moved
     help matcher in the generated script. A mismatch, an effort with none saved, and a repeated
     saved line each stop before the vendor starts.
   - Grok, with valid saved output: the matching `--effort` pair given twice exits nonzero and
     leaves no vendor capture. Each pair is valid alone, so this catches a prepare function that
     forwards only the first one.
4. `test/install.launchers.test.ts`:
   - The Muse manual run adds both settings.
   - Copilot: the first issue run supplies both saved values, and the existing
     custom-launcher run omits them to show that saved values still apply. Two new refusals
     cover an effort with none saved, and a missing saved model when one is supplied. The
     existing manual run, with nothing saved, accepts both settings.
   - Copilot, with valid saved output: a matching `--model` pair followed by `--effort` with no
     value exits nonzero and leaves no vendor capture. The test removes the earlier capture
     first.
   - OpenCode: replace the three nested loops, eight runs today, with a table of eight runs.
     A 2.2.2-style stub in issue mode and an older-style stub in manual mode each run with and
     without a model. The other four are `--standalone -m`, an explicit `mini`, `--model` after
     `--`, and a failing `--help`. The stub records probes, so the runs without a model also
     prove that none happened. An issue run still prints its mailbox lines.
5. `test/tmux.test.ts`:
   - The literal-argument test adds one Claude dead-pane row with both settings and a model
     containing shell characters.
   - The existing Grok launch case, and the existing Copilot start and dead-pane case, add
     effort beside their runtime locations.
   - The existing real-tmux Antigravity review-token test gives the reviewer both settings and
     records the launcher's arguments after the restart. This covers the outer `if-shell`
     quoting, which a mocked run cannot parse.
   - Every stub launcher that receives these settings carries the new marker. The launcher
     validation test covers its absence: refused with settings, accepted without them.
6. `test/cli.test.ts`:
   - `grok-launch` and `copilot-launch` print the frozen effort after the config changes, and
     the current one in manual mode.
   - The remote-host test sets model and effort in the server's config, and checks them in
     the frozen issue state and in the agents passed to the manual session.
7. `test/issueReport.test.ts`: the starting-model case also expects the effort line. An agent
   with effort only produces the effort line and no "Starting models:" line. With neither
   set, both lines are absent.

During implementation, run `pnpm build` first because some system tests start the built CLI.
Then run `pnpm typecheck`, `pnpm lint` and every changed test file in full:

```sh
pnpm test:fast test/state.test.ts test/tmux.test.ts test/issueReport.test.ts
pnpm test:system test/install.configuration.test.ts test/install.mailbox.test.ts test/install.launchers.test.ts test/cli.test.ts
```

Both commands are needed: the default config excludes the four system files. They do not
depend on each other and can run at the same time once the build is done.

## Alternatives Rejected

- **Build vendor flags in TypeScript.** This splits vendor flags between two places, and the
  Grok and Copilot launchers would need to recognize vendor spellings.
- **Have each launcher read the workspace config.** A repaired pane could then pick up edited
  values instead of the issue's frozen ones.
- **Forward all arguments unchecked.** A typo or an extra permission flag would reach the
  vendor. Grok and Copilot already refuse this.
- **Validate levels per vendor.** Levels vary by model and release, so coord would reject
  valid new ones. The CLI remains the authority.
- **Send Codex an unquoted value.** Accepted words such as `true` would become another type.
- **Use a Codex profile file for effort.** Coord would have to write into the owner's Codex
  home. The `-c` override lasts for one launch.
- **Set OpenCode's model through `OPENCODE_CONFIG_CONTENT`.** This kept the full interface
  with a private server, but it could replace a value the owner already sets. It is also
  unverified with the default background service, which may not see the pane's environment.
- **Always use `opencode mini` for a model.** Releases without that command would treat
  `mini` as a project directory.

## Risks and Mitigations

- **Launchers from an earlier coord.** The marker check stops the launch before any branch or
  runtime change and names the fix. Configs without the new settings are unaffected. An
  outdated OpenCode launcher still fails visibly on 2.2.2 until `coord install` runs.
- **Unsupported level or model.** The vendor reports the error in the agent's pane, where
  output is kept after exit. Some CLIs may ignore a bad level, so the docs send owners to
  the vendor's own list.
- **Codex removes `-c`.** The launcher already needs it for two other settings. The use is in
  one line of the template and is documented as deprecated.
- **OpenCode's minimal interface differs from the full one.** It is used only when a model is
  requested and bare `opencode` cannot accept it, where 2.x currently fails to start.
  Service mode still needs an owner-attended check.
- **Slow OpenCode help.** Each probe is limited to five seconds and runs only with a model.
- **Direct launcher runs with extra arguments.** Claude, Codex, Antigravity and Muse
  launchers used to ignore them and will now refuse. The error lists the accepted options.
- **Older coord on a remote host.** Its strict schema rejects `effort`, so the server needs
  this version before its config uses the setting. The docs will say so.

## Conclusion

The change adds one config field and extends the existing model path to all supported
agents. Values stay frozen per issue, unset values leave launches unchanged, and unsupported
settings or outdated launchers fail with a clear message. It also repairs configured OpenCode
models on 2.2.2, which cannot start today.

## Review Dispositions

Every required change is incorporated. None is rejected or deferred.

### Required changes

| Change | Result | Where |
| --- | --- | --- |
| [ballot:antigravity#1] | Incorporated | Launcher, OpenCode: embedded probe, line-start matching, `-m` and non-leading options, both help screens, failed probes kept separate. Test 4. |
| [ballot:antigravity#2] | Incorporated | Launcher, vendor flags. The quotes are asserted in test 3. |
| [ballot:antigravity#3] | Incorporated | Launcher, Grok and Copilot. Saved lines go through `launcher_settings`, which refuses repeats. Tests 3 and 4. |
| [ballot:antigravity#4] | Incorporated | Commands at the end of Tests, with `pnpm build` first. |
| [ballot:antigravity#5] | Incorporated | Absent saved effort: tests 3 (Grok) and 4 (Copilot). Repeated option: test 3, Grok. Missing value: test 4, Copilot. Copilot delivery: test 5. Effort-only report: test 7. |
| [ballot:antigravity#6] | Incorporated | Documentation, setup guide list. |
| [ballot:codex#1] | Incorporated | Launcher, shared parser (same patterns as the config) and vendor flags. Test 3. |
| [ballot:codex#2] | Incorporated | Launcher, OpenCode, including the call placed so mailbox messages remain. Test 4. |
| [ballot:codex#3] | Incorporated | Launcher, OpenCode: no probe without a model, subcommands left alone, scanning stops at `--`. Test 4 and the setup guide. |
| [ballot:codex#4] | Incorporated | Launcher, Grok and Copilot: saved values are authoritative and the fallback is manual only. Tests 3 and 4. |
| [ballot:codex#5] | Incorporated | Tests 3 and 4. The repeated option is checked once through Grok's launcher and the missing value once through Copilot's. Both reach the shared parser. |
| [ballot:codex#6] | Incorporated | Test 5. |
| [ballot:codex#7] | Incorporated | Test 7. |
| [ballot:codex#8] | Incorporated | Commands at the end of Tests. |
| [ballot:claude#1] | Incorporated | Launcher, vendor flags. Test 3. |
| [ballot:claude#2] | Incorporated | Commands at the end of Tests. |
| [ballot:claude#3] | Incorporated, and extended | Launcher, OpenCode. The other two ballots also asked for the `mini --help` check and more option positions, so both are included. Test 4. |
| [ballot:claude#4] | Incorporated | Launcher, Grok and Copilot. Tests 3 and 4. |
| [ballot:claude#5] | Incorporated | Tests 3 and 4, with the repeated option on Grok's launcher and the missing value on Copilot's. |
| [ballot:claude#6] | Incorporated | Test 5. |
| [ballot:claude#7] | Incorporated | Test 7. |
| [verification-1:codex#1] | Incorporated | Test 3, the repeated matching `--effort` pair on Grok's launcher. Test 4, the matching `--model` pair followed by a valueless `--effort` on Copilot's. Both use valid saved output, and check for a nonzero exit and no vendor capture. They replace the two Claude runs, so the number of runs is the same. |

### Review from claude, `4b632af6bf3f53a42f4c854caf4f81a90d285ae9`

- M1, test command: incorporated in Tests.
- M2, unquoted Codex effort: incorporated in the launcher's vendor flags.
- M3, Copilot effort in manual mode: incorporated in the Grok and Copilot rules.
- C1 to C5 and A1 to A6 concern the other two plans. This plan already had the marker check,
  open effort levels, the driver guide and an exact file map.

### Review from codex, `1f1386eabe8699cd81805a2b6ae330c435018a6e`

- Finding 1, Codex effort as a string: incorporated in the launcher's vendor flags.
- Finding 3, probe missing from the generated script, and failed probes treated as empty help:
  incorporated in the OpenCode section.
- Finding 6, system test files: incorporated in Tests.
- Findings 2, 4, 5, 7 and 8 concern the other plans. Three also shaped this one: older OpenCode
  releases (2), the line-start expression (4) and the real-tmux reviewer check (7).
- Its conclusion asks for the marker in configured stubs: incorporated in test 5.

### Review from antigravity, `aef1800772656325eca825d97d6c8dd4b1ca283e`

- Claude finding 1, OpenCode routing: incorporated in the OpenCode section, all three parts.
- Claude finding 2, Copilot fallback and repeated saved lines: incorporated in the Grok and
  Copilot rules.
- Claude finding 3, unquoted Codex effort: incorporated in the launcher's vendor flags.
- Claude finding 4, missing tests: incorporated in tests 3, 4, 5 and 7. The repeated and
  valueless options now run through the Grok and Copilot launchers themselves.
- Its findings on the Codex and Antigravity plans do not apply here. Its note that an agent
  without settings must keep the unquoted command is now stated under the tmux changes.

### First verification round, `2e7361c2b090eb350d1eff896d1b15bc43353562`

- Codex asked for one change, listed above as [verification-1:codex#1].
- Antigravity approved with no changes.
- Claude approved and noted that Grok's launcher must embed `launcher_help_lists`. The
  OpenCode section now says so, and the Grok runs in test 3 depend on it.
