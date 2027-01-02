# Issue #404 Implementation Plan: Copilot Onboarding Readiness and Sandbox Execution Fixes

This plan resolves the three Copilot-specific onboarding and OS-sandbox execution defects in issue #404 with minimal, targeted changes that preserve existing architecture, sandbox restrictions, and non-Copilot behavior.

## Exact File List to be changed or deleted

### Production files
- `src/agentTrust.ts`
  - Add `CopilotConfiguredModel` (`{ model: string; source: "env" | "copilot-settings"; sourceLabel: string }`) and `copilotConfiguredModelWithSource(home, env)` using the existing precedence (`COPILOT_MODEL`, then `$COPILOT_HOME/settings.json`).
  - Keep `copilotConfiguredModel(home, env)` delegating to `copilotConfiguredModelWithSource(home, env)?.model ?? null` so existing callers retain identical behavior.
- `src/coordinatorRunner.ts`
  - Remove `psArgs`, `psOptions`, `spawnSync("ps", ...)`, and `execFile("ps", ...)`.
  - Use `processProbe.inspectSync(pid)`, `processProbe.inspectAsync(pid)`, `runnerProcessFingerprint(info)`, and `matchesRunnerProcess(record.command, info)` from `./processIdentity.js` in `publishClaim()`, `liveRunner()`, and `inspectRunner()`.
  - Preserve existing semantics:
    - `publishClaim()` throws an actionable error when the coordinator process cannot be identified.
    - `liveRunner()` and `inspectRunner()` treat `{ status: "unavailable" }` as unable to disprove ownership (returning `true` when `pidPresent` holds), `{ status: "not-found" }` as definitively not owned even when `process.kill(pid, 0)` returned `EPERM`, and `{ status: "found" }` via `matchesRunnerProcess`.
    - `inspectRunner()`, `observeRunner()`, `observeLiveRunners()`, `watchRunner()`, and `followRunner()` remain strictly asynchronous (never calling `spawnSync` for process inspection).
- `src/postComplete.ts`
  - Replace `processIdentity(pid)` (`spawnSync("/bin/ps", ...)`) with `processGroupIdentity(pid)` from `./processIdentity.js`.
  - Preserve exact failure semantics: returns `undefined` on `win32`, when process inspection is unavailable/not-found, or when `pgid !== pid`, leaving interrupted hooks behind manual confirmation (`post-complete-<pos>.stopped`) when identity cannot be verified.
- `scripts/lib/launcher.sh`
  - In `launcher_prepare_copilot()`:
    - Parse `sandbox_tmp=*` from `coord copilot-launch` output.
    - Require non-empty `sandbox_tmp` in automated issue mode (fail closed if absent).
    - Export `COORD_COPILOT_SANDBOX_TMPDIR="$sandbox_tmp"` in issue mode and unset `COORD_COPILOT_SANDBOX_TMPDIR` in manual/non-issue mode.
  - In `write_copilot_bash_wrapper()`:
    - Read `sandbox_tmp="${COORD_COPILOT_SANDBOX_TMPDIR:-}"` and require it in the fail-closed completeness check.
    - Remove `mkdir -p "$clone/.coord/tmp" 2>/dev/null || true`.
    - Validate before execution that `$sandbox_tmp` is absolute (`/*`), an existing non-symlink directory (`-d` and `! -L`), equals its canonical `pwd -P` path, and does not overlap `$clone`, `$coord_root`, or `$completes_root` in either direction (exit `126` on any violation).
    - On Linux (`bwrap`): bind-mount `--bind "$sandbox_tmp" "$sandbox_tmp"`, replace `--setenv TMPDIR "$clone/.coord/tmp"` with `--setenv TMPDIR "$sandbox_tmp"`, and add `--unsetenv TMP --unsetenv TEMP`. Keep `--ro-bind / / --dev /dev --proc /proc`, conditional `--tmpfs /tmp`, `--tmpfs "$coord_root"`, `--tmpfs "$completes_root"`, ancestor bind-mounts, protected read-only mounts, and `--remount-ro` intact.
    - On macOS (`sandbox-exec`): replace `env TMPDIR="$clone/.coord/tmp"` with `env -u TMP -u TEMP TMPDIR="$sandbox_tmp"`. Keep `/usr/bin/sandbox-exec -f "$sandbox_profile"` enforcement intact.
