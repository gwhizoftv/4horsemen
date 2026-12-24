# Issue 299 Implementation Plan — macOS Terminal Profile Provisioning

Provision bundled macOS Terminal.app profiles matching the `terminalProfile` entries in workspace `config.json` during `coord install` and `coord onboard` (with a `--no-terminal-profiles` opt-out), report missing configured profiles in `coord doctor`, and add `coord profiles <list|install|export|reset>` management commands.

## Exact File List to be changed or deleted

- `src/setupWorkspace.ts` — update `agentOwnerUiDefaults()` so `grok`, `muse`, and `opencode` receive distinct default `terminalProfile` names (`Grok 1`, `Muse 1`, and `OpenCode 1`) alongside `Codex 1`, `Claude 1`, `Cursor 1`, and `Gemini 1`; preserve an existing saved agent's `terminalProfile` in `buildWorkspaceConfig()` so reinstalls do not overwrite owner customizations.
- `src/install.ts` — add optional `skipTerminalProfiles?: boolean` to `InstallOptions` and `OnboardOptions`; invoke macOS Terminal profile provisioning in `install()` after writing workspace configuration (respecting `dryRun`, `home === null`, `skipTerminalProfiles`, and non-macOS no-op); forward `skipTerminalProfiles` in `onboard()` to both `install()` and `doctor()`.
- `src/doctor.ts` — add `terminalProfiles: 24` to `DOCTOR_CODES`; add optional `skipTerminalProfiles?: boolean` to `DoctorOptions`; add read-only `checkTerminalProfiles()` in `doctor()` to report missing configured macOS Terminal profiles with bundled-vs-custom remediation while keeping `inspectStartupAgent()` unaffected.
- `src/cli.ts` — add `--no-terminal-profiles` to `onboard` and `install`; add `coord profiles <list|install|export|reset>` commands, `booleanFlags.profiles`, `help` usage, `commandDescriptions.profiles`, and an optional `terminalProfileBackend` override on `CliDependencies` for isolated testing.
- `docs/coord-driver.md` — update the documented `terminalProfile` defaults and note automatic macOS profile provisioning and `coord profiles`.
- `docs/setup-workspace.md` — update the OpenCode example `terminalProfile` value to `OpenCode 1` and document `--no-terminal-profiles` and `coord profiles`.
- `test/install.test.ts` — update the existing default `terminalProfile` assertions for `grok`, `opencode`, and `muse`, and add tests for profile provisioning during `install()`, custom-profile and default-profile preservation, repeat-install idempotency, `--dry-run`, `skipTerminalProfiles`, and retaining saved `terminalProfile` overrides.
- `test/doctor.test.ts` — add tests for `DOCTOR_CODES.terminalProfiles` findings and remediations (bundled and custom missing profiles, passing after install, skipped under `home: null` and `skipTerminalProfiles`, excluded from `inspectStartupAgent()`).
- `test/onboard.test.ts` — add a test verifying `coord onboard --no-terminal-profiles` skips profile provisioning while still succeeding and recording the owner workspace locator.
- `test/cli.test.ts` — add tests for `coord profiles list`, `coord profiles install`, `coord profiles export`, `coord profiles reset`, `--no-terminal-profiles`, confirmation handling, running-Terminal reset refusal, non-macOS refusal, and `coord profiles --help`.

## Exact file list to be created

