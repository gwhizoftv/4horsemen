# Plan — Issue #328: Keep agent settings when onboarding again, and set up `codexQuota` automatically

## Exact File List to be changed or deleted

### Changed files
1. `src/state.ts`
   - Change `agentConfigSchema`'s `codexQuota` field from `.optional()` to `.nullable().optional()` so `"codexQuota": null` persists an owner opt-out on the `codex` agent (matching the existing `dependencyInstall: dependencyInstallSchema.nullable().optional()` pattern).
   - Keep the existing `coordinatorConfigSchema` refinement (`agent.codexQuota !== undefined && agent.id !== "codex"`), which rejects both object and `null` values on non-`codex` agents.
   - Update the `codexQuota` doc comment to reflect onboarding-only discovery while runtime discovery remains forbidden.

2. `src/setupWorkspace.ts`
   - Export `AgentSettingGroup = "identity" | "derived" | "owner" | "defaulted"` and an exhaustive `AGENT_SETTING_GROUPS` map typed with `satisfies Record<keyof AgentConfig, AgentSettingGroup>` (plus a compile-time reverse check) assigning every `AgentConfig` key to its group:
     - `"identity"`: `id`, `launcher` (preserve existing seat/launcher behavior, including Grok/Cursor identity)
     - `"derived"`: `root` (always rebuilt from the workspace/seat)
     - `"owner"`: `codexQuota`, `model`, `xterm` (always kept when present)
     - `"defaulted"`: `delivery`, `nudgePrelude`, `nudgeSubmit`, `harnessProcess`, `terminalProfile`
   - Define per-agent current defaults, unambiguous historical coord defaults, ambiguous historical defaults, and safety overrides for every `"defaulted"` setting:
     - **Safety rules (always win, logging a reset line if saved differed):**
       - `opencode`: `delivery` is always `"pull"`.
       - `isGrokSeat(agent)` (`grok` and upgraded `cursor`): `nudgeSubmit` is always `["Enter"]` and `nudgePrelude` is always `[]` (matching `resolveNudgeKeys` in `src/tmux.ts`).
     - **Ambiguous historical defaults:**
       - `muse` `delivery`: `"pull"` (Muse first shipped with `"pull"` and now defaults to `"both"`). Uses an explicit `agentDecisions.museDelivery` when answered interactively; otherwise keeps `"pull"` and logs a warning explaining why.
     - **Unambiguous historical coord defaults (migrated to current default with one log line per reset showing old and new values):**
       - `delivery`: none for `claude`, `codex`, `antigravity`, `cursor`, `grok` (so `delivery: "pull"` survives re-onboarding on all of them).
       - `harnessProcess`: `cursor` (`"cursor"`, `"agent"` -> `"agent-host"`); `antigravity` (`"antigravity"` -> `"agy"`).
       - `nudgePrelude`: none beyond current defaults.
       - `nudgeSubmit`: `codex` (`["C-j"]`, `["C-j", "C-m"]`, `["C-m"]` -> `["Enter"]`); `claude` (`["Enter"]`, `["C-m"]` -> `["Escape", "Enter"]`); `antigravity` (`["C-m"]`, `["Escape", "Enter"]` -> `["Enter"]`); `cursor` (`["C-m"]`, `["Escape", "Enter"]` -> `["Enter"]`, also covered by the Grok safety rule); fallback default (`["Enter"]`, `["C-m"]` -> `["Escape", "Enter"]`).
       - `terminalProfile`: `codex` (`"Grass"` -> `"Codex 1"`); `claude` (`"Pro"` -> `"Claude 1"`); `cursor` (`"Ocean"` -> `"Cursor 1"`); `antigravity` (`"Red Sands"` -> `"Gemini 1"`); `grok` (`"Basic"` -> `"Grok 1"`); `muse` (`"Basic"` -> `"Muse 1"`); `opencode` (`"Basic"` -> `"OpenCode 1"`).
     - Any saved `"defaulted"` value that differs from the current default and does not match a safety override, ambiguous default, or historical default for that agent is kept as an owner customization.
   - Extend `WorkspaceConfigInput` with optional `agentDecisions?: AgentSettingDecisions` (`museDelivery?: "pull" | "both"`, `codexQuota?: { kind: "set"; value: AgentConfig["codexQuota"] }`) and optional `log?: Logger` so `buildWorkspaceConfig` remains synchronous and backward-compatible while logging one line per reset value (`<agent>: reset <setting> from <old> to <new>`) and logging non-interactive ambiguity warnings.
   - Export `resolveCodexHome(input: { env: NodeJS.ProcessEnv; cwd: string; home?: string | null }): string | null`: returns canonical `resolve(cwd, env.CODEX_HOME)` when `env.CODEX_HOME` is non-empty, otherwise `resolve(home ?? homedir(), ".codex")` (or `null` when `home === null` and `CODEX_HOME` is unset).
   - Export `resolveCodexQuotaSetup(...)` (async, called from `src/cli.ts` before `onboard`/`install`):
     - No-op if `codex` is not on the roster.
     - If `disable` (`--no-codex-quota`) is true: make no quota check, return `{ kind: "set", value: null }`, and log that `codexQuota` is disabled.
     - If `dryRun` is true: make no quota check and keep the saved value unchanged.
     - If `saved?.codexQuota === null`: make no quota check and keep `null` so opt-out persists across re-onboarding.
     - If `saved?.codexQuota` is an object: run `codexQuota({ codexHome: saved.codexQuota.codexHome })` once.
       - If `status === "ok"` and `limits.accountId !== null && limits.accountId !== saved.codexQuota.accountId`: report the mismatch; when interactive, ask via `confirm(...)` whether to update `codexQuota` to `{ codexHome: saved.codexQuota.codexHome, accountId: limits.accountId }` (omitting `validatedVersion`) and log the update if confirmed; when non-interactive or declined, keep `saved.codexQuota` unchanged and warn when non-interactive.
       - Otherwise (matching account, missing account ID, identity error, or failed read): keep `saved.codexQuota` unchanged (preserving any owner-set `validatedVersion`).
     - If `saved?.codexQuota === undefined`: resolve `codexHome` via `resolveCodexHome`; if `null`, skip. Otherwise run `codexQuota({ codexHome })` once:
       - If `status === "ok"` and `limits.accountId !== null`: return `{ kind: "set", value: { codexHome, accountId: limits.accountId } }` (never setting `validatedVersion`) and print what was added.
       - Otherwise (`status === "ok"` with `accountId: null`, `status === "identity"`, or `status === "failed"`): leave `codexQuota` unset, print the reason, and continue.

