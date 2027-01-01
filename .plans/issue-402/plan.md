# Plan — issue 402: starting model and effort per agent

Coord already stores, freezes and passes a model for Grok, Copilot and OpenCode. This
plan extends that path to every agent and adds `effort` beside it. Coord always sends
the launcher the same two options, `--model <id>` and `--effort <level>`. The launcher
template translates them into each vendor's flags, because it is already the only place
those flags are recorded.

## What was measured

Installed CLIs on this machine, 2027-01-01. Help output unless noted.

| Agent | Version | Model | Effort |
| --- | --- | --- | --- |
| claude | 2.1.358 | `--model` | `--effort` |
| antigravity | 1.6.7 | `--model` | `--effort` |
| muse | 1.5.5 | `--model` | `--reasoning-effort` |
| grok / cursor | 2.0.31 | `--model` | `--reasoning-effort` |
| copilot | 1.0.129 | `--model` | `--reasoning-effort` |
| codex | 0.180.0 | `--model` | `-c model_reasoning_effort=<level>` (help marks `-c` deprecated) |
| opencode | 2.2.2 | only on `mini` and `run` | none |

- **OpenCode is broken today when a model is set.** Bare `opencode --model x/y` exits 1
  with "Unrecognized flag: --model". In an isolated home with a stub provider,
  `opencode mini --standalone --model <id>` opened and showed the requested model instead
  of the configured default. The same check against OpenCode's background service gave
  only a blank screen, so service mode is unverified.
- **Codex accepts the override.** `codex -c model_reasoning_effort="high" features list`
  succeeds without a warning. An invented level succeeds too, so that command does not
  validate levels. No live Codex session was started to confirm the effect.
- **Antigravity ids are single tokens.** `agy models` lists ids such as
  `gemini-4-neon-high` beside display names with spaces. The existing no-whitespace rule
  works if the owner uses the id.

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

- Add `launcher_settings`. It accepts `--model <value>` and `--effort <value>`, each at
  most once and in either order, and sets `coord_model` and `coord_effort`. An empty
  value, a value starting with `-`, or any other argument is an error that stops the launch.
- `write_launcher` copies that function into every launcher and writes the marker.
  For claude, codex, antigravity and muse it calls `launcher_settings "$@"` before
  resolving the vendor. These four ignore arguments today; now they pass or refuse them.
- `launcher_command` adds the vendor flags from the table, each omitted when its variable
  is empty. Use `${coord_model:+--model "$coord_model"}`, which is safe in Bash 3.2 under
  `set -u`. Codex gets `-c "model_reasoning_effort=$coord_effort"`, like its two existing
  `-c` settings.
- `launcher_prepare_grok` and `launcher_prepare_copilot` replace their own argument
  checks with `launcher_settings`, and read an `effort=` line from `grok-launch` and
  `copilot-launch`. A supplied effort that differs from the saved one, including when none
  is saved, stops the launch. Existing model rules stay as they are. Both pass
  `--reasoning-effort`.
- OpenCode still forwards its arguments. When the first is `--model`, the launcher reads
  `--help` through the existing five-second `launcher_probe`. If bare help does not list
  `--model`, it runs `opencode mini`; otherwise it runs bare `opencode`, which keeps older
  releases working. Without a model, the launch is unchanged.

### `src/tmux.ts`

- `launchCommands` builds `--model` and `--effort` for any agent that has them, quoted with
  the existing `shellQuote`. An agent with neither keeps exactly today's command. Start,
  manual mode, dead-pane repair and the final-review restart all use this function.
- `resolveAgentLauncher` refuses a launcher without the marker when `effort` is set, or
  when `model` is set on claude, codex, antigravity or muse. The message says to run
  `coord install`. Without this, a launcher from an earlier coord would silently ignore the
  settings. Agents that could already take a model keep working with their current launcher.

### `src/cli.ts`

- `prepareGrokLaunch` and `prepareCopilotLaunch` print `effort=<level>` when it is set:
  from the workspace config in manual mode, from the frozen issue state otherwise.
- `coord remote` needs no code. `remote-host` runs the ordinary command on the server,
  which reads the server's own config.

### `src/issueReport.ts`

- Keep the "Starting models:" line and add a matching "Starting effort:" line when any
  agent has one. `coord status` prints this report.

### Documentation

- `docs/setup-workspace.md`: one "Starting model and effort" section with the table above
  and a config example. It covers:
  - Codex's deprecated `-c` mechanism
  - OpenCode's lack of effort, and that a model opens its minimal interface on 2.x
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
- `launcher_command`, `write_launcher`, `launcher_probe` and both prepare functions for launch
- the line format that `grok-launch` and `copilot-launch` already print

