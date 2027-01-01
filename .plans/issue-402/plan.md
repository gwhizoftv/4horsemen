# Implementation Plan — Issue #402: Configure starting model and effort level per agent in workspace config

## Exact File List to be changed or deleted

### Production code and launcher template

1. **`src/state.ts`**
   - Export shared literal validation patterns and per-agent capability helpers:
     - `MODEL_VALUE_PATTERN = /^[A-Za-z0-9][^\s\p{Cc}]*$/u`
     - `EFFORT_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/`
     - `supportsAgentModel(id: string): boolean` — true for `agentSeat(id)` in `{"codex", "claude", "antigravity", "muse", "grok", "copilot", "opencode"}` (covering both `grok` and legacy `cursor` via `agentSeat`).
     - `supportsAgentEffort(id: string): boolean` — true for `agentSeat(id)` in `{"codex", "claude", "antigravity", "muse", "grok", "copilot"}` (explicitly excluding `opencode`, which has no interactive effort flag, and unknown/unsupported seats).
   - Update `agentConfigSchema`:
     - Keep `model` optional with `MODEL_VALUE_PATTERN`.
     - Add optional `effort: z.string().regex(EFFORT_VALUE_PATTERN, "effort must be one token starting with a letter or digit using only letters, digits, '.', '_' or '-' (no leading option, whitespace or control characters)").optional()`.
     - Update `.superRefine(...)`:
       - Replace the narrow `model` check with `if (agent.model !== undefined && !supportsAgentModel(agent.id))` failing closed with `"model is only supported on the codex, claude, antigravity, muse, grok, copilot, and opencode agents"`.
       - Preserve Copilot's non-`auto` model check (`agent.model.toLowerCase() === "auto"`).
       - Preserve OpenCode's `PROVIDER_MODEL` (`provider/model`) validation and `delivery === "pull"` requirement.
       - Add `if (agent.effort !== undefined && !supportsAgentEffort(agent.id))` failing closed with `"effort is only supported on the codex, claude, antigravity, muse, grok, and copilot agents (opencode has no interactive effort flag)"`.
   - Because `coordinatorConfigSchema` and `startStateSchema` both reference `agentConfigSchema`, existing `config.json` and `start.json` files without `effort` remain valid, while new runs freeze both `model` and `effort` into `start.json`.

2. **`src/setupWorkspace.ts`**
   - Add `effort: "owner"` alongside `model: "owner"` in `settingGroups` (`satisfies Record<keyof AgentConfig, "derived" | "owner" | "default">`) so `agentSettings` / `buildWorkspaceConfig` preserves owner-configured `model` and `effort` across re-onboarding and `coord install`, and omits them when cleared from saved config.