3. `src/install.ts`
   - Add optional `agentDecisions?: AgentSettingDecisions` to `InstallOptions` and `OnboardOptions`.
   - Forward `agentDecisions: options.agentDecisions` and `log: options.log` into `buildWorkspaceConfig` in `install()`, and forward `agentDecisions` from `onboard()` to `install()`.

4. `src/cli.ts`
   - Add `codexQuota?: CodexQuotaReader` to `CliDependencies` (defaulting to `(input) => readCodexQuota(input)`).
   - Add `"no-codex-quota"` to `booleanFlags.onboard`, `booleanFlags.install`, and the `help` usage lines for `onboard` and `install`.
   - Add a shared async helper (`resolveSetupAgentDecisions`) invoked by both `onboard` and `install` before calling `setup.onboard` / `setup.install`:
     - Determines interactivity (`dependencies.confirm !== undefined || (process.env.VITEST === undefined && process.stdin.isTTY === true && process.stdout.isTTY === true)`), forced false on `--dry-run`.
     - If `muse` is on the roster and `previous` has `muse.delivery === "pull"` and interactive: asks via `confirm(...)` whether to switch Muse from `"pull"` to `"both"` (current default), setting `museDelivery` to `"both"` or `"pull"`. (Non-interactive leaves `museDelivery` unset so `buildWorkspaceConfig` keeps `"pull"` and prints the warning.)
     - Calls `resolveCodexQuotaSetup(...)` using `previous`, `disable: flagIsSet(parsed, "no-codex-quota")`, `dryRun`, `dependencies.home`, `io.env`, `io.cwd`, `interactive`, `confirm`, `codexQuota`, and `io.stdout`.
     - Passes the resulting `agentDecisions` into `setup.onboard(...)` / `setup.install(...)`.