- `src/setupWorkspace.ts`
  - Extend `AgentSettingChoices` with optional `copilotModel?: string`.
  - In `agentSettings()`, apply `input.agentSettings.copilotModel` for `agent.id === "copilot"` **only** when `key === "model"` and `old === undefined` (never overwriting an explicit saved workspace model).
  - Add `COPILOT_SANDBOX_TMP_KEY = "coord.copilotSandboxTmp"`, `copilotSandboxTmpDir()`, `ensureCopilotSandboxTmpDir()`, and `removeCopilotSandboxTmpDir()`:
    - Derive a private per-clone host temp path `<safeTempBase>/coord-copilot-tmp-<uid>-<sha256(realClone).slice(0, 16)>` (mode `0o700`), choosing `<safeTempBase>` from `[env?.TMPDIR, tmpdir(), "/tmp"]` as the first existing real directory where `worktreeRoot(base) === null` and the derived child does not overlap `clone`, `coordRoot`, or `completesRoot` in either direction.
    - `ensureCopilotSandboxTmpDir()` creates the directory (`0o700`), verifies non-symlink directory ownership (`stat.uid === process.getuid()` and `(stat.mode & 0o022) === 0`), verifies non-overlap and `worktreeRoot(dir) === null`, and records the canonical path in clone local config `coord.copilotSandboxTmp` (if changed).
    - `removeCopilotSandboxTmpDir()` checks both recorded `coord.copilotSandboxTmp` and the deterministic path, strictly validating non-symlink directory, matching `uid`, basename prefix `coord-copilot-tmp-<uid>-`, and non-overlap before removal, respects `options.dryRun` / `options.discarding`, logs/records `options.changes`, unsets `coord.copilotSandboxTmp` when retained, and prunes any legacy empty `$clone/.coord/tmp`.
  - Extend `CopilotSandboxPaths` with `sandboxTmp: string`.
  - In `renderCopilotMacSandboxProfile(paths)`: validate `paths.sandboxTmp` does not overlap `paths.clone`, `paths.coordRoot`, or `paths.completesRoot`; replace `(subpath <clone/.coord/tmp>)` with `(subpath ${seatbeltString(paths.sandboxTmp)})`.
  - In `writeCopilotMacSandboxProfile()`: remove `mkdirSync(join(clone, ".coord", "tmp"), ...)`.
  - In `checkCopilotSandboxHost(env?, osPlatform?, probeRunner?)`:
    - Create and pass an external `sandboxTmp` (`join(realProbeDir, "sandbox-tmp")`, mode `0o700`) in the macOS probe profile.
    - After the existing `/bin/true` (Linux) or `/usr/bin/true` (macOS) sandbox probe succeeds, run the process-identification capability probe inside the sandbox using `sandboxProcessProbeSpec(osPlatform, process.pid)` from `./processIdentity.js`.
    - Throw an actionable platform-specific error when process identification fails inside the sandbox (distinct from basic `bwrap`/`sandbox-exec` unavailability).
- `src/doctor.ts`
  - Extend `DoctorOptions` with optional `copilotCheck?: CopilotOnboardingResult` and optional `copilotSandboxCheck?: typeof checkCopilotSandboxHost`.
  - In `doctor()` when `copilotSeat !== undefined`:
    - When `options.copilotCheck` is supplied (from `coord onboard`), append `options.copilotCheck.findings` as `DOCTOR_CODES.toolchain` findings, omit duplicate offline missing/stale auth findings already covered by `copilotCheck`, and suppress the offline-only `"not verified offline"` warning when `copilotCheck.authVerified` is `true`.
    - When `options.copilotCheck` is omitted (standalone `coord doctor`), preserve existing offline CLI + `inspectCopilotAuth()` behavior.
    - Run `(options.copilotSandboxCheck ?? checkCopilotSandboxHost)(env)` and emit an actionable `DOCTOR_CODES.toolchain` finding if either sandbox execution or in-sandbox process identification fails.
- `src/install.ts`
  - Extend `OnboardOptions` with optional `copilotCheck?: CopilotOnboardingResult`.
  - In `onboard()`:
    - Forward `copilotCheck` to `doctor()`.
    - If `(options.agents ?? DEFAULT_AGENTS).includes("copilot")` and `options.copilotCheck === undefined`, pass a fail-closed unresolved `CopilotOnboardingResult` finding so programmatic callers cannot report successful onboarding while Copilot sign-in/model verification is unresolved.
  - In `unwireAgentClone()`:
    - Call `removeCopilotSandboxTmpDir(clone, effects, input.env)` for `agent.id === "copilot"` **before** `clearCloneIdentity()` and **outside** `if (!deleteClones)` so deselection, `coord uninstall`, and `coord uninstall --delete-clones` all clean up the external sandbox temp directory (while keeping legacy empty `$clone/.coord/tmp` pruning).