3. **`src/tmux.ts`**
   - Import `agentSeat`, `supportsAgentEffort`, `supportsAgentModel` from `./state.js`.
   - Export pure helper `agentLaunchArgs(agent: Pick<AgentConfig, "id" | "model" | "effort">): string[]`:
     - Appends `["--model", agent.model]` when `agent.model !== undefined && supportsAgentModel(agent.id)`.
     - Appends the vendor-appropriate effort option when `agent.effort !== undefined && supportsAgentEffort(agent.id)`:
       - `claude`, `antigravity`: `["--effort", agent.effort]`
       - `muse`, `grok` (and `cursor` via `agentSeat`), `copilot`: `["--reasoning-effort", agent.effort]`
       - `codex`: `["-c", \`model_reasoning_effort=${JSON.stringify(agent.effort)}\`]` (valid TOML basic string so Codex's `-c` TOML parser always reads a string and cannot coerce tokens such as `true`/`false`/`0`/`1` into booleans or numbers; verified with Codex `0.180.0`).
     - Returns `[]` when neither is configured, preserving existing CLI defaults.
   - Update `TmuxController.launchCommands()`:
     - Compute `const launchArgs = agentLaunchArgs(agent)`.
     - Build `command` as `[...context, launcher, ...launchArgs].map(shellQuote).join(" ")` whenever `context.length > 0 || launchArgs.length > 0 || agent.id === "opencode" || isGrokSeat(agent.id) || agent.id === "copilot"`, retaining bare `launcher` when no context or launch args are needed for other agents.
     - Because `startSession`, `ensureSession` (manual mode and dead-pane repair), and `restartPane` (final-review restart) all delegate to `launchCommands()`, every launch and recovery path automatically passes safely shell-quoted configured/frozen `model` and `effort` arguments.

4. **`src/cli.ts`**
   - Import and reuse `MODEL_VALUE_PATTERN` from `./state.js` in `resolveConcreteCopilotModel` and `prepareCopilotLaunch`, removing the duplicate local `COPILOT_MODEL_PATTERN`.
   - Update `prepareGrokLaunch` (`coord grok-launch --clone <path>`):
     - Emit optional `effort=${agent.effort}\n` alongside `model=${agent.model}\n` — from workspace `config.json` in manual mode and from frozen `start.json` in issue mode (omitted when unset).
   - Update `prepareCopilotLaunch` (`coord copilot-launch --clone <path>`):
     - Emit optional `effort=${registered.effort}\n` alongside `model=${registered.model}\n` in manual mode, and optional `effort=${agent.effort}` alongside `model=${agent.model}` from frozen `start.json` in issue mode (omitted when unset).
   - Update the `copilot-launch` summary in `commandSummaries` to note frozen model and effort.

5. **`scripts/lib/launcher.sh`**
   - Update `launcher_command()`:
     - For `claude`, `codex`, `antigravity`, and `muse`: append `"$@"` at the end of the `exec` command line (verified safe under macOS Bash 3.2 `set -euo pipefail` when `$# == 0`) so `--model` and effort arguments forwarded from `src/tmux.ts` or direct owner invocations reach the CLI while omitting them when unset.
     - For `opencode`: run `exec "${coord_agent_cmd[@]}" ${coord_opencode_args[@]+"${coord_opencode_args[@]}"}` populated by `launcher_prepare_opencode "$@"`.
     - For `cursor|grok`: append `${coord_grok_effort[@]+"${coord_grok_effort[@]}"}` after `${coord_grok_model[@]+"${coord_grok_model[@]}"}`.
     - For `copilot`: append `${coord_copilot_effort[@]+"${coord_copilot_effort[@]}"}` after `${coord_copilot_model[@]+"${coord_copilot_model[@]}"}`.
   - Add `launcher_prepare_opencode()`:
     - Initialize `coord_opencode_args=()` and copy `"$@"` when `$# -gt 0`.
     - Return immediately without probing when `$# -eq 0`, when `$1` does not start with `-` (caller already passed a subcommand such as `mini` or `run`), or when no `--model`, `--model=*`, or `-m` flag appears before `--`.
     - Otherwise, probe `"${coord_agent_cmd[@]}" --help` via the existing 5-second `launcher_probe` helper against anchored option pattern `$(^|\n)[[:blank:]]*(-m[[:blank:],]+)?--model([[:space:],=<[]|$)`.
     - On OpenCode v2.2.2 (verified locally: bare `opencode --model foo/bar` exits 1 with `Unrecognized flag: --model in command opencode`, while `opencode mini --help` declares `--model, -m string`), bare `--help` does not declare `--model`; probe `"${coord_agent_cmd[@]}" mini --help` and, when it declares `--model`, set `coord_opencode_args=(mini "$@")` so configured models take effect interactively. When bare `opencode --help` declares `--model` (OpenCode v1.x), keep `coord_opencode_args=("$@")` unchanged.
   - Update `launcher_prepare_grok()`:
     - Replace the single `--model` check with a strict argument-parsing loop accepting any subset (0, 1, or both in either order) of `--model <id>` and `--reasoning-effort <level>`, rejecting unknown flags, duplicate flags, missing/empty values, or values starting with `-`.
     - Parse `effort=*) effort="${line#effort=}" ;;` (and skip blank lines) from `coord grok-launch --clone "$PWD"` output while continuing to fail closed on any unrecognized line.
     - Keep fail-closed validation: reject if `supplied_model` does not match saved `model`, or if `supplied_effort` does not match saved `effort` (including rejecting a supplied `--reasoning-effort` when no `effort` is saved).
     - Set `coord_grok_effort=(--reasoning-effort "$effort")` when `effort` is non-empty.
   - Update `launcher_prepare_copilot()`:
     - Replace the single `--model` check with the same strict argument-parsing loop accepting any subset of `--model <id>` and `--reasoning-effort <level>`, rejecting unknown flags, duplicates, missing/empty values, or `-*` values.
     - Parse `effort=*) effort="${line#effort=}" ;;` from `coord copilot-launch --clone "$PWD"` output.
     - Enforce fail-closed effort checks:
       - In issue mode (`COORD_ISSUE` is a positive integer and `COORD_MANUAL != 1`), fail closed whenever `supplied_effort` is non-empty and `"$supplied_effort" != "$effort"` (including when frozen `start.json` has no `effort`).
       - In manual mode, fail closed on mismatch when saved `effort` is non-empty, and allow `supplied_effort` when saved `effort` is unset (matching existing `model` behavior in manual mode).
     - Set `coord_copilot_effort=(--reasoning-effort "$effort")` when `effort` is non-empty.
   - Update `write_launcher()`:
     - For `opencode`, embed `launcher_probe` and `launcher_prepare_opencode` and set `prepare='launcher_prepare_opencode "$@"'` (which also omits the unused `coord_grant` `--add-dir` shell block for OpenCode).
     - Preserve `write_launcher`'s 4-argument signature so `githooks/post-merge` regenerates updated launchers with no edits to `githooks/`.

6. **`src/issueReport.ts`**
   - In `renderIssueReport()`, immediately after the `Starting models: ...` line, collect configured efforts from `start.agents` (`agent.effort !== undefined` -> `${agent.id}=${agent.effort}`) and append `Starting effort: ${startingEffort.join(", ")}` when non-empty. Both lines clearly label starting values and are omitted when unset.

### Documentation

7. **`docs/setup-workspace.md`**
   - Update the re-onboarding/reinstall preservation paragraph to include `effort` alongside `model`, `xterm`, and `codexQuota`.
   - Add a concise "Starting model and effort" section documenting `agents[].model` and `agents[].effort` for every supported agent (`codex`, `claude`, `antigravity`, `muse`, `grok`/`cursor`, `copilot`, `opencode`), including exact CLI flags, omission defaults, Codex's `-c model_reasoning_effort="..."` deprecation/behavior note, OpenCode v2.2.2's `opencode mini --model` interactive routing and unsupported `effort` rejection, Copilot's non-`auto` rule, freezing into `start.json` across repair/final-review restarts, and `coord status` starting-value reporting.
   - Update the OpenCode section (removing the outdated claim that `model` is supported only for OpenCode and documenting v2.2.2 `opencode mini --model` behavior and effort limits), the Copilot and Grok sections (noting optional `effort`), and the "View agents from another computer" (`coord remote`) section (clarifying that remote runs honor the remote server's own workspace `config.json` `agents[].model` and `agents[].effort` via `coord remote-host` without syncing local config files).

8. **`README.md`**
   - Mention per-agent `agents[].model` and `agents[].effort` configuration with a link to `docs/setup-workspace.md`, and note in the `coord remote` paragraph that remote runs honor the remote server's configured `agents[].model` and `agents[].effort` without local config sync.

9. **`docs/coord-driver.md`**
   - Update the Grok launch flags description to mention `--reasoning-effort` alongside `--model` when saved.

### Tests (extending existing files only)

10. **`test/state.test.ts`**
11. **`test/install.configuration.test.ts`**
12. **`test/install.mailbox.test.ts`**
13. **`test/install.launchers.test.ts`**
14. **`test/tmux.test.ts`**
15. **`test/cli.test.ts`**
16. **`test/issueReport.test.ts`**

No files will be deleted.

## Exact file list to be created

None. Every production, documentation, and test change extends existing modules and test files without creating new files.

## Reuse and Scope

- **Schema and capability reuse (`src/state.ts`, `src/cli.ts`, `src/tmux.ts`):**
  - Reuse `agentSeat` and `isGrokSeat` from `src/state.ts` so `cursor` and `grok` share one seat policy across validation, launch-arg construction, and launcher enforcement.
  - Reuse exported `MODEL_VALUE_PATTERN` in `src/cli.ts` (`resolveConcreteCopilotModel`, `prepareCopilotLaunch`), eliminating the duplicate local `COPILOT_MODEL_PATTERN`.
  - Reuse `agentConfigSchema` inside both `coordinatorConfigSchema` and `startStateSchema` so validation and `start.json` freezing stay single-sourced.
- **Reinstall and freezing reuse (`src/setupWorkspace.ts`, `src/cli.ts`, `src/runLoop.ts`):**
  - Reuse `settingGroups` and `agentSettings` in `src/setupWorkspace.ts` (`effort: "owner"`), keeping `src/install.ts` untouched.
  - Reuse `resolvedAgents` (`{ ...agent, root }`) in `src/cli.ts` and frozen `start.agents` reads in `restoreTerminals` / `restartPane` (`src/runLoop.ts`) — neither `src/runLoop.ts` nor `src/remote.ts` requires edits because `model` and `effort` already flow through `AgentConfig` and `coord remote-host` already runs against the remote server's own `config.json`.
- **Launcher and quoting reuse (`src/tmux.ts`, `scripts/lib/launcher.sh`):**
  - Reuse `shellQuote` from `src/agentHookSync.ts` inside `TmuxController.launchCommands()`.
  - Reuse `launcher_probe` in `scripts/lib/launcher.sh` for bounded `--help` probing in `launcher_prepare_opencode`.
  - Reuse `write_launcher`'s existing 4-argument interface, existing `# coord-grok-launcher-v1` marker, and Copilot's existing sha256 launcher digest (`isUneditedCopilotLauncher` / `assertManagedCopilotLauncher`) so `githooks/post-merge` and reinstall upgrades work without changing `githooks/` or breaking existing launcher fixtures.
- **Reporting reuse (`src/issueReport.ts`):**
  - Reuse `renderIssueReport()`, which already backs `coord status`, interactive `s`, `runLoop`, and `xtermDaemon`.
- **Test fixture reuse:**
  - Extend existing unit/stub fixtures in `test/state.test.ts`, `test/install.configuration.test.ts`, `test/install.mailbox.test.ts`, `test/install.launchers.test.ts`, `test/tmux.test.ts`, `test/cli.test.ts`, and `test/issueReport.test.ts` (using `configuredWorkspace`, `generatedFiles`, `fakeGit`, stub binaries, and `TmuxController` mock runners rather than creating live Git remotes or agent clones where not needed).
- **Explicit non-goals (out of scope):**
  - No syncing of local `config.json` settings over `coord remote`.
  - No changes to `githooks/`, `src/remote.ts`, `src/install.ts`, `src/runLoop.ts`, `src/doctor.ts`, or `config.example.json`.
  - No hardcoded closed enum of effort tiers (vendors add tiers over time, e.g. `xhigh`, `ultra`); literal token validation prevents option/whitespace/control/TOML injection while letting each CLI validate model-specific tiers.

## Tests

Each new or updated case joins an existing test file and is written to fail before the implementation and pass after it:

1. **`test/state.test.ts`** (pure schema unit tests, no Git fixtures):
   - Update the legacy assertion that rejected `model` on `claude`.
   - Verify `model` is accepted for `codex`, `claude`, `antigravity`, `muse`, `grok`, `cursor`, `copilot`, and `opencode` in both `coordinatorConfigSchema` and `startStateSchema`, while rejected on unsupported seats (e.g., `gemini`, `custom`), preserving Copilot's non-`auto` rule and OpenCode's `provider/model` rule.
   - Verify `effort` is accepted for `codex`, `claude`, `antigravity`, `muse`, `grok`, `cursor`, and `copilot` in both `coordinatorConfigSchema` and `startStateSchema`, rejected with a clear message on `opencode` and unsupported seats (`gemini`, `custom`), and rejected for empty strings, leading options (`-c`, `--effort`), whitespace, control characters, and non-token punctuation (`high=1`, `high"x`, `{a=1}`).
   - Verify legacy `start.json` snapshots without `effort` still parse cleanly.

2. **`test/install.configuration.test.ts`** (existing `configuredWorkspace` fixture, no extra repos):
   - Extend `keeps %s overrides across two builds` so every supported agent sets `model` and every effort-capable agent sets `effort`, asserting both are preserved across reinstall/re-onboarding and omitted when deleted from saved config.

3. **`test/install.mailbox.test.ts`** (existing `/bin/bash` generated launcher tests with stub binaries):
   - Extend the `claude`/`codex`/`antigravity` launcher execution test to assert forwarding `--model` and `--effort` / `-c model_reasoning_effort="high"` after the mailbox `--add-dir` grants (and exact omission when not supplied).
   - Extend the `start-grok.sh` execution test to assert:
     - `effort=high` from `grok-launch` yields `--reasoning-effort high` alongside `--model`, both when args match and when invoked with no CLI args.
     - Omission of `--reasoning-effort` when `grok-launch` emits no `effort=`.
     - Fail-closed non-zero exit when supplied `--reasoning-effort` mismatches saved `effort`, when `--reasoning-effort` is supplied for a launch with no saved `effort`, when flags are duplicated, when values are missing/empty/start with `-`, or when unknown flags are passed.

4. **`test/install.launchers.test.ts`** (existing stub-binary launcher tests):
   - Extend the OpenCode launcher test to cover:
     - OpenCode v2.2.2-shaped stub (`--help` without `--model`, `mini --help` with `--model`): `start-opencode.sh --model <m>` invokes `opencode mini --model <m>`, while `start-opencode.sh` (unset) invokes bare `opencode` with `[]` without invoking `--help`.
     - OpenCode v1-shaped stub (`--help` with `--model`): `start-opencode.sh --model <m>` invokes bare `opencode --model <m>`.
     - Explicit subcommand `start-opencode.sh mini --model <m>` does not double-prepend `mini`.
   - Extend the Muse launcher test to verify forwarding `--model <id> --reasoning-effort <level>` and exact omission when unset.
   - Extend the Copilot launcher test to verify `--reasoning-effort <level>` alongside `--model <id>` in issue mode and manual mode, omission when unset, and fail-closed rejection on mismatched `--reasoning-effort`, unexpected `--reasoning-effort` in issue mode when frozen issue has no `effort`, duplicate flags, `-*` values, and unknown flags.

5. **`test/tmux.test.ts`** (mock tmux runner + `/bin/sh -c` execution of generated command):
   - Test `agentLaunchArgs()` directly across all supported agents (`codex`, `claude`, `antigravity`, `muse`, `grok`, `cursor`, `copilot`, `opencode`) for `model`-only, `effort`-only, both, and neither.
   - Test `TmuxController` across `startSession`, `ensureSession("manual")`, dead-pane repair (`ensureSession` with dead pane), and final-review `restartPane` using a clone path containing spaces/apostrophes and a model value containing shell metacharacters (`'$(touch${IFS}injected)"`): execute the emitted `respawn-pane` command string via `/bin/sh -c` against a stub launcher to verify exact literal argv delivery, zero shell injection, and exact omission when unset.
   - Extend the Copilot dead-pane repair / `startSession` test to assert frozen `--reasoning-effort` alongside `--model`.

6. **`test/cli.test.ts`** (existing CLI fixtures):
   - Extend `grok-launch` and `copilot-launch` tests to verify `effort=` is frozen into `start.json`, emitted in issue mode (unchanged after editing `config.json`) and manual mode, and omitted when unset.
   - Extend startup freezing test to confirm non-opencode agents freeze both `model` and `effort` into `start.json`.
   - Extend the `remote-host` test to configure `model` and `effort` in the server workspace's `config.json` and assert `remote-host` freezes both into `start.json` for issue runs and passes them to `ensureSession("manual", agents)` in manual mode without local config sync.

7. **`test/issueReport.test.ts`** (pure `renderIssueReport` unit tests):
   - Keep existing `Starting models: copilot=gpt-5.4` test and add assertions for combined `Starting models:` + `Starting effort:`, `Starting effort:` alone, and omission of both lines when neither is configured.

During implementation, run each modified test file in full (`pnpm exec vitest run <modified test files>`), plus `pnpm lint` and `pnpm typecheck` as appropriate (not the full suite, per `AGENTS.md`).

## Alternatives Rejected

1. **Closing `agents[].effort` to a fixed enum (e.g., `low | medium | high`)**:
   - Rejected because vendor CLIs already diverge and actively add tiers (Claude: `low..max`; Antigravity/Copilot: `none..max`; Muse: `none..ultra`). Hardcoding an enum would break valid owner configs whenever a vendor adds a tier. Strict token validation (`EFFORT_VALUE_PATTERN`) prevents option, whitespace, control-character, and TOML/shell injection while leaving model-specific tier validation to each CLI.
2. **Passing unquoted `-c model_reasoning_effort=<level>` to Codex**:
   - Rejected because Codex `0.180.0` parses `-c key=value` as TOML first (`-c model_reasoning_effort=true` fails with `invalid type: boolean, expected a string`, while `-c 'model_reasoning_effort="high"'` and `-c 'model_reasoning_effort="true"'` both parse cleanly as TOML strings). Quoting the value with `JSON.stringify(agent.effort)` produces canonical TOML string syntax and eliminates type-coercion edge cases while remaining safely shell-quoted by `shellQuote`.
3. **Generating temporary Codex `config.toml` / `-p <profile>` files instead of `-c model_reasoning_effort=...`**:
   - Rejected because writing synthetic files into `$CODEX_HOME` would mutate owner-global configuration (conflicting with concurrent workspaces/issues and clean uninstall), whereas Codex `0.180.0` still actively supports `-c` (which `start-codex.sh` already uses for `check_for_update_on_startup=false` and `tui.vim_mode_default=false`). We document Codex's deprecation notice clearly in `docs/setup-workspace.md`.
4. **Always invoking `opencode mini` unconditionally, or setting `OPENCODE_CONFIG_CONTENT` for OpenCode**:
   - Rejected: unconditional `opencode mini` would break OpenCode v1.x installations and change behavior when `model` is unset; injecting `OPENCODE_CONFIG_CONTENT` would clobber owner-supplied environment config and is unreliable against OpenCode v2's background server mode. Probing `--help` / `mini --help` only when `--model`/`-m` is supplied without an explicit subcommand fixes OpenCode v2.2.2 while keeping zero overhead when unset and full v1.x compatibility.
5. **Requiring `--reasoning-effort` unconditionally in `launcher_check_grok` or bumping `GROK_LAUNCHER_MARKER` to `v2`**:
   - Rejected because it would unnecessarily break existing Grok clones and test stubs that do not configure `effort`. Existing launchers without `--reasoning-effort` support already fail closed if an effort flag is passed, and `coord install` refreshes them automatically because it compares full rendered launcher bytes.
6. **Syncing local `config.json` `model`/`effort` over `coord remote`**:
   - Explicitly out of scope per Issue #402; `coord remote` continues to delegate to `coord remote-host` against the remote server's own onboarded `config.json`.

## Risks and Mitigations

- **Codex `-c` deprecation in future Codex releases**:
  - *Risk:* Codex `0.180.0` marks `-c, --config` deprecated in `--help`, so a future Codex CLI could remove `-c` or add a dedicated `--effort` flag.
  - *Mitigation:* All flag translation is isolated in one pure function (`agentLaunchArgs` in `src/tmux.ts`), making a future flag update a one-line change, and `docs/setup-workspace.md` explicitly documents the deprecation and `config.toml` alternative.
- **OpenCode CLI subcommand/flag drift across versions**:
  - *Risk:* OpenCode v2.2.2 rejects `opencode --model` and requires `opencode mini --model`, while v1.x accepted bare `opencode --model` and future releases could change again.
  - *Mitigation:* `launcher_prepare_opencode` dynamically checks bounded 5-second `--help` and `mini --help` output only when `--model`/`-m` is passed without a subcommand; if neither declares `--model`, it passes the args through so `opencode` fails loudly rather than silently ignoring `model`.
- **Stale `start-<agent>.sh` on existing clones before re-running `coord install`**:
  - *Risk:* An existing clone with an older generated `start-claude.sh`/`start-codex.sh`/`start-antigravity.sh`/`start-muse.sh` would ignore forwarded argv until reinstalled; an older `start-grok.sh`/`start-copilot.sh` will reject `--reasoning-effort` immediately.
  - *Mitigation:* `docs/setup-workspace.md` instructs owners to run `coord install` after upgrading to refresh generated launchers; `coord install` already replaces any outdated managed launcher (including unedited Copilot launchers via `isUneditedCopilotLauncher` digest verification).
- **Bash 3.2 compatibility on macOS (`/bin/bash`)**:
  - *Risk:* Unchecked empty array expansions abort under `set -euo pipefail` on macOS Bash 3.2.
  - *Mitigation:* Use `${arr[@]+"${arr[@]}"}` for all named array expansions, guard `coord_opencode_args=("$@")` with `[[ $# -gt 0 ]]`, and execute generated launchers with `/bin/bash` in `test/install.mailbox.test.ts` and `test/install.launchers.test.ts`.
- **Documentation policy checks (`pnpm check:docs`)**:
  - *Risk:* `test/verify-config.test.ts` fails if docs introduce machine-specific paths (`/Volumes/...`, `/Users/...`) or disallowed wording.
  - *Mitigation:* Keep all examples path-generic (`/path/to/app`, `~/work/my-app`) and run `test/verify-config.test.ts` if docs checks are exercised.

## Conclusion

This plan delivers full per-agent `agents[].model` and `agents[].effort` support across `codex`, `claude`, `antigravity`, `muse`, `grok`/`cursor`, `copilot`, and `opencode` (with fail-closed effort rejection on `opencode` and OpenCode v2.2.2 `opencode mini --model` routing) by extending the existing schema, workspace-setting preservation, tmux launch command builder, managed launcher template, `grok-launch`/`copilot-launch` preflights, issue status report, and documentation in 9 production/doc files and 7 existing test files, with zero new files and full preservation of existing workflows and omission defaults.