5. `src/runLoop.ts`
   - Update `codexBinding` to return `start.agents.find((candidate) => candidate.id === agent)?.codexQuota ?? undefined` and `holdMutation` to check `codexQuota != null` so `codexQuota: null` behaves as unbound.
   - Add an instance-level `private readonly warnedUnconfirmedCodex = new Set<string>()` (and check prior journal `resource-observation` events on the rare mismatch path so restarts/later actions also warn at most once).
   - Update `applyCodexResult` and `observeCodexQuota` for the unconfirmed-account branch (`result.status === "identity" || result.limits.accountId !== accountId`):
     - Do **not** call `holdOn(...)` (never create a hold and never pause the issue).
     - Leave any `existing` `vendor-failure` hold untouched in place and never release it.
     - Set `resource.terminal = "the bound Codex account could not be confirmed"` and `nextAt = null`, recording the `resource-observation` journal event (with `detail` and `outcome: existing ? "owner-required" : "quota-disabled"`).
     - Emit a single `[WARN]` log line outside the state mutation callback explaining why Codex quota information is unavailable and that the issue continues without it.

6. `src/doctor.ts`
   - Change `if (input.agent.codexQuota !== undefined && !existsSync(input.agent.codexQuota.codexHome))` to `if (input.agent.codexQuota != null && !existsSync(input.agent.codexQuota.codexHome))` so `codexQuota: null` does not trigger a missing-home finding.

7. `docs/setup-workspace.md`
   - Update the reinstall/declaration section (replacing the outdated statement that hand-edited workspace policy is not retained) to document the three agent-setting groups (owner-only, defaulted with historical migration and reset logging, derived `root`), Muse `"pull"` ambiguity handling, and OpenCode/Grok safety rules.
   - Update the Terminal profiles migration note to cover all migrated historical defaults (`Grass`, `Pro`, `Ocean`, `Red Sands`, and `Basic` on Grok/Muse/OpenCode).
   - Document automatic `codexQuota` onboarding discovery (`CODEX_HOME` / `~/.codex`, read-only helper check, no `validatedVersion`, `--no-codex-quota` or `"codexQuota": null` opt-out, `--dry-run` behavior, and mismatch confirmation/warning).

8. `docs/coord-driver.md`
   - Update `### Vendor quota evidence and resource holds` -> `Codex` to document onboarding-time discovery and opt-out (`--no-codex-quota` / `"codexQuota": null`), that runtime still never discovers or changes bindings, and that an unconfirmed account warns once and continues without Codex quota information while leaving any existing hold in place and never releasing one.

9. `test/state.test.ts`
   - Add validation tests for `codexQuota: null` accepted on `codex` and rejected on non-`codex` agents.

10. `test/install.configuration.test.ts`
    - Add focused unit tests for `AGENT_SETTING_GROUPS` exhaustiveness against `agentConfigSchema.shape`, keeping owner settings and custom defaulted settings across re-onboarding, preserving `delivery: "pull"` on Claude/Codex/Antigravity/Grok, migrating historical defaults with one-line reset output, enforcing OpenCode `pull` and Grok `Enter` safety rules, and handling Muse `"pull"` (interactive switch/keep and non-interactive keep + warning).

