# Plan — Issue #337: Install each agent clone's dependencies during onboarding, based on the repository

## Exact File List to be changed or deleted

- `src/protocol.ts`
  - Add `relativeDirectorySchema` (extending `repositoryPathSchema` to accept "." or a normalized repository-relative directory without backslashes, null bytes, empty segments, ".", "..", or leading/trailing slashes).
  - Add optional `cwd` (using `relativeDirectorySchema`) to `checkCommandSchema`, keeping it a plain strict object schema so existing `pick` callers remain valid.
  - Add `dependencyInstallCommandSchema` (strict object with nonblank `argv` and optional `cwd`) and `dependencyInstallSchema` (nullable `dependencyInstallCommandSchema`), exporting `DependencyInstallCommand` and `DependencyInstall`.
- `src/state.ts`
  - Re-export `dependencyInstallCommandSchema`, `dependencyInstallSchema`, `DependencyInstallCommand`, and `DependencyInstall` from protocol.
  - Add optional `dependencies` (validated by `dependencyInstallSchema`) to both `coordinatorConfigSchema` and `workspaceDeclarationSchema`:
    - `undefined` (absent) means unanswered/unapproved (installs nothing).
    - `null` means the owner explicitly chose no dependency install (saved and remembered on re-onboarding).
    - `{ argv, cwd? }` means an owner-approved or declared install command and optional repository-relative subfolder.
  - Update `refineVerificationPolicy` so candidate and final checks with the same name must also agree on `cwd` (treating omitted and "." as equivalent).
- `src/projectChecks.ts`
  - Export the existing `hasFlutterSdk` helper so `src/dependencies.ts` reuses the exact same Flutter SDK detection.
  - Extend `settingsForChecks`, `chooseProjectChecks`, and `resolveProjectChecks` with an optional `dependencyInstall` parameter (preserving existing signatures and behavior for callers that omit it): when final `checks` are proposed (not explicitly provided via declaration checks and not keeping unchanged saved settings), non-empty, and `dependencyInstall` is a command, call `prependInstallFinalCheck` to propose an "install" check first unless `hasInstallCheck` is already true.
  - Add `chooseOnboardingSettings` to coordinate interactive and noninteractive selection of both `dependencies` and check settings with a single "Keep or change these settings?" prompt on re-onboarding:
    - Shows saved `dependencies` alongside saved `verify`, `checks`, `verification`, `documentation`, and `acceptedAdditions`.
    - Selecting "Keep these settings" preserves saved `verify`, `checks`, and `dependencies` (if saved `dependencies` is `undefined` on a workspace created before this feature, prompts once for dependency install while keeping saved checks).
    - Selecting "Change settings" re-prompts for dependency install via `chooseDependencyInstall` and then re-prompts for build/test checks with the new dependency install applied to proposed final checks.
    - On first interactive onboarding (no saved config), prompts for dependency install first, then build/test checks.
    - In noninteractive mode (no prompts), resolves declared then saved `dependencies` without prompting; if neither exists, returns `undefined` with an explanatory note so nothing is installed without approval.
- `src/setupWorkspace.ts`
  - Update `buildWorkspaceConfig` to persist `dependencies` into the emitted `CoordinatorConfig` using explicit presence precedence (declared `dependencies` when not `undefined`, otherwise saved `dependencies`), preserving explicit `null` overrides over a previously saved command.
- `src/install.ts`
  - Extend `InstallOptions` and `OnboardOptions` with optional `dependencies`, `dependencySource` ("selected", "declared", or "saved"), `dependencyNote`, `env`, and optional `dependencyRunner`.
  - Pass resolved `dependencies` into `resolveProjectChecks` (when check settings are not preselected) and into `buildWorkspaceConfig` (only attaching the key when defined so `undefined` never shadows saved `dependencies`).
  - Update `logProjectPolicy` to print the effective `dependencies` policy and source, print any noninteractive unapproved notice (including the detected command when a root lockfile was found without approval), and only print "product dependencies are not installed" when configured `dependencies` is absent or `null`.
  - After writing the workspace config: when configured `dependencies` is a command, call `ensureClonesDependencies` across all configured seats (forwarding `dryRun`, `env`, log, changes list, and optional `dependencyRunner`). In dry-run mode nothing is executed and only stale or missing clones are recorded in changes. On failure, `ensureClonesDependencies` throws with the clone path/agent and output tail, preventing `onboard` from running `doctor` or recording the owner workspace locator and causing a nonzero CLI exit.
  - In `uninstall`: when not deleting clones, call `removeCloneDependencyStamp` before `removeGitWrapper` so the per-clone dependency stamp is removed and an empty ".coord" directory is still pruned.