- `src/cli.ts`
  - Add optional `copilotProbe?: CopilotCatalogProbe` to `CliDependencies`.
  - Import `COPILOT_MODEL_PATTERN` and `verifyCopilotOnboarding` from `./copilotOnboarding.js` and reuse `COPILOT_MODEL_PATTERN` in `resolveConcreteCopilotModel()` and `prepareCopilotLaunch()`.
  - In `command === "onboard"`:
    - Only when `agents.includes("copilot")` (skipped completely for workspaces without Copilot):
      - Call `verifyCopilotOnboarding({ savedAgent: savedChecks?.agents.find((a) => a.id === "copilot"), cwd: productRoot, home: dependencies.home, env: io.env, probe: dependencies.copilotProbe, log: io.stdout })`.
      - If `copilotCheck.defaultModelToSave !== undefined`, set `agentSettings.copilotModel = copilotCheck.defaultModelToSave`.
      - Pass `copilotCheck` to `setup.onboard(...)`.
  - In `prepareCopilotLaunch()`:
    - Replace `mkdirSync(join(clone, ".coord", "tmp"), ...)` with `ensureCopilotSandboxTmpDir({ clone, coordRoot: sandboxPaths.coordRoot, completesRoot: sandboxPaths.completesRoot, env: io.env })`.
    - Pass `sandboxTmp` in `sandboxPaths` to `writeCopilotMacSandboxProfile()` and emit `sandbox_tmp=${sandboxTmp}` in stdout lines.
- `src/prepareAgentBranch.ts`
  - Add `isOwnGitWorktreeRoot(path: string): boolean`:
    - Verify `existsSync(path)`.
    - Verify `lstatSync(join(path, ".git"), { throwIfNoEntry: false })` exists, is not a symlink, and is a directory or regular file (supporting both standard clones and linked worktrees).
    - Verify `worktreeRoot(path)` is non-null and `realpathSync(top) === realpathSync(path)`.
    - Verify `isGitWorktree(path)` (rejecting bare repos / `.git` directories and preserving `withPlainClones` test double semantics).
  - Replace `!existsSync(agent.root) || !isGitWorktree(agent.root)` with `!isOwnGitWorktreeRoot(agent.root)` in both `snapshotCloneReadiness()` and `planManualClone()`.

### Test files
- `test/onboard.test.ts` — Add Copilot onboarding readiness tests and `probeCopilotCatalog()` ACP stub unit tests.
- `test/doctor.test.ts` — Extend Copilot doctor tests to verify the in-sandbox process-identification capability check (passing and failing with actionable diagnostic).
- `test/install.launchers.test.ts` — Update Copilot launcher/sandbox tests for `sandbox_tmp` / `COORD_COPILOT_SANDBOX_TMPDIR`, verify `$TMPDIR` isolation and `git -C "$TMPDIR"` non-inheritance, verify fail-closed checks on bad `COORD_COPILOT_SANDBOX_TMPDIR`, and verify in-sandbox `claimRunner`, `liveRunner`, `observeRunner`, and `postComplete` (`processGroupIdentity` / recovery) execution inside real `copilot-bash` while `/bin/ps` stays blocked on macOS.
- `test/install.uninstall.test.ts` — Extend Copilot deselection/uninstall tests to verify cleanup of the external Copilot sandbox temp directory across deselection, `uninstall`, `uninstall --delete-clones`, and `--dry-run`.
- `test/cli.test.ts` — Update the EPERM/unavailable-probe test to spy on `processProbe` instead of stubbing `ps` on `PATH`; strengthen the non-blocking observer test to assert neither `ps` nor `osascript` runs via `spawnSync`; add focused parser unit tests for Linux `/proc` and macOS `proc_bsdinfo` / `KERN_PROCARGS2`; verify `copilot-launch` emits a valid isolated `sandbox_tmp=` path and cleans up its temp directory.
- `test/runLoop.publication.test.ts` — Replace the test's `spawnSync("/bin/ps", ...)` capability check with `processGroupIdentity(pid) !== undefined` so the interrupted-hook test runs accurately inside Copilot's macOS Seatbelt sandbox.
- `test/prepareAgentBranch.test.ts` — Add regression tests verifying `prepareAgentIssueBranches()`, `makeAgentClonesBaseReady()` (including `force-wipe`), and `makeManualClonesBaseReady()` (`dry-run`, `preflight`, `apply`) skip a plain subdirectory (and a subdirectory with a bogus `.git` entry) inside an enclosing Git repository without mutating the enclosing repository.

## Exact file list to be created