11. `test/onboard.test.ts`
    - Inject a fake `codexQuota` reader into the existing default-roster onboarding test so it never spawns a real `codex` binary.
    - Add onboarding and `install --dry-run` tests using a local fake Codex App Server script executed through real `readCodexQuota` (no network calls) covering all `codexQuota` acceptance scenarios.

12. `test/runLoop.recovery.test.ts`
    - Update the unconfirmed Codex account test (different account, no account ID, non-ChatGPT account) to assert no hold is created, the issue stays unpaused, a warning is logged once, and no further quota reads run.
    - Add a test verifying an existing usage-window hold remains in place and is never released when a deadline recheck returns an unconfirmed account (even with a matching `validatedVersion`).

### Deleted files
- None.

## Exact file list to be created

- None. All production logic, documentation, and test cases belong directly in the existing modules and test suites listed above; no new file or module abstraction is justified.

## Reuse and Scope

- **Reused production functions, types, and schemas:**
  - `agentConfigSchema`, `AgentConfig`, `CoordinatorConfig`, `isGrokSeat`, and `coordinatorConfigSchema` in `src/state.ts` (including the existing `.nullable().optional()` opt-out idiom used by `dependencyInstall`).
  - `agentOwnerUiDefaults`, `agentHarnessProcess`, `buildWorkspaceConfig`, `WorkspaceConfigInput`, and `Logger` in `src/setupWorkspace.ts`.
  - `readCodexQuota` and `CodexQuotaReader` in `src/codexQuota.ts` (bounded 10s / 256 KiB read-only `codex app-server` check returning `limits.accountId`; never reads Codex login files directly).
  - `savedGitHubAccount` (already returns `{ config }`), `confirm`, `defaultConfirm`, `booleanFlags`, `allowedFlags`, and `CliDependencies` in `src/cli.ts`.
  - `CoordinatorRunLoop.applyCodexResult`, `observeCodexQuota`, `codexBinding`, `holdMutation`, `appendJournal`, and `readJournal` in `src/runLoop.ts`.
  - `ownerAttention.ts` (`quotaUnknown` already treats `resource.terminal !== null` as unknown quota) and `issueReport.ts` (only prints `owner release required` for agents with active holds) require no changes.
- **Reused test helpers and fixtures:**
  - `configuredWorkspace`, `recordedEffects`, `installOnce`, and `localProduct` in `test/support/installFixture.ts`.
  - `quotaFixture`, `codexLimits`, `hoursFromBase`, and `safetyFixture` in `test/runLoop.recovery.test.ts`.
  - The standalone Node fake Codex App Server pattern from `test/codexQuota.test.ts` (invoked through `readCodexQuota({ codexHome, command })` with zero network calls) in `test/onboard.test.ts`.
- **Scope boundaries:**
  - No usage-limit tracking for Antigravity, Grok, or Muse.
  - Running issues keep the `start.json` snapshot frozen when they started.
  - `launcher` and saved Grok/Cursor seat identity (`resolveAgentSeats`) retain their existing behavior.
  - No changes to `src/codexQuota.ts`, `src/tmux.ts`, `src/ownerAttention.ts`, `src/issueReport.ts`, or `githooks/`.

## Tests

Every new test fails against the baseline and passes after the change, extending existing test files using the least expensive fixture for each behavior:

1. **`test/state.test.ts`** (pure schema unit tests, no filesystem/Git):
   - Accepts `codexQuota: null` on the `codex` agent and rejects `codexQuota: null` on non-`codex` agents.