- `src/cli.ts`
  - In the onboard handler: replace the direct `chooseProjectChecks` call with `chooseOnboardingSettings` and forward `checkSettings`, `replaceCheckSettings`, `dependencies`, `dependencySource`, `dependencyNote`, and `env` to `onboard`.
  - In the install handler: forward `env` to `install`.
  - In `startIssue`: immediately after `prepareAgentIssueBranches` and before `createIssueRuntime`, when configured `dependencies` is a command, call `ensureClonesDependencies` for the active issue `roster`. Missing dependencies or lockfile changes on the new shared-branch baseline trigger a fresh install only in affected clones; up-to-date clones are skipped; any failure aborts issue startup cleanly with a nonzero exit before runtime state or agent terminals are created.
- `src/hookPolicy.ts`
  - Update `unresolvableCommands` to include configured `dependencies` (when non-null) and resolve each command's optional `cwd` via `containedPath` (checking subfolder ".nvmrc" via `verificationEnvironment` when present and falling back to root ".nvmrc").
  - Update `runVerifyPhase` to honor optional `cwd` on verify commands (checking `assertNoSymlink` and subfolder ".nvmrc" when present) before invoking the runner.
- `src/doctor.ts`
  - When no active issue is bound, pass the first existing agent clone directory (falling back to the config directory when no clone exists yet) to `checkDeclarations`, so relative executables with or without `cwd` (such as subfolder install scripts) resolve against an actual clone.
- `src/verificationReceipts.ts`
  - Add optional `cwd` (validated by `relativeDirectorySchema`) to `receiptKeyMaterialSchema` and conditionally include `cwd` in `receiptKey` only when present (keeping existing v2 receipt hashes byte-identical for root commands while preventing collisions between identical commands in different folders).
- `src/verificationRunner.ts`
  - Honor optional `cwd` in `runVerification`: resolve `commandCwd` via `containedPath` and `assertNoSymlink`, verify it exists and is a directory (failing the check cleanly with a log entry if missing or invalid rather than throwing an unhandled launch error), resolve subfolder ".nvmrc" with `verificationEnvironment` when present, run probes and `processRunner` in `commandCwd`, and preserve `cwd` in receipt key material and `verificationMeasurement`.
- `test/verify-config.test.ts`
  - Add fast, filesystem-only unit tests for dependency detection, Yarn v1 vs Berry detection, interactive and noninteractive approval prompts, subfolder validation, final-check prepending and deduplication, schema validation, and `unresolvableCommands` with `cwd` and `dependencies`.
- `test/verificationRunner.test.ts`
  - Add fast unit tests verifying `runVerification` runs a check with `cwd` in that subfolder (respecting subfolder ".nvmrc", separating receipt keys by `cwd`, and failing cleanly when `cwd` is missing or symlinked).
- `test/onboard.test.ts`
  - Add integration tests covering all acceptance criteria across onboard, re-onboard, `--declare`, issue start, pre-commit hook execution, ".nvmrc" Node resolution, lockfile updates, missing dependencies, failed installs, tracked-file preservation, and repositories with no recognized lockfile.
- `test/install.uninstall.test.ts`
  - Extend uninstall coverage to verify `uninstall` removes the per-clone dependency stamp and prunes ".coord" when empty.

## Exact file list to be created