Reused fixtures: `configuredWorkspace`, `generatedFiles`, `fakeGit`, the stub vendor
executables, the scripted tmux runner, and the Grok, Copilot and remote-host CLI fixtures.
No new Git repositories or clones are needed.

`launcher_settings` is the one new function. It replaces two copies of the same argument
check and serves four more agents.

Out of scope: syncing config over `coord remote`, onboarding prompts for these values,
per-vendor lists of levels, switching a running session, and a new `coord doctor` finding.

## Tests

All cases extend existing tests or tables, and use stub executables.

1. `test/state.test.ts`: a table over the eight agent ids accepts a model, and accepts
   effort on all but opencode, in both config and frozen start state. It rejects an empty,
   option-like, spaced or control-character effort, and either setting on an unknown agent.
   The existing assertion that claude rejects a model is replaced.
2. `test/install.configuration.test.ts`: the existing "keeps overrides across two builds"
   table sets a model for every agent and effort for all but opencode.
3. `test/install.mailbox.test.ts`:
   - The generated Claude, Codex and Antigravity launchers run under `/bin/bash` in the
     existing manual-mode loop with both settings, asserting exact arguments. The existing
     issue-mode runs still prove that omission changes nothing.
   - One unknown option is refused and the vendor does not start.
   - The Grok case adds saved effort, a matching value and a mismatch.
4. `test/install.launchers.test.ts`:
   - The Muse manual run adds both settings.
   - The Copilot case adds saved effort and a mismatch.
   - In the OpenCode case, one stub's help omits `--model` and expects `mini`; the other
     lists it and expects the bare command. The two stub locations already exist, so no
     runs are added.
5. `test/tmux.test.ts`:
   - The literal-argument test adds one Claude dead-pane row with both settings and a model
     containing shell characters.
   - The Grok launch case adds effort.
   - One existing successful reviewer restart asserts both settings.
   - The launcher validation test covers a missing marker: refused with settings, accepted
     without them.
6. `test/cli.test.ts`:
   - `grok-launch` and `copilot-launch` print the frozen effort after the config changes.
   - The remote-host test sets model and effort in the server's config, and checks them in
     the frozen issue state and in the agents passed to the manual session.
7. `test/issueReport.test.ts`: the starting-model case also expects the effort line, and no
   effort line when none is set.

During implementation, run each of these files in full with `pnpm exec vitest run <file>`,
plus `pnpm typecheck` and `pnpm lint`. Independent files can run at the same time.

## Alternatives Rejected

- **Build vendor flags in TypeScript.** This splits vendor flags between two places, and the
  Grok and Copilot launchers would need to recognize vendor spellings.
- **Have each launcher read the workspace config.** A repaired pane could then pick up edited
  values instead of the issue's frozen ones.
- **Forward all arguments unchecked.** A typo or an extra permission flag would reach the
  vendor. Grok and Copilot already refuse this.
- **Validate levels per vendor.** Levels vary by model and release, so coord would reject
  valid new ones. The CLI remains the authority.
- **Use a Codex profile file for effort.** Coord would have to write into the owner's Codex
  home. The `-c` override lasts for one launch.
- **Set OpenCode's model through `OPENCODE_CONFIG_CONTENT`.** This kept the full interface
  with a private server, but it could replace a value the owner already sets. It is also
  unverified with the default background service, which may not see the pane's environment.
- **Always use `opencode mini` for a model.** Releases without that command would stop
  working.

## Risks and Mitigations

- **Launchers from an earlier coord.** The marker check stops the launch before any branch or
  runtime change and names the fix. Configs without the new settings are unaffected.
- **Unsupported level or model.** The vendor reports the error in the agent's pane, where
  output is kept after exit. Some CLIs may ignore a bad level, so the docs send owners to
  the vendor's own list.
- **Codex removes `-c`.** The launcher already needs it for two other settings. The use is in
  one line of the template and is documented as deprecated.
- **OpenCode's minimal interface differs from the full one.** It is used only when a model is
  configured, where 2.x currently fails to start. Service mode still needs an
  owner-attended check, and the docs will say so.
- **Direct launcher runs with extra arguments.** Claude, Codex, Antigravity and Muse
  launchers used to ignore them and will now refuse. The error lists the accepted options.
- **Older coord on a remote host.** Its strict schema rejects `effort`, so the server needs
  this version before its config uses the setting. The docs will say so.

## Conclusion

The change adds one config field and one launcher function, and extends the existing
model path to all supported agents. Values stay frozen per issue, unset values leave
launches unchanged, and unsupported settings or outdated launchers fail with a clear
message. It also repairs configured OpenCode models on 2.2.2, which cannot start today.