2. **`test/install.configuration.test.ts`** (pure `buildWorkspaceConfig` tests via `configuredWorkspace`, no Git repos):
   - Asserts `Object.keys(agentConfigSchema.shape).sort()` equals `Object.keys(AGENT_SETTING_GROUPS).sort()` (paired with the TypeScript `Record<keyof AgentConfig, AgentSettingGroup>` compile-time check).
   - Preserves `codexQuota` (object and `null`), `model` (on `opencode` and `grok`/`cursor`), `xterm`, custom `terminalProfile`, custom `harnessProcess`, and custom `nudgePrelude`/`nudgeSubmit` across repeated `buildWorkspaceConfig` runs while rebuilding `root`.
   - Preserves `delivery: "pull"` on `claude`, `codex`, `antigravity`, and `grok` (and upgraded `cursor`).
   - Migrates unambiguous old coord defaults (e.g. `codex.nudgeSubmit: ["C-j", "C-m"]`, `codex.terminalProfile: "Grass"`, `claude.nudgeSubmit: ["C-m"]`, `claude.terminalProfile: "Pro"`, `antigravity.nudgeSubmit: ["Escape", "Enter"]`, `antigravity.harnessProcess: "antigravity"`, `antigravity.terminalProfile: "Red Sands"`, `cursor.harnessProcess: "agent"`, `cursor.terminalProfile: "Ocean"`, and `Basic` on `grok`/`muse`/`opencode`) to current defaults and logs one line per reset with both old and new values.
   - Enforces safety rules: `opencode` stays `delivery: "pull"`, and `grok`/`cursor` reset non-Enter `nudgeSubmit` / non-empty `nudgePrelude` to `["Enter"]` / `[]` with reset log lines.
   - Handles ambiguous `muse.delivery: "pull"`: keeps `"pull"` with a warning when no interactive decision is supplied, switches to `"both"` with a reset line when `museDelivery: "both"`, and keeps `"pull"` quietly when `museDelivery: "pull"`.

3. **`test/onboard.test.ts`** (CLI onboarding/install tests using a local fake Codex App Server helper via `readCodexQuota`, zero network calls):
   - Signed-in Codex during `coord onboard`: discovers `codexHome` (default `~/.codex` and explicit `CODEX_HOME`) and `accountId` from the fake helper reply, saves `codexQuota` without `validatedVersion`, and prints what was added; a second `coord onboard` run makes no config change.
   - Unusable Codex during `coord onboard` (missing binary, signed out, API-key account, timeout, and `accountId: null`): finishes with exit 0, omits `codexQuota`, and prints the reason for each case.
   - Owner opt-out: `coord onboard --no-codex-quota` (and hand-edited `"codexQuota": null`) persists `codexQuota: null`, passes `doctor`, and a later `coord onboard` makes no helper call and does not re-add `codexQuota`.
   - `coord install --dry-run` with Codex on the roster makes zero calls to the Codex quota helper.
   - Existing `codexQuota` with a different signed-in account: interactive `confirm` returning `true` updates `accountId` (without setting `validatedVersion`), interactive `confirm` returning `false` keeps the saved binding (including any `validatedVersion`), and non-interactive keeps the saved binding and prints a warning.
   - Interactive `coord onboard` with saved `muse.delivery: "pull"` prompts via `confirm` and applies the owner's choice; non-interactive keeps `"pull"` and warns.

4. **`test/runLoop.recovery.test.ts`** (lightweight `quotaFixture` unit tests, no Git repos or network):
   - Updates the parameterized unconfirmed-account test (`acct-2`, `accountId: null`, and `{ status: "identity" }`): asserts `holds` is empty, `paused` is `false`, a single `[WARN]` line is logged across repeated ticks, and only one quota read occurs.
   - Adds a case where a `vendor-failure` usage-window hold with a matching `validatedVersion` rechecks at deadline and receives a different account / `null` account ID / identity error: asserts the existing hold remains in place, is not released, logs a warning once, and stops further quota reads.

## Alternatives Rejected

1. **Making `buildWorkspaceConfig` and `install()` asynchronous to run interactive prompts and `readCodexQuota` inside `install()`.**
   - Rejected because `buildWorkspaceConfig`, `install`, and `onboard` are synchronous across the codebase and test suite; all other async/interactive setup steps (`chooseOnboardAccount`, `verifyInstallAccount`, `resolveInstallBaseBranch`, `chooseProjectChecks`) already execute in `src/cli.ts` and pass resolved inputs into `setup.onboard` / `setup.install`. Keeping `buildWorkspaceConfig` synchronous preserves existing architecture and testability while still enforcing safe non-interactive defaults when called directly.