- `src/dependencies.ts`
  - Cohesive module owning:
    1. **Detection** (`detectDependencyInstall`): inspects only the repository root (never guesses subfolders):
       - "pnpm-lock.yaml" proposes `pnpm install --frozen-lockfile`.
       - "package-lock.json" proposes `npm ci`.
       - "yarn.lock" determines Yarn major generation in order: (a) "package.json" `packageManager` ("yarn@major"), (b) ".yarnrc.yml" (Berry/2+), (c) "yarn.lock" format ("__metadata:" for Berry/2+, "# yarn lockfile v1" for v1), (d) fallback `yarn --version` probe under `verificationEnvironment` (5s timeout, `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`). Yarn v1 proposes `yarn install --frozen-lockfile`; Yarn v2+ proposes `yarn install --immutable`; if undetermined, refuses to guess and records a note.
       - "uv.lock" proposes `uv sync --locked`.
       - Flutter "pubspec.yaml" (via reused `hasFlutterSdk`) proposes `flutter pub get`.
       - "Cargo.toml" and "go.mod" propose none and record a note explaining that Cargo and Go fetch dependencies when they build.
    2. **Directory normalization & validation** (`normalizeRelativeDirectory`, `resolveContainedWorkDir`): normalizes blank, ".", and "./" to `undefined` (repository root), strips benign "./" prefixes and trailing slashes, and rejects absolute paths, "..", backslashes, null bytes, empty segments, and symlinks escaping the root.
    3. **Interactive & noninteractive selection** (`chooseDependencyInstall`):
       - Precedence: explicit declared `dependencies`, then saved `dependencies` (when noninteractive or kept), then interactive prompt (prints detected command and package-script warning, lets owner approve a detected command, enter custom command via reused `parseCheckCommand` plus validated relative folder, or choose "Do not install dependencies" saved as `null`; cancellation throws without side effects); noninteractive runs without saved or declared approval return `undefined` with an explanatory note and install nothing.
    4. **Final check helpers** (`hasInstallCheck`, `prependInstallFinalCheck`, `formatDependencyCommand`):
       - `hasInstallCheck` detects an existing install step by name ("install", case-insensitive), exact `argv` and `cwd` match, or recognized install command (`pnpm install` / `pnpm i`, `npm ci` / `npm install` / `npm i`, `yarn install` / bare `yarn`, `uv sync`, `flutter pub get`).
       - `prependInstallFinalCheck` prepends `{ name: "install", argv, cwd? }` when final `checks` is non-empty, `install` is a command, and `hasInstallCheck` is false.
    5. **Clone freshness, execution & uninstall cleanup** (`CLONE_DEPENDENCY_STAMP_PATH`, `inspectCloneDependencies`, `ensureClonesDependencies`, `removeCloneDependencyStamp`):
       - Stores per-clone install state at ".coord/dependency-install.json" inside the clone (already excluded by ".coord/" in `DEFAULT_CLONE_IGNORES`), validated with `assertNoSymlink` and a strict Zod schema containing `version`, `argv`, optional `cwd`, resolved ".nvmrc" `node` (or `null` when no ".nvmrc"), `lockfiles` SHA-256 map, `presentPaths`, and `installedAt`.
       - `lockfileSnapshot` hashes existing regular files among known lockfiles/manifests in `workDir` ("pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", ".yarnrc.yml", "uv.lock", "poetry.lock", "Pipfile.lock", "pubspec.lock", "pubspec.yaml" when Flutter or "pubspec.lock" is present, "Gemfile.lock", "composer.lock", "bun.lock", "bun.lockb").
       - `presentPaths` records which ecosystem dependency output indicators ("node_modules", ".pnp.cjs", ".pnp.mjs", ".yarn/install-state.gz", ".venv", ".dart_tool/package_config.json") existed right after a successful install; if any recorded path later disappears (or the stamp is missing/invalid, command or folder changed, pinned Node changed, or any lockfile digest changed), the clone is marked stale and reinstalled.
       - Execution resolves ".nvmrc" via reused `verificationEnvironment` (checking subfolder ".nvmrc" first, falling back to clone root ".nvmrc", then `workDir`), snapshots tracked-file state before and after (`git status --porcelain=v1 -z --untracked-files=no` plus staged index entries and file-content hashes of dirty tracked paths so large diffs never hit buffer limits and pre-existing dirty branches on re-onboard fail only if the install itself modified tracked files), runs synchronously with `spawnSync` (`maxBuffer: 32 * 1024 * 1024`), logs per-clone progress and results, and on failure (missing folder or symlink, `NodePinError`, spawn error, nonzero exit, or modified tracked files) throws an error naming the clone, agent, command, exit status, and bounded ANSI-stripped tail of stdout/stderr (last 30 lines / 4096 characters).
       - `removeCloneDependencyStamp` removes ".coord/dependency-install.json" only if it is an untracked regular non-symlink file inside ".coord".