- `src/terminalProfiles.ts` — dedicated macOS Terminal.app profile module owning:
  - Bundled template discovery and validation under `templates/terminal-profiles/` (rejecting path traversal via `containedPath`, checking `type === "Window Settings"`, matching `name`, and forbidding startup/path keys).
  - Canonical XML1 plist key/value reading (tracking nested `<dict>` depth so binary `<data>` color/font blobs never fail JSON conversion) and `/usr/bin/plutil` keypath escaping (`\` and `.`).
  - Profile presence checks against `com.apple.Terminal` (`Window Settings`, plus macOS built-in Initial Settings profiles when `Default Window Settings` is absent because Terminal.app has never initialized preferences, plus best-effort live Terminal query when Terminal.app is running and a target appears absent).
  - Non-destructive provisioning (`provisionTerminalProfiles`): detects macOS (`darwin`), skips existing customized profiles, imports missing bundled profiles via:
    - Live AppleScript `open POSIX file` when `Terminal.app` is running on the real host (guarded by `if exists settings set`, snapshotting window IDs and default/startup settings, closing only the newly created temporary window matching that profile, and verifying `exists settings set` — avoiding both stale in-memory caches and `Terminal.app` overwriting `defaults` on exit).
    - Offline `/usr/bin/defaults export` + `/usr/bin/plutil -replace` + `/usr/bin/defaults import` when `Terminal.app` is not running (opening zero windows and requiring no GUI/Automation permissions).
    - Direct isolated `<home>/Library/Preferences/com.apple.Terminal.plist` read/write via `/usr/bin/plutil` + atomic rename when an explicit `home` directory override is passed by tests, and no-op when `home === null`.
  - Post-import verification confirming every newly installed profile exists and neither `Default Window Settings` nor `Startup Window Settings` changed.
  - Sanitized profile export (`exportTerminalProfiles`) extracting from `Window Settings`, stripping `CommandString`, `RunCommandAsShell`, `BackgroundImageBookmark`, `WorkingDirectory`, and `InitialWorkingDirectory` via `/usr/bin/plutil -remove`, validating with `/usr/bin/plutil -lint`, and refusing to overwrite existing files without `--force`.
  - Safe bundled profile reset (`resetTerminalProfiles`) refusing when `Terminal.app` is currently running on the real host (preventing duplicate profile creation and exit-time preference clobber), requiring explicit confirmation or `--yes`, replacing only bundled entries in `Window Settings`, and verifying default/startup settings remain untouched.
  - Formatted status output matching the checklist style (`Configuring macOS Terminal profiles...`, `✓ <name>  Already installed` / `Installed` / `Would install`, `Terminal profiles ready.`).
- `templates/terminal-profiles/` — directory containing the 8 bundled, sanitized macOS XML1 `.terminal` profile templates (approved via the directory path because `.terminal` names contain spaces):
  - Claude 1.terminal — teal background matching the existing Claude 1 visual palette, `SFMono-Regular` 18pt, 80x70, `Bell: false`, `useOptionAsMetaKey: true`, `shellExitAction: 1`, `warnOnShellCloseAction: 0`.
  - Codex 1.terminal — violet/purple background matching Codex 1, `SFMono-Regular` 18pt, 80x70, `deleteSendsBackspace: true`, `useOptionAsMetaKey: true`, stripped of `CommandString` and `RunCommandAsShell`.
  - Cursor 1.terminal — deep burgundy background matching Cursor 1, `SFMono-Regular` 18pt, 80x70, `WindowTitle` corrected to `Cursor 1`.
  - Grok 1.terminal — deep burgundy/crimson background with crisp light text for the Grok seat, `SFMono-Regular` 18pt, 80x70, `WindowTitle: Grok 1`.
  - Gemini 1.terminal — royal blue background with crisp white text matching Gemini 1, `SFMono-Regular` 18pt, 80x70, `FontAntialias: true`, `UseBrightBold: false`.
  - Muse 1.terminal — distinct deep emerald/forest green background with crisp light text, `SFMono-Regular` 18pt, 80x70, `WindowTitle: Muse 1`.
  - OpenCode 1.terminal — distinct warm dark amber/bronze background with crisp light text, `SFMono-Regular` 18pt, 80x70, `WindowTitle: OpenCode 1`.
  - Coordinator 1.terminal — clean high-contrast light background with black text and gray cursor matching the Coordinator palette, `SFMono-Regular` 18pt, `FontAntialias: true`, stripped of `CommandString`, `RunCommandAsShell`, and `BackgroundImageBookmark`.
- `test/terminalProfiles.test.ts` — focused unit tests for `src/terminalProfiles.ts` and all 8 bundled templates (cross-platform tests using an injected backend plus darwin-gated `/usr/bin/plutil` round-trip tests in isolated temporary directories).

## Reuse and Scope

### Reused existing code, types, helpers, and fixtures

- `src/tmux.ts`: reuses `resolveTerminalProfile(agent)` to determine each configured agent's effective Terminal profile name. Existing AppleScript tab launch (`ownerTerminalOpenAppleScript`) and window close idioms remain completely untouched.
- `src/setupWorkspace.ts`: reuses `agentOwnerUiDefaults`, `EffectOptions`, `Logger`, and `buildWorkspaceConfig` so Terminal profile changes participate in the existing `effects.changes` idempotency and `--dry-run` contract.
- `src/paths.ts`: reuses `containedPath()` to prevent path traversal when resolving bundled templates under `templates/terminal-profiles/` and export output files under `--out`.
- `src/cli.ts`: reuses `parseArgs`, `booleanFlags`, `allowedFlags`, `flagIsSet`, `requireFlag`, `resolveStart`, `confirm` (`defaultConfirm`), `commandDescriptions`, and `coordinatorSourceRoot`.
- `src/workspace.ts` and `src/gitExec.ts`: reuses `resolveWorkspaceFromWorktree`, `worktreeRoot`, `localConfigGet`, and `OWNER_WORKSPACE_CONFIG_KEY` so `coord profiles` resolves the active workspace when run inside an onboarded repository or agent clone and falls back cleanly to the bundled catalog only when no workspace locator is present.
- `src/install.ts`: follows the existing `home?: string | null` isolation pattern already established by `syncAgentTrust` (`src/agentTrust.ts`) and `syncAntigravityStatusLine` (`src/agentHookSync.ts`) so tests never mutate the host user's macOS Terminal preferences.
- `src/doctor.ts`: reuses `DOCTOR_CODES`, `DoctorFinding`, `DoctorReport`, and `renderDoctorReport`.
- `test/support/workspaceFixture.ts`: reuses `makeProduct`, `ensureBuilt`, `repoRoot`, `silence`, `writeDeclaration`, and `declaredChecks` in existing test files.

### Justification for every new file

- `src/terminalProfiles.ts`: isolates macOS Terminal preference/plist/AppleScript mechanics behind a testable backend interface rather than mixing platform-specific `plutil`/`defaults`/`osascript` logic into `src/install.ts`, `src/doctor.ts`, and `src/cli.ts`.
- `templates/terminal-profiles/` (8 `.terminal` files): macOS Terminal natively imports and exports XML property list `.terminal` files (one per profile), directly implementing the bundled template structure requested in issue 299 for every default agent profile plus Coordinator 1.
- `test/terminalProfiles.test.ts`: matches the one-test-file-per-module convention and is automatically discovered by the fast Vitest suite without modifying any Vitest configuration.

### Scope boundaries

- No changes to runtime config schema, agent launch AppleScript, Git hooks, hook manifest digests, or shell bootstrap.
- `coord uninstall` intentionally leaves macOS Terminal profiles untouched because they are user-global preferences shared across repositories and may contain owner customizations.
- Zero new npm dependencies; uses macOS system utilities (`/usr/bin/plutil`, `/usr/bin/defaults`, `/usr/bin/pgrep`, `/usr/bin/osascript`) only on `darwin`.

## Tests

### New test file: `test/terminalProfiles.test.ts`

1. **Bundled template validation (cross-platform + darwin `plutil -lint`)**: verifies all 8 files in `templates/terminal-profiles/` exist, declare `type: Window Settings` and `name` matching the filename stem, contain zero disallowed keys (`CommandString`, `RunCommandAsShell`, `BackgroundImageBookmark`, `WorkingDirectory`, `InitialWorkingDirectory`) and zero machine-specific paths (`/Users/...`, `/Volumes/...`), and pass `/usr/bin/plutil -lint` on macOS.
2. **XML plist parser & keypath escaping**: verifies top-level `Window Settings` key extraction across nested `<dict>` structures and `<data>` blobs, XML entity unescaping, `Default Window Settings` / `Startup Window Settings` reading, and dot/backslash escaping for `plutil`.
3. **Provisioning semantics (injected backend, cross-platform)**:
   - Skips silently on non-`darwin` platforms.
   - Installs only missing bundled profiles; preserves already-installed customized profiles untouched; verifies `Default Window Settings` and `Startup Window Settings` remain unchanged.
   - Reports missing custom profiles (no bundled template) without failing already-installed profiles.
   - Live-Terminal path (`isTerminalRunning: true`) imports missing profiles via the AppleScript opener (asserting generated script guards with `exists settings set`, snapshots window IDs, preserves default/startup settings, and closes only matching newly created windows) and surfaces a clear remediation when Automation is denied instead of mutating `defaults` behind a running Terminal.
   - Offline path (`isTerminalRunning: false`) imports via `defaults`/`plutil` without invoking `osascript`.
   - `--dry-run` records planned changes without mutating preferences.
4. **Reset & export semantics (injected backend + darwin `plutil` round-trip in temp dir)**:
   - `resetTerminalProfiles` refuses when `Terminal.app` is running on the real host; succeeds when offline, overwriting only targeted bundled profiles while keeping unrelated profiles and `Default Window Settings` intact; rejects unknown profile names without a bundled template.
   - `exportTerminalProfiles` extracts customized profiles, strips `CommandString`, `RunCommandAsShell`, `BackgroundImageBookmark`, `WorkingDirectory`, and `InitialWorkingDirectory`, validates output with `plutil -lint`, blocks path traversal names, and refuses overwrite unless `force: true`.
   - On `darwin`, executes real `/usr/bin/plutil` install -> idempotent reinstall -> export -> reset round-trip against an isolated temporary plist file (never touching the host user's preferences).

### Extended existing test files

- `test/install.test.ts`:
  - Update default `terminalProfile` expectations for `grok` (`Grok 1`), `opencode` (`OpenCode 1`), and `muse` (`Muse 1`).
  - Verify `install()` provisions missing profiles matching `config.json` plus `Coordinator 1` into an isolated `home`, preserves existing customized profiles and `Default Window Settings`, records zero changes on repeat install, writes no plist under `dryRun: true`, skips under `skipTerminalProfiles: true`, and preserves a customized `terminalProfile` in saved `config.json` across reinstall.
- `test/doctor.test.ts`:
  - Verify `doctor()` reports `DOCTOR_CODES.terminalProfiles` (24) when a configured profile is missing (with bundled vs custom remediation), reports zero findings after installation, skips when `home: null` or `skipTerminalProfiles: true`, and does not emit `terminalProfiles` findings from `inspectStartupAgent()`.
- `test/onboard.test.ts`:
  - Verify `coord onboard --no-terminal-profiles` skips Terminal profile creation and still exits 0 and writes the owner workspace locator.
- `test/cli.test.ts`:
  - Verify `coord profiles list`, `coord profiles install` (`--dry-run`, `--all`, workspace-scoped, unknown profile error), `coord profiles export` (`--out`, sanitization, overwrite refusal without `--force`), `coord profiles reset` (confirmation declined vs accepted, `--yes`, running-Terminal refusal), `--no-terminal-profiles` on `install`/`onboard`, non-macOS refusal, and `coord profiles --help`.

### Commands to verify during implementation

- Focused tests while developing: `pnpm vitest run test/terminalProfiles.test.ts`, `pnpm vitest run --config vitest.system.config.ts test/install.test.ts test/onboard.test.ts test/cli.test.ts`, `pnpm vitest run test/doctor.test.ts`.
- Pre-commit hook runs `pnpm check:fast` (`pnpm lint && pnpm typecheck && pnpm test:fast && pnpm test:system`); coordinator runs full checks including `pnpm test:e2e` because `templates/terminal-profiles/` changes.

## Alternatives Rejected

1. **Running `defaults import com.apple.Terminal` unconditionally even when `Terminal.app` is running**: Rejected because `Terminal.app` caches `Window Settings` in memory at startup; externally written profiles do not appear in AppleScript `settings sets` until restart, and `Terminal.app` can flush its stale in-memory dictionary on exit and erase newly installed profiles. Using AppleScript `open POSIX file` for missing-profile import when `Terminal.app` is running (and refusing `reset` until `Terminal.app` is quit) avoids both silent failures and data loss.
2. **Always importing via `open -a Terminal` (including for `reset` or headless installs)**: Rejected for three reasons: (a) opening a `.terminal` file when a profile with that name already exists causes `Terminal.app` to create numbered duplicates (such as `Claude 1 1`) instead of replacing it, breaking `reset`; (b) it launches `Terminal.app` and requires GUI/Automation permissions even on headless SSH sessions or users running from another terminal emulator; (c) offline `defaults`/`plutil` import handles non-running Terminal cleanly with zero window flashes.
3. **Provisioning Terminal profiles inside the shell bootstrap script instead of `coord install` / `coord onboard`**: Rejected because bootstrap runs once before any repository is onboarded and has no `config.json` to match. Provisioning during `coord install` and `coord onboard` (plus standalone `coord profiles install`) directly matches configured workspace profiles, integrates with `EffectOptions` (`--dry-run`, idempotency) and `coord doctor`, and keeps bootstrap fixtures isolated from host Terminal preferences.
4. **Converting Terminal plists via `plutil -convert json`**: Rejected because `.terminal` files embed binary `NSKeyedArchiver` `<data>` blobs for `NSColor` and `NSFont`, which `plutil -convert json` rejects. Operating on canonical XML1 plists with `/usr/bin/plutil` preserves all binary color and font archives losslessly.
5. **Treating missing Terminal profiles as a doctor warning only or adding an opt-out field to the persisted install stamp**: Rejected because `coord doctor` already uses typed `DOCTOR_CODES` exit codes for actionable install drift (including non-blocking telemetry like `resourceTelemetry`), and forwarding `skipTerminalProfiles` in `onboard()` avoids failing `--no-terminal-profiles` without changing the workspace config schema.
6. **Removing Terminal profiles during `coord uninstall`**: Rejected because macOS Terminal profiles are user-global preferences shared across repositories and potentially customized by the owner.

## Risks and Mitigations

- **Live `Terminal.app` Automation permission denied (`-1743`) or headless GUI session while `Terminal.app` is running**: Live AppleScript import fails gracefully with a clear diagnostic and remediation (`Grant Automation permission for Terminal, or quit Terminal.app and run 'coord profiles install'`). During `coord install`, workspace clones, hooks, and config still complete cleanly rather than aborting half-wired; `coord doctor` reports the missing profiles with exit code 24, and `--no-terminal-profiles` provides an explicit opt-out.
- **Accidental modification of user's default or startup Terminal profile**: Both the offline `plutil`/`defaults` path and the live AppleScript path explicitly capture `Default Window Settings` and `Startup Window Settings` before importing/resetting, never write them, and verify post-operation that neither value changed.
- **Temporary window flash or leftover shell when importing into a running `Terminal.app`**: Bundled templates set `warnOnShellCloseAction = 0` and `shellExitAction = 1`, and the AppleScript records existing window IDs beforehand and closes only newly created windows whose tab uses the just-imported profile name (`close ... saving no`), never touching pre-existing owner windows.
- **Tests mutating the developer's real macOS Terminal preferences**: All tests pass either `home: null` (skips Terminal profile access), an explicit isolated `home` directory (operates strictly on `<home>/Library/Preferences/com.apple.Terminal.plist` with zero calls to host `defaults`, `pgrep`, or `osascript`), or an injected `TerminalProfileBackend`.
- **Plan file-map path matching for filenames containing spaces**: Because the coordinator's file-map extractor rejects tokens with spaces, `templates/terminal-profiles/` is listed explicitly in the creation list so all 8 space-named `.terminal` templates are authorized cleanly.
- **Preserving legacy customized `config.json` profiles on reinstall**: `buildWorkspaceConfig()` retains any existing `savedAgent.terminalProfile` so upgrading an existing workspace does not silently clobber owner-chosen profiles such as `Ocean` or `Grass`.

## Conclusion

This plan delivers end-to-end macOS Terminal profile provisioning for issue 299 with minimal, well-scoped changes: 8 sanitized `.terminal` templates under `templates/terminal-profiles/`, distinct default profiles for `grok`, `muse`, and `opencode`, a dedicated testable `src/terminalProfiles.ts` module that handles both running and offline `Terminal.app` safely without disturbing user customizations or default settings, automatic opt-out provisioning in `coord install` and `coord onboard`, exit-coded drift reporting in `coord doctor`, and the full `coord profiles list|install|export|reset` CLI surface with comprehensive fast and system tests.