2. **Representing `codexQuota` opt-out with a separate boolean field (e.g., `codexQuotaDisabled: true`).**
   - Rejected because adding a second mutually exclusive field creates invalid state combinations (`codexQuota` set alongside `codexQuotaDisabled: true`) and diverges from the repository's existing `dependencyInstall: dependencyInstallSchema.nullable().optional()` pattern. Using `codexQuota: null` keeps one single field in `AGENT_SETTING_GROUPS` with three clean states: `undefined` (unconfigured, eligible for discovery), object (configured), and `null` (disabled by owner).

3. **Reading Codex's `~/.codex/auth.json` login file to discover `accountId`.**
   - Rejected because issue #328 explicitly forbids reading Codex's login file; `readCodexQuota` already enforces the bounded, read-only `codex app-server` protocol and verifies account stability and `CODEX_HOME` matching.

4. **Treating `delivery: "pull"` from the initial pre-`onboard` commit (`72db53ab`) as a historical default for Claude/Codex/Antigravity/Grok.**
   - Rejected because doing so would reset owner-configured `delivery: "pull"` back to `"both"` on those agents, violating the safety goal and explicit acceptance criterion that `delivery: "pull"` on Claude, Codex, Antigravity, or Grok survives re-onboarding.

5. **Disabling `readCodexQuota` globally whenever `process.env.VITEST` is set.**
   - Rejected because tests exercising `runCli` with a fake `codex` executable on `PATH` should still run the real discovery path. Injecting `codexQuota?: CodexQuotaReader` on `CliDependencies` (defaulting to `readCodexQuota`) keeps production and test paths identical while letting tests substitute a fake Codex helper.

## Risks and Mitigations

- **Risk: Accidental real `codex` process spawn or network call in existing tests.**
  - *Mitigation:* Only one existing CLI test (`test/onboard.test.ts` default-roster happy path) runs `onboard` with `codex` on the roster; pass a fake `codexQuota` reader there, and write all new onboarding quota tests against a local fake Codex App Server helper script with no network access.
- **Risk: Breaking existing `terminalProfile` or `delivery` preservation tests when adding historical defaults.**
  - *Mitigation:* Every entry in the historical defaults table is verified against `git log` of `src/setupWorkspace.ts` and cross-checked against `test/install.terminalProfiles.test.ts` (e.g., `claude` keeps `"Basic"` because Claude's historical default was `"Pro"`, not `"Basic"`) and `test/install.mailbox.test.ts` (`cursor` keeps `"Basic"` and `"pull"`).
- **Risk: Unconfirmed Codex account warning spamming logs across ticks or restarts, or accidentally releasing an existing hold.**
  - *Mitigation:* Setting `resource.terminal` halts further quota reads for the action, `resourceBindingChecks` prevents repeat initial checks on subsequent actions, and gating the `[WARN]` emission on both an in-memory set and existing journal `resource-observation` events ensures at most one warning without touching or releasing any existing hold.
- **Risk: Future agent settings added to `agentConfigSchema` silently dropped on re-onboard.**
  - *Mitigation:* `AGENT_SETTING_GROUPS` is typed with `satisfies Record<keyof AgentConfig, AgentSettingGroup>` (compile-time failure on `pnpm typecheck`) and verified against `Object.keys(agentConfigSchema.shape)` in `test/install.configuration.test.ts`.

## Conclusion

This plan delivers all three parts of issue #328 with minimal, localized changes across existing modules and no new files: exhaustive compile-time and test-enforced preservation of owner and custom defaulted agent settings with clear reset/ambiguity logging, bounded read-only `codexQuota` auto-discovery and remembered opt-out during onboarding/install, and warn-once non-holding runtime behavior when a bound Codex account cannot be confirmed.