## Reuse and Scope

Existing modules, functions, types, helpers, and fixtures reused directly:
- `src/projectChecks.ts`: `hasFlutterSdk` (exported and reused for Flutter `pubspec.yaml` detection), `parseCheckCommand` (reused to tokenize custom install commands without shell evaluation), `CheckPrompts` (reused for interactive dependency prompts), `chooseProjectChecks`, `resolveProjectChecks`, `settingsForChecks`.
- `src/verificationEnvironment.ts`: `verificationEnvironment` and `NodePinError` (reused for `.nvmrc` Node resolution during Yarn version fallback, clone dependency installs, subfolder checks, and `unresolvableCommands`).
- `src/paths.ts`: `containedPath`, `assertNoSymlink` (reused to confine subfolder `cwd` and `.coord/dependency-install.json` against traversal and symlink escape).
- `src/gitExec.ts`: `git`, `trackedPath` (reused for tracked-file integrity verification and safe stamp removal on uninstall).
- `src/hash.ts`: `sha256` (reused for lockfile and tracked-file snapshots).
- `src/state.ts`: `atomicWriteJson` (reused to write `.coord/dependency-install.json`), `coordinatorConfigSchema`, `workspaceDeclarationSchema`, `readConfig`.
- `src/productIgnore.ts`: `DEFAULT_CLONE_IGNORES` already includes `.coord/`, so `.coord/dependency-install.json` requires no ignore-block change.
- `node:util`: `stripVTControlCharacters` (same utility used by `src/verificationRunner.ts`) to sanitize failed-install output tails.
- Test fixtures in `test/support/workspaceFixture.ts` (`makeTempDirectory`, `makeLocalProduct`, `makeProduct`, `seedTrackingRef`, `writeDeclaration`, `git`, `ensureBuilt`) and existing test files (`test/verify-config.test.ts`, `test/verificationRunner.test.ts`, `test/onboard.test.ts`, `test/install.uninstall.test.ts`).

Justification for creating `src/dependencies.ts`:
- `src/install.ts` (1,095 lines) and `src/setupWorkspace.ts` (938 lines) are already large, and dependency detection, approval prompting, freshness checking, execution under `.nvmrc`, and stamp cleanup are shared across `src/install.ts`, `src/cli.ts`, and `src/projectChecks.ts`. Isolating this lifecycle into one focused module keeps callers small and avoids circular dependencies.
- No new npm dependencies and no new test files are created; all tests extend existing suite files.

Out of scope:
- No changes to `githooks/`, `scripts/`, `config.example.json`, `package.json`, or coordinator verification/ballot protocols.
- Reporting an uninstalled `.nvmrc` Node version in `coord doctor` / `coord manual` remains covered by #335; here `verificationEnvironment` simply surfaces `NodePinError` when a clone install requires an uninstalled pinned Node.

## Tests

Use the least expensive fixture for each behavior: filesystem-only temporary directories for detection, prompts, schemas, and verification runner tests; real Git repositories only for onboarding, pre-commit hook execution, lockfile updates across issue starts, and uninstall.

1. `test/verify-config.test.ts` (fast tier — `pnpm vitest run --config vitest.config.ts test/verify-config.test.ts`):
   - **Detection**: `detectDependencyInstall` on temp directories for "pnpm-lock.yaml" (`pnpm install --frozen-lockfile`), "package-lock.json" (`npm ci`), "yarn.lock" (v1 via "# yarn lockfile v1", Berry via "__metadata:", `packageManager` "yarn@4.1.0", ".yarnrc.yml", and `yarn --version` probe with a stub binary printing 1.22.22 vs 4.2.0), "uv.lock" (`uv sync --locked`), Flutter "pubspec.yaml" (`flutter pub get`), plain Dart "pubspec.yaml" (none), "Cargo.toml" and "go.mod" (none with self-fetching note), "package.json" without lockfile (none), and subfolder-only lockfile (none — does not guess).
   - **Approval & persistence**: `chooseDependencyInstall` and `chooseOnboardingSettings` cover interactive approval of a detected command, custom command plus subfolder entry (rejecting "..", absolute paths, and missing folders), explicit "Do not install dependencies" saved as `null`, cancellation leaving nothing changed, noninteractive run without saved or declared setting returning `undefined` with an explanatory note, `--declare` setting a command or `null`, and interactive re-onboarding keeping saved `dependencies` and checks in one prompt or changing both.
   - **Final checks**: `prependInstallFinalCheck`, `chooseProjectChecks`, and `resolveProjectChecks` prepend an "install" check (including `cwd`) as the first final check when checks are proposed and non-empty, omit it when checks are empty or dependency install is unapproved or `null`, do not add a duplicate when an install check is already declared (by name "install", matching `argv`, or recognized install command), and leave explicit declared `checks` untouched.
   - **Schema & hook policy**: `coordinatorConfigSchema` and `workspaceDeclarationSchema` accept `dependencies` (command object or `null`) and `cwd` on check commands, reject unsafe `cwd` values (traversal, absolute, backslash), reject mismatched candidate and final `cwd` for the same check name, and `unresolvableCommands` checks `dependencies` and resolves `cwd`-relative executables.