- `src/processIdentity.ts`
  - Zero-dependency, sandbox-compatible process identification shared across `src/coordinatorRunner.ts`, `src/postComplete.ts`, and `src/setupWorkspace.ts` (avoiding circular imports between those three modules).
  - Implements:
    - **Linux** (sync via `node:fs`, async via `node:fs/promises`, zero subprocesses): reads `/proc/<pid>/stat` (locating `comm` end via `lastIndexOf(")")` to handle spaces/parentheses, rejecting `state` `"Z"`/`"X"`, extracting `pgid` field 5 and `starttime` field 22), caches boot time `btime` from `/proc/stat`, and reads `/proc/<pid>/cmdline` (raw UTF-8 NUL-separated argv, falling back to `comm`). Distinguishes absent/other-user PIDs (`{ status: "not-found" }` when `/proc/self/stat` is readable) from unavailable `/proc` (`{ status: "unavailable" }`).
    - **macOS (`darwin`)** (sync via `spawnSync`, async via `promisify(execFile)`, zero setuid binaries): invokes `/usr/bin/osascript -l JavaScript` using `ObjC.import("Foundation")` and `ObjC.bindFunction` for `proc_pidinfo` (`PROC_PIDTBSDINFO = 3`, 136-byte `struct proc_bsdinfo`) and `sysctl` (`[CTL_KERN=1, KERN_PROCARGS2=49, pid]`, with one 2x resize retry on growth). Parses `pbi_pid` (offset 12), `pbi_status` (offset 4, rejecting `SZOMB = 5`), `pbi_pgid` (offset 100), `pbi_start_tvsec` (offset 120, uint64LE), `pbi_start_tvusec` (offset 128, uint64LE), `pbi_comm` (offset 48..64), and strictly the first `argc` NUL-terminated UTF-8 strings from `KERN_PROCARGS2` (never reading process environment variables). Returns `{ status: "not-found" }` when `proc_pidinfo` returns `!== 136` (missing PID, zombie, or another user's PID) and `{ status: "unavailable" }` if `osascript` fails/times out/emits invalid JSON.
    - **Other POSIX**: fallback to `ps` only outside Linux/macOS/`win32`; `win32` returns `{ status: "unavailable" }`.
    - Exports `ProcessInfo`, `ProcessProbeResult`, `processProbe`, `inspectProcessSync`, `inspectProcessAsync`, `processGroupIdentity`, `runnerProcessFingerprint`, `matchesRunnerProcess`, `sandboxProcessProbeSpec`, `parseLinuxProcStat`, `parseMacProcBsdInfo`, and `parseMacProcArgs2`.
- `src/copilotOnboarding.ts`
  - Dedicated Copilot onboarding verification module, parallel to `src/codexQuota.ts` (one-shot JSON-RPC stdio client + onboarding readiness evaluator), avoiding bloat and circular imports in `src/cli.ts`, `src/install.ts`, `src/doctor.ts`, and `src/agentTrust.ts`.
  - Exports `COPILOT_DEFAULT_MODEL = "mai-code-2"`, `COPILOT_MODEL_PATTERN`, `CopilotModelSelection`, `CopilotCatalogModel`, `CopilotCatalogProbeResult`, `CopilotCatalogProbe`, `CopilotOnboardingFinding`, `CopilotOnboardingResult`, `resolveCopilotModelSelection()`, `probeCopilotCatalog()`, and `verifyCopilotOnboarding()`.
  - `probeCopilotCatalog()`:
    - Resolves `copilot` with `~/.local/bin` prepended to `PATH` (matching `src/doctor.ts` and `scripts/lib/launcher.sh`).
    - Creates a disposable temp `COPILOT_HOME` seeded with read-only copies of `config.json`, `settings.json` (with `model` removed for non-BYOK so an invalid/unavailable saved model never blocks fetching the account's live catalog while preserving `storeTokenPlaintext` and other settings), and `providers.json` — guaranteeing global `$COPILOT_HOME` files and session state are never mutated.
    - Strips `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, and `COPILOT_ALLOW_ALL`, sets `COPILOT_AUTO_UPDATE=false` and `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`, and strips `COPILOT_MODEL` for non-BYOK (passing `COPILOT_MODEL: byokModel` only for BYOK explicit selections).
    - Spawns `copilot --acp --no-auto-update --disable-builtin-mcps --disable-client-telemetry --log-dir <tempLogs>`, sends JSON-RPC `initialize` (`id: 1`) then `session/new` (`id: 2`), enforces a bounded timeout (15s with shutdown reserve for `SIGTERM` -> `SIGKILL` -> `close`) and bounded output cap (1 MiB), and always removes the temp directory in `finally`.
    - Parses `result.models.availableModels` (falling back to `result.configOptions` entry `id === "model"`), extracting `{ id, enablement: _meta?.copilotEnablement ?? null, name }`. Classifies JSON-RPC error `code === -32000` or auth-related errors as `{ status: "unauthenticated", reason }` and network/timeout/protocol/exit errors as `{ status: "unverifiable", reason }`.
  - `verifyCopilotOnboarding()`:
    - Resolves model precedence: workspace agent `model` -> `COPILOT_MODEL` -> `$COPILOT_HOME/settings.json` -> default `"mai-code-2"`.
    - Checks local syntax and rejects `"auto"` without replacing the user's choice.
    - Checks CLI availability and offline auth via `inspectCopilotAuth()`; when offline auth is missing/stale, reports sign-in remediation (`copilot login` / `COPILOT_GITHUB_TOKEN`) **together with** any local model error or unchecked-model notice.
    - Otherwise runs the live `probe` (`probeCopilotCatalog` by default):
      - `ok`: verifies the selected model is present and enabled (`enablement === null || enablement === "enabled"`, rejecting `"required"`/`"disabled"`). Only when `selection.isDefault` and `"mai-code-2"` is enabled does it set `defaultModelToSave = "mai-code-2"`. On unavailable/disabled/invalid/`auto` models, explains how to select a concrete model and lists sample enabled concrete models from the live catalog without mutating user settings.
      - `unauthenticated`: reports expired/missing auth suggesting `copilot login` together with model error/unchecked notice.
      - `unverifiable`: explains what remains unchecked and how to retry (`coord onboard`), never setting `defaultModelToSave` and never marking `verified = true`.
    - Logs the selected model and its exact source (or unresolved checks).

## Reuse and Scope

### Existing functions, types, helpers, tests, and fixtures reused
- `src/agentTrust.ts`: `agentCopilotHome`, `copilotConfiguredModel`, `inspectCopilotAuth`, `isObject` (via existing module).
- `src/hookPolicy.ts`: `resolvesExecutable`.
- `src/hash.ts`: `sha256`.
- `src/paths.ts`: `isPathInside`, `assertNoSymlink`.
- `src/gitExec.ts`: `worktreeRoot`, `isGitWorktree`, `localConfigGet`, `localConfigSet`, `localConfigUnset`.
- `src/setupWorkspace.ts`: `AgentSettingChoices`, `agentSettings`, `buildWorkspaceConfig`, `CopilotSandboxPaths`, `renderCopilotMacSandboxProfile`, `writeCopilotMacSandboxProfile`, `removeCopilotMacSandboxProfile`, `checkCopilotSandboxHost`, `effectOptions`.
- `src/copilotSandbox.ts`: `assertCopilotLaunchReady` automatically inherits the enhanced `checkCopilotSandboxHost()` preflight with zero edits required.
- `src/doctor.ts`: `DOCTOR_CODES`, `DoctorFinding`, `DoctorReport`, `DoctorOptions`, `renderDoctorReport`.
- `src/install.ts`: `onboard`, `install`, `unwireAgentClone`, `savedGitHubAccount`, `DEFAULT_AGENTS`.
- `src/cli.ts`: `CliDependencies`, `resolveConcreteCopilotModel`, `prepareCopilotLaunch`, `reviewAgentSettings`.
- `test/support/workspaceFixture.ts`, `test/support/installFixture.ts`, `test/support/repositoryTemplate.ts`, `test/support/plainClones.ts`: existing test fixtures extended in place across existing test files (`test/onboard.test.ts`, `test/doctor.test.ts`, `test/install.launchers.test.ts`, `test/install.uninstall.test.ts`, `test/cli.test.ts`, `test/runLoop.publication.test.ts`, `test/prepareAgentBranch.test.ts`).

### Justification for every new file and dependency
- **No new npm or OS dependencies**: uses only Node built-ins (`node:fs`, `node:fs/promises`, `node:child_process`, `node:os`, `node:path`, `node:util`), Linux `/proc`, stock macOS `/usr/bin/osascript` (preinstalled on all macOS versions, Intel and Apple Silicon, no Xcode CLT required, non-setuid), and the existing `copilot` CLI's documented `--acp` stdio protocol.
- **New file `src/processIdentity.ts`**: shared by `src/coordinatorRunner.ts`, `src/postComplete.ts`, and `src/setupWorkspace.ts`. Placing it in any of those three files would introduce circular dependencies (`postComplete.ts -> setupWorkspace.ts`, `coordinatorRunner.ts -> postComplete.ts`).
- **New file `src/copilotOnboarding.ts`**: encapsulates the one-shot JSON-RPC stdio client for `copilot --acp` and onboarding verification logic cleanly, mirroring `src/codexQuota.ts` and keeping `src/cli.ts`, `src/install.ts`, and `src/doctor.ts` decoupled.

### Scope discipline
- No unrelated edits to `githooks/`, `test/support/reclaimTmuxServers.ts`, `test/tmux.test.ts`, or non-Copilot agent launchers/sandboxes.
- `coord install` remains offline/deterministic; live Copilot auth and model catalog verification runs during `coord onboard`.
- Standalone `coord doctor` remains synchronous and read-only, adding only the synchronous in-sandbox process-identification capability probe inside `checkCopilotSandboxHost()`.

## Tests

All new test cases join existing test files and use the least expensive fixture needed for each behavior:

1. **`test/onboard.test.ts`** (Copilot onboarding readiness):
   - Default `mai-code-2`: with all three sources unset and a probe confirming `mai-code-2` enabled, `coord onboard` saves `"model": "mai-code-2"` into the Copilot entry in `coord-runtime/config.json`, logs the selected model and source, exits `0`, registers the owner workspace, and a subsequent `coord start` freezes `mai-code-2` into `start.json` and `copilot-launch` restores it even after later settings edits.
   - Explicit precedence & preservation: verifies `workspace config.json` > `COPILOT_MODEL` > `$COPILOT_HOME/settings.json`; confirms global `$COPILOT_HOME/settings.json` stays byte-for-byte untouched, env/settings overrides are not overwritten with `mai-code-2` in `config.json`, and re-onboarding preserves explicit workspace `model`.
   - Unavailable, enablement-required (`copilotEnablement: "required"`), invalid, and explicit `auto` models (in `COPILOT_MODEL` and in `settings.json`): onboarding exits non-zero, does not register the workspace or print `"Onboarded"`, does not silently replace the user's choice or save `mai-code-2`, and prints remediation naming available concrete models.
   - Authentication failures (missing offline auth, stale offline auth, live `unauthenticated` expired token) and `unverifiable` probe failures: suggests `copilot login` for auth failures, reports sign-in and model problems (`auto` / unchecked default) together in one run, explains what remains unchecked and how to retry on `unverifiable`, and never reports successful onboarding.
   - Non-Copilot workspaces: onboarding `--agents claude` never invokes `copilotProbe` and emits no Copilot checks.
   - `probeCopilotCatalog()` unit test (minimal temp-dir stub script, no Git repos): verifies ACP `initialize` -> `session/new` parsing, `copilotEnablement` extraction, `GH_TOKEN`/`GITHUB_TOKEN` stripping, read-only isolation of `$COPILOT_HOME/settings.json`, `-32000` auth error classification, network/timeout `unverifiable` classification, and clean child reaping.

2. **`test/doctor.test.ts`** (sandbox process-identification capability check):
   - Extends the Copilot doctor test to assert `checkCopilotSandboxHost()` passes on the current host and that when process identification inside the sandbox fails (via injected `copilotSandboxCheck` or failing `probeRunner` after `/usr/bin/true` succeeds), `doctor()` returns a `DOCTOR_CODES.toolchain` finding on `"copilot"` with an actionable diagnostic.

3. **`test/install.launchers.test.ts`** (sandbox `TMPDIR` isolation & in-sandbox process identification):
   - Updates the `start-copilot.sh` launcher test to emit `sandbox_tmp=` from fake `copilot-launch` and asserts `COORD_COPILOT_SANDBOX_TMPDIR` is exported in issue mode and unset in manual mode.
   - Extends the OS child-process isolation test inside real `.coord/bin/copilot-bash` (with a real `.git` repo in `clone`):
     - Asserts `renderCopilotMacSandboxProfile` grants `sandboxTmp` and does not reference `.coord/tmp`.
     - Verifies inside `copilot-bash` that `$TMPDIR` equals `sandboxTmp`, is writable, is outside `$clone` / `coordRoot` / `completesRoot`, `$clone/.coord/tmp` is not created, and `git -C "$TMPDIR" rev-parse --is-inside-work-tree` exits non-zero and does not resolve to `$clone`.
     - Verifies `copilot-bash` fails closed (exit `126`) when `COORD_COPILOT_SANDBOX_TMPDIR` is missing, symlinked, or inside `$clone`.
     - Executes a Node check **inside real `copilot-bash`** verifying `claimRunner()`, `liveRunner()`, `observeRunner()`, and `processGroupIdentity()` (for a detached child process group) all succeed inside the OS sandbox, while confirming `/bin/ps` remains blocked on macOS and all existing read/write denials still hold.

4. **`test/install.uninstall.test.ts`** (external `TMPDIR` cleanup):
   - Extends the Copilot deselection & uninstall test to create the external sandbox temp directory via `ensureCopilotSandboxTmpDir()` and verify it is removed on Copilot deselection, `uninstall`, and `uninstall --delete-clones`, left untouched on `--dry-run`, and never deletes a symlinked or non-matching path.

5. **`test/cli.test.ts`** & **`test/runLoop.publication.test.ts`** (process identity & `copilot-launch`):
   - Updates the EPERM/unavailable-probe test in `test/cli.test.ts` to use `vi.spyOn(processProbe, ...)` covering both unavailable and not-found outcomes under `EPERM`.
   - Strengthens the non-blocking observer test in `test/cli.test.ts` to confirm neither `ps` nor `osascript` is invoked via `spawnSync`.
   - Adds lightweight unit tests (no Git repos or child processes) for `parseLinuxProcStat` (including `comm` with spaces/parentheses and zombie state `Z`), `parseMacProcBsdInfo` (including `SZOMB`), and `parseMacProcArgs2` (UTF-8 args, empty args, stopping at `argc`).
   - Verifies `copilot-launch` emits `sandbox_tmp=` outside clone/coord/completes and outside any Git repo.
   - Updates `test/runLoop.publication.test.ts` line 298 to check `processGroupIdentity(pid) !== undefined` instead of `spawnSync("/bin/ps", ...)`.

6. **`test/prepareAgentBranch.test.ts`** (enclosing-repo safety regression tests):
   - Creates a real enclosing Git repository on a non-base branch with tracked and untracked files, places a plain subdirectory inside it (e.g. `<enclosing>/.coord/tmp/clone-codex`) plus a subdirectory with a bogus non-worktree `.git` file, and asserts `prepareAgentIssueBranches()`, `makeAgentClonesBaseReady()` (including `discardPolicy: "force-wipe"`), and `makeManualClonesBaseReady()` (`"dry-run"`, `"preflight"`, `"apply"`) all return `action: "skipped-missing"` and leave the enclosing repository's branch, `HEAD`, tracked files, and untracked files unchanged.

### Verification commands for implementation
During implementation, run each added/changed test file in full in the clone (`pnpm build` when tests exercise `dist/`, plus `pnpm exec vitest run --config vitest.config.ts ...` and `pnpm exec vitest run --config vitest.system.config.ts ...` for the touched test files only, plus `pnpm typecheck` and `pnpm lint` on touched files). Do not run the full suite manually; the coordinator owns final verification against the frozen issue baseline.

## Alternatives Rejected

1. **Weakening or bypassing macOS `sandbox-exec` / Linux `bwrap` for Copilot** (e.g., running tests outside `copilot-bash` or disabling Seatbelt on macOS):
   - Rejected: directly violates the issue's security requirement to preserve Copilot's OS sandbox restrictions and keep independent verification outside the agent sandbox.
2. **Using `/usr/bin/python3` (`ctypes`) or compiling a C helper binary on macOS for `sysctl`/`libproc`**:
   - Rejected: on stock macOS without Xcode Command Line Tools, `/usr/bin/python3` and `cc` are `xcrun` shims that fail or prompt to install CLT, and `/usr/bin/python3` inside Seatbelt incurred ~1.3s startup latency plus `xcrun_db` `EPERM` stderr noise in direct testing. `/usr/bin/osascript -l JavaScript` calling `proc_pidinfo` + `sysctl` via `ObjC.bindFunction` is preinstalled on all macOS hosts, requires no CLT or native npm build, runs in ~60 ms with zero stderr inside Seatbelt, and is non-setuid.
3. **Adding an external native FFI npm package (`koffi` / `ffi-napi`)**:
   - Rejected: introduces native addon compilation/prebuild fragility on Node >=26 for a small OS query that `/proc` (Linux) and `/usr/bin/osascript` (macOS) already solve with zero dependencies.
4. **Checking Copilot model availability via `copilot --help` or `copilot -p`**:
   - Rejected: `--help` does not reflect account-level authentication or model entitlements (explicitly called out in issue #404), and `copilot -p` consumes model turns/credits. `copilot --acp` (`initialize` + `session/new`) authenticates against the live account and returns the exact `availableModels` catalog including per-model `_meta.copilotEnablement` without invoking an LLM turn.
5. **Keeping `TMPDIR` inside `$clone/.coord/tmp` and relying only on `GIT_CEILING_DIRECTORIES`**:
   - Rejected: `hermeticGitEnv()` intentionally strips `GIT_CEILING_DIRECTORIES` (and third-party tools do not honor it). Moving `TMPDIR` outside the clone worktree eliminates enclosing-repo inheritance at the root, while hardening `src/prepareAgentBranch.ts` provides independent defense in depth.
6. **Putting Copilot's `TMPDIR` inside `coordRoot` or `completesRoot`**:
   - Rejected: both trees are read-denied / read-only remounted inside the Copilot sandbox and carry coordinator authority/mailbox invariants.

## Risks and Mitigations

- **Risk: `copilot --acp` probe mutating user's `$COPILOT_HOME` or creating stray session history.**
  - Mitigation: `probeCopilotCatalog()` always runs with a disposable temp `COPILOT_HOME` seeded with read-only copies of `config.json`, sanitized `settings.json`, and `providers.json`, passes `--log-dir <tempLogs>`, and removes the temp directory in `finally`.
- **Risk: `copilot --acp` probe hanging or leaking a child process if the network stalls.**
  - Mitigation: Enforce a strict 15-second lifetime cap with shutdown reserve (`SIGTERM` -> `SIGKILL` -> await `close`) and a 1 MiB output cap, matching `src/codexQuota.ts`.
- **Risk: Account login token valid in keychain vs invalid `COPILOT_GITHUB_TOKEN` or `GH_TOKEN` masking missing Copilot auth.**
  - Mitigation: Strip `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, and `GITHUB_ENTERPRISE_TOKEN` before probing (matching `start-copilot.sh`), and run offline `inspectCopilotAuth()` first so missing/stale auth is immediately detected.
- **Risk: Multi-user `/tmp` collisions or symlink attacks on the external Copilot sandbox temp directory.**
  - Mitigation: Name the directory `coord-copilot-tmp-<uid>-<sha256(realClone).slice(0, 16)>` directly under the safe temp base (no shared intermediate directory), create with mode `0o700`, validate `!isSymbolicLink()`, `uid === process.getuid()`, `(mode & 0o022) === 0`, non-overlap, and `worktreeRoot === null` on both creation and removal, and re-validate inside `copilot-bash`.
- **Risk: External sandbox temp directory leaking on `coord uninstall --delete-clones` or Copilot deselection.**
  - Mitigation: Run `removeCopilotSandboxTmpDir()` in `unwireAgentClone()` before `clearCloneIdentity()` and outside the `if (!deleteClones)` guard, checking both recorded `coord.copilotSandboxTmp` and the deterministic path.
- **Risk: `isOwnGitWorktreeRoot()` breaking `withPlainClones` test doubles in existing suites.**
  - Mitigation: Plain clones have no `.git` entry and already return `false` from `withPlainClones.isGitWorktree()`, so checking `.git` entry + `worktreeRoot` match + `isGitWorktree` preserves `withPlainClones` behavior identically.
- **Risk: macOS `struct proc_bsdinfo` / `KERN_PROCARGS2` parsing edge cases (zombies, empty argv, concurrent buffer growth, non-ASCII).**
  - Mitigation: Reject `pbi_status === 5` (`SZOMB`), retry `sysctl(KERN_PROCARGS2)` once with 2x capacity if it fails after sizing, stop strictly after `argc` NUL-terminated UTF-8 strings (never scanning env), fall back to `pbi_comm` if `KERN_PROCARGS2` is unavailable, and cover both macOS and Linux parsers with dedicated unit tests.

## Conclusion

This plan delivers all three parts of issue #404 cleanly within scope:
1. Live Copilot onboarding verification (`src/copilotOnboarding.ts` + `src/cli.ts`/`src/install.ts`/`src/doctor.ts`/`src/agentTrust.ts`/`src/setupWorkspace.ts`) honoring model precedence, verifying account authentication and model enablement via `copilot --acp` without touching global settings, saving `mai-code-2` to `coord-runtime/config.json` only after live verification when unset, and reporting sign-in and model issues together without falsely succeeding.
2. Zero-dependency, sandbox-compatible process identification (`src/processIdentity.ts` + `src/coordinatorRunner.ts`/`src/postComplete.ts`/`src/setupWorkspace.ts`/`src/doctor.ts`) using Linux `/proc` and macOS `osascript` JXA (`proc_pidinfo` + `sysctl` `KERN_PROCARGS2`) with an in-sandbox capability check in `checkCopilotSandboxHost()` / `coord doctor`, preserving Copilot's OS sandbox restrictions.
3. Dedicated external Copilot sandbox `TMPDIR` isolation (`scripts/lib/launcher.sh` + `src/setupWorkspace.ts`/`src/cli.ts`/`src/install.ts`) plus worktree-root hardening in `src/prepareAgentBranch.ts` so nested temp directories can never mutate an enclosing Git repository.