2. `test/verificationRunner.test.ts` (fast tier — `pnpm vitest run --config vitest.config.ts test/verificationRunner.test.ts`):
   - **Subfolder final checks**: `runVerification` executes a check with `cwd` set to a subfolder (respecting a subfolder ".nvmrc"), separates receipt keys for identical `argv` in different folders, and returns a clean failure with a log entry if `cwd` is missing or a symlink.

3. `test/onboard.test.ts` (system tier — `pnpm vitest run --config vitest.system.config.ts test/onboard.test.ts`):
   - **Interactive pnpm onboard + pre-commit hook**: onboard a pnpm repository fixture (with ".nvmrc" pinning a stubbed Node version, "pnpm-lock.yaml", and a pre-commit check script requiring an installed "node_modules" artifact) using injected `choose` and `ask` prompts; verify every agent clone runs `pnpm install --frozen-lockfile` under the ".nvmrc" Node version, workspace config saves `dependencies` and prepends "install" to `checks`, tracked files remain unchanged in every clone, and committing a product change in each clone passes the real pre-commit hook with no manual step.
   - **Approval gate & `--declare`**: verify noninteractive onboarding of a "pnpm-lock.yaml" repository without saved or declared approval installs nothing and logs that dependencies were not installed; verify `--declare` with `dependencies` installs automatically in every clone.
   - **Idempotent re-onboard**: re-onboard after approval and verify the saved choice is kept and up-to-date clones are skipped (stub installer invocation counter stays unchanged).
   - **Stay current on issue start**: push a "pnpm-lock.yaml" change to the shared branch and start a new issue (`coord start` or `coord <issue>`); verify clones reinstall on the changed lockfile, then start another issue with no lockfile change and one clone's "node_modules" deleted; verify the up-to-date clone is skipped and only the clone with missing dependencies reinstalls.
   - **Failure reporting**: verify a failing install (nonzero exit with multi-line output, and separately an install that mutates a tracked file) names the failing clone, includes the tail of the output, exits nonzero, and does not write the owner workspace locator or start an issue.
   - **No recognized lockfile / Cargo / Go**: verify onboarding a repository with no recognized lockfile (or "Cargo.toml" / "go.mod") behaves as today without running any install.

4. `test/install.uninstall.test.ts` (system tier — `pnpm vitest run --config vitest.system.config.ts test/install.uninstall.test.ts`):
   - Verify `uninstall` removes the per-clone dependency stamp and prunes ".coord" cleanly after an installation that installed clone dependencies.

## Alternatives Rejected

1. **Auto-installing without approval during noninteractive onboarding**: Rejected because package installs execute arbitrary lifecycle scripts from repository dependencies; issue #337 explicitly requires showing the exact command and obtaining saved, declared, or interactive approval first.
2. **Storing per-clone install stamps only under the coordinator runtime instead of inside each clone's ignored ".coord" directory**: Rejected because deleting and recreating a clone (or running `git clean -fdx`) would leave a stale runtime stamp behind and falsely skip installing for custom commands whose dependency directory is unknown. Storing the stamp at ".coord/dependency-install.json" inside each clone (already excluded by ".coord/" in clone excludes) ties stamp lifetime to the clone worktree while still checking actual dependency presence (`presentPaths`) and validating against symlinks.
3. **Mutating `proposeToolchainPolicy` or overriding explicit declared `checks`**: Rejected because `proposeToolchainPolicy` runs before owner approval (which would violate the no-unapproved-install rule and break existing policy proposal tests), and mutating explicit declared `checks` would violate `--declare`'s contract as an authoritative override. Prepending "install" only when final checks are proposed and an approved dependency install exists satisfies both requirements cleanly.
4. **Always requiring "node_modules" to exist after pnpm or npm install without recording `presentPaths`**: Rejected because repositories with zero declared dependencies succeed without creating "node_modules", and Yarn Berry with PnP creates ".pnp.cjs" or ".pnp.mjs" instead of "node_modules". Recording the dependency indicators observed after a successful install avoids infinite reinstall loops while still catching deleted "node_modules", ".venv", ".dart_tool/package_config.json", or PnP files.
5. **Running dependency installs in `initializeEffects` (on resume) or across all configured clones in `startIssue`**: Rejected because resuming an in-progress issue must not run a locked install over an agent's mid-issue edits, and `startIssue` should only touch clones on the active `roster` that `prepareAgentIssueBranches` checked out at the new baseline.
6. **Scanning subdirectories to guess monorepo or subfolder installs**: Rejected because issue #337 explicitly forbids guessing when there is no root lockfile or when the project lives in a subfolder; the owner supplies both command and folder explicitly.

## Risks and Mitigations

- **Existing tests expecting "product dependencies are not installed" or unchanged noninteractive `checks`**: In `test/onboard.test.ts`, noninteractive onboarding runs without approval for Python and Flutter. Mitigation: only omit "product dependencies are not installed" and only prepend "install" to proposed final `checks` when dependency install is explicitly approved (interactive, saved, or declared).
- **Yarn Berry vs Yarn Classic flag incompatibility (`--immutable` vs `--frozen-lockfile`) and Corepack download stalls**: Using the wrong flag fails installs, and probing `yarn --version` on a Corepack shim could trigger network downloads. Mitigation: inspect repository files first ("package.json" `packageManager`, ".yarnrc.yml", "yarn.lock" "__metadata:" vs "# yarn lockfile v1"), fall back to `yarn --version` only when files are inconclusive with a 5s timeout and `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`, and refuse to guess if still undetermined.
- **Install modifying tracked files (for example `flutter pub get` updating a tracked "pubspec.lock", or an unlocked custom command)**: Mitigation: snapshot tracked files (porcelain status plus staged index entries and content hashes for dirty tracked paths) before and after running the install; fail nonzero naming the clone and modified tracked files without writing the stamp if any tracked file changed.
- **Large install output exceeding Node's default 1 MiB `spawnSync` buffer or flooding error messages**: Mitigation: pass a 32 MiB `maxBuffer` to `spawnSync`, strip ANSI escape sequences with `stripVTControlCharacters`, and report only a bounded tail (last 30 lines / 4096 characters) on failure.
- **Subfolder `cwd` path traversal or symlink escape**: Mitigation: validate `cwd` via `relativeDirectorySchema` and `normalizeRelativeDirectory`, confine resolution with `containedPath` and `assertNoSymlink` before running installs, hooks, or finalization checks, and resolve ".nvmrc" in `workDir` with fallback to the clone or worktree root.
- **Breaking `checkCommandSchema` `pick` callers with Zod transforms**: Mitigation: keep `checkCommandSchema` a plain strict object schema without Zod `transform` and normalize "." at prompt and runtime boundaries.
- **Uninstall leaving the per-clone dependency stamp behind**: Mitigation: remove the untracked stamp in `uninstall` before `removeGitWrapper` prunes empty ".coord" directories.

## Conclusion

This plan adds root-level locked dependency detection, explicit owner approval and persistence (interactive and via `--declare`), ".nvmrc"-aware per-clone installation during onboarding and issue start with lockfile and dependency-presence freshness checks, subfolder `cwd` support across clone installs and final checks, and automatic prepending of the approved install command to proposed final checks without duplicating declared installs. All changes stay minimal, reuse existing verification, environment, path, and Git primitives, preserve tracked files and existing noninteractive behavior when unapproved, and cover every acceptance criterion with focused tests in the existing suites.
