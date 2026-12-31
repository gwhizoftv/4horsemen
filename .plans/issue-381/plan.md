# Implementation Plan — Issue 381: Add `coord update` command

## Exact File List to be changed or deleted

- `src/cli.ts`
  - Import `updateCoord` from the new update module.
  - Add optional `installRoot?: string` to `CliDependencies` (defaults to `coordinatorSourceRoot`) so CLI tests target a disposable checkout rather than the live repository.
  - Add `coord update [--source <git-url-or-path>]` to `help` usage text and `commandDescriptions`.
  - Add the `command === "update"` branch in `runCli`:
    - Validate `allowedFlags(parsed, ["source"])` and zero positional arguments.
    - Guard against accidentally running against `coordinatorSourceRoot` under Vitest when neither `dependencies.installRoot` nor `dependencies.processRunner` is provided.
    - Call `updateCoord` with `{ installRoot: dependencies.installRoot ?? coordinatorSourceRoot, cwd: io.cwd, env: io.env, source: parsed.flags.get("source"), runner, stdout: io.stdout, stderr: io.stderr }` and return `0`.
- `src/install.ts`
  - Extract and export `hasBootstrapOwnershipMetadata(gitDirectory: string): boolean` from `bootstrapOwnsInstallRoot` so both install/uninstall and self-update share the exact bootstrap ownership metadata check (version 1 with `ownsInstallRoot === true`).
- `README.md`
  - Add a short note in Quick start (`### 1. Install`) explaining that `coord update` updates an installed `coord` checkout.
- `docs/setup-workspace.md`
  - Document `coord update [--source <git-url-or-path>]` under `### Checkout and runtime selection`: clean `main` fast-forward requirement, `COORD_SOURCE` / `--source`, automatic origin recovery for bootstrap-owned installs originally bootstrapped from a temporary local clone, and re-running `coord onboard` to adopt updated workspace hooks/launchers.
- `docs/repo-map.md`
  - Add `src/update.ts` to the module groups table under Workspace and install.

## Exact file list to be created

- `src/update.ts`
  - Export `DEFAULT_UPDATE_SOURCE = "https://github.com/gwhizoftv/4horsemen.git"`, `UpdateCoordOptions`, `UpdateCoordResult`, and `updateCoord(options: UpdateCoordOptions): Promise<UpdateCoordResult>`.
  - Execute the update in strict, fail-closed order against `installRoot`:
    1. **Checkout validation (before any mutation):**
       - Verify `installRoot` exists and is a directory; resolve `physicalRoot = realpathSync(root)`.
       - Verify `git rev-parse --show-toplevel` resolves to `physicalRoot` (reject non-worktrees and subdirectories).
       - Verify `git status --porcelain` is empty (refuse dirty checkouts without resetting or discarding changes).
       - Verify `git branch --show-current` is `main` (refuse other branches and detached HEAD).
       - Record `beforeSha` (`git rev-parse --verify HEAD^{commit}`, validated with `gitShaSchema`) and `beforeVersion` (`packageVersion(root)`).
    2. **Source resolution (handling direct remotes, `--source`, and prior temporary-clone bootstraps):**
       - Reject sources starting with `-` to prevent Git option injection.
       - If `--source` is passed or `env.COORD_SOURCE` is non-empty: treat as an explicit one-shot source (resolving non-URL local paths relative to `cwd`, not `installRoot`), fetch `refs/heads/main`, and fast-forward `FETCH_HEAD` without modifying `remote.origin.url`.
       - Otherwise inspect `remote.origin.url` and `hasBootstrapOwnershipMetadata(gitDir)` (from `git rev-parse --absolute-git-dir`):
         - If `origin` is a remote URL (`scheme://...` or SCP-style `user@host:path`), fetch `origin main` and fast-forward `FETCH_HEAD`.
         - If `origin` is missing: for bootstrap-owned checkouts, plan `repair-add` to `DEFAULT_UPDATE_SOURCE`; otherwise fail with a message asking to configure `origin` or pass `--source`.
         - If `origin` is a local path: resolve relative to `root`.
           - If the local path no longer exists: for bootstrap-owned checkouts (such as an earlier bootstrap from a temporary staging clone that was later deleted), plan `repair-set` to `DEFAULT_UPDATE_SOURCE`; otherwise fail and suggest updating `origin` or passing `--source`.
           - If the local path exists and `installRoot` is bootstrap-owned: if that local directory is a non-bare Git worktree whose own `remote.origin.url` is a remote URL (for example a stale local staging clone created with `gh repo clone`), plan `repair-set` to that upstream remote URL (preserving forks as well as upstream); otherwise (for example a local bare origin or standalone local repo) fetch from `origin` directly.
           - If `installRoot` is not bootstrap-owned: fetch from `origin` directly without rewriting it.
    3. **Transactional fetch, fast-forward, and optional origin repair:**
       - Run `git fetch origin main` (normal `origin` mode) or `git fetch <target> refs/heads/main` (explicit/repair mode).
       - Run `git merge --ff-only FETCH_HEAD` (never reset or force; fail clearly on diverged history).
       - Read `afterSha` (`git rev-parse --verify HEAD^{commit}`, validated with `gitShaSchema`).
       - Only after fetch and fast-forward succeed, apply any planned bootstrap origin repair (`git remote set-url origin <url>` or `git remote add origin <url>`, plus `git update-ref refs/remotes/origin/main <afterSha>`) and log the switch.
    4. **Post-merge runtime selection, dependency install, and build:**
       - Verify the updated checkout's Node runtime selector exists and is executable; run it with `--resolve` using `options.env` (forwarding any non-empty stderr warnings to `options.stderr`).
       - Build `buildEnv` with `dirname(nodeBin)` prepended to `PATH`.
       - Read the expected pnpm major from the updated checkout's manifest `packageManager` field (`/^pnpm@(\d+)\./`, defaulting to 12). Run `pnpm --version` with `buildEnv` and verify `^<major>\.\d+\.\d+$`.
       - Run `pnpm install --frozen-lockfile` and `pnpm build` in `root` with `buildEnv`, surfacing actionable errors on failure without resetting `HEAD` so re-running `coord update` completes recovery.
       - Verify the compiled CLI entry exists after build.
    5. **Reporting:**
       - Read `afterVersion = packageVersion(root)`.
       - Print either `coord is already up to date at <version> (<short-sha>) in <root>.` or `Updated coord from <oldVersion> (<oldShort>) to <newVersion> (<newShort>) in <root>.` plus a one-line reminder to re-run `coord onboard <repository>` for onboarded workspaces when adopting updated hooks or launchers.
- `test/update.test.ts`
  - Focused unit and lightweight real-Git integration tests covering `updateCoord` and `runCli(["update", ...])`.

## Reuse and Scope

Existing code reused directly:
- `runArgv` and `ProcessRunner` (`src/runLoop.ts`) — executes subprocesses and automatically applies `hermeticGitEnv` (`src/mirror.ts`) to every `git` invocation, scrubbing ambient `GIT_DIR` / `GIT_WORK_TREE` / `GIT_CONFIG*` when `coord update` is run from a product checkout or agent clone.
- `packageVersion` and extracted `hasBootstrapOwnershipMetadata` (`src/install.ts`) — reads the installed version from `package.json` and checks `.git/coord-bootstrap.json` v1 ownership consistently with `coord install` and `coord uninstall`.
- `gitShaSchema` (`src/protocol.ts`) — validates resolved commit SHAs.
- `coordinatorSourceRoot`, `parseArgs`, `allowedFlags`, `help`, `commandDescriptions`, and `CliDependencies` (`src/cli.ts`) — standard CLI routing, help rendering, and dependency injection.
- `scripts/lib/node-runtime.sh --resolve` — existing Node >= 26 runtime selector, executed from the updated checkout after fast-forward.
- `git`, `headOf`, and `repoRoot` (`test/support/workspaceFixture.ts`) — existing test helpers for the two real-Git integration cases.

New files justified:
- `src/update.ts`: `src/cli.ts` (2,711 lines) and `src/install.ts` (1,152 lines) are already large; isolating self-update logic in a small dedicated module follows the repository's one-module-per-command structure (matching `src/remote.ts`, `src/wipeIssue.ts`, `src/detachIssue.ts`, and `src/doctor.ts`) and keeps unit testing direct.
- `test/update.test.ts`: matches `docs/repo-map.md`'s one-test-file-per-module convention, automatically falls into the fast Vitest tier (`vitest.config.ts`) while keeping the 4,680-line system-tier `test/cli.test.ts` untouched.

Scope boundaries:
- No new npm dependencies.
- `scripts/bootstrap.sh`, `githooks/`, `package.json` version, and workspace onboarding behavior are unchanged.
- Existing working architecture (process runner, CLI dispatch, bootstrap ownership metadata, Node runtime selector, and `coord doctor` install-drift reporting) is preserved.

## Tests

All new test cases join the new fast-tier file `test/update.test.ts`, using the least expensive fixture per behavior:

1. **CLI parsing, help, and safety guard (no Git repos; minimal temp dir + fake `ProcessRunner`):**
   - `coord --help`, `coord update --help`, and `coord help update` list and describe `update`.
   - Unknown flags (such as `--bogus`) and unexpected positional arguments fail with exit code `2`.
   - Vitest live-root guard rejects `runCli(["update"])` when neither `installRoot` nor `processRunner` is supplied.
2. **Fail-closed preflight and build error handling (minimal temp dir + fake `ProcessRunner`, zero Git subprocesses):**
   - Rejects non-existent/non-directory install root, non-worktree, worktree subdirectory, dirty worktree, non-`main` branch, detached HEAD, non-fast-forwardable `merge --ff-only`, and option-like `--source` values (`-foo`) before any mutation.
   - Rejects missing/non-executable Node selector, failed Node resolution, missing or wrong-major `pnpm` (honoring the checkout manifest's `packageManager` major), failed `pnpm install --frozen-lockfile`, failed `pnpm build`, and missing compiled CLI entry after build.
   - Verifies that when a bootstrap-owned install's local `origin` no longer exists, `updateCoord` fetches `DEFAULT_UPDATE_SOURCE`, fast-forwards, and only then updates `origin` (leaving `origin` untouched if fetch or fast-forward fails); when not bootstrap-owned, a missing local `origin` fails without modifying `origin`.
   - Verifies `--source` and `COORD_SOURCE` override `origin` (with relative local paths resolved against `cwd`) without mutating `origin`, and that `buildEnv` prepends `dirname(nodeBin)` to `PATH`.
3. **Real-Git end-to-end update through `runCli(["update"])` (2 lightweight real-Git cases, offline, fake `node`/`pnpm` shims, real Node runtime selector copied into fixture, 1-commit advance, no agent clones):**
   - **Direct bare origin:** clones `installRoot` from a bare local origin, advances its `main` by 1 commit (bumping the fixture manifest version), runs `runCli(["update"], { installRoot, io })`, and verifies `HEAD` fast-forwards, `pnpm install --frozen-lockfile` and `pnpm build` run with resolved Node on `PATH`, the compiled CLI entry exists, and output reports the old and new versions/SHAs; running a second time reports already up to date while still verifying/rebuilding cleanly.
   - **Bootstrap-owned stale local clone recovery (issue #381 workflow):** creates a bare upstream repo, clones it via a `file://` URL into a local staging clone, clones that staging clone into `installRoot` with bootstrap ownership metadata (`ownsInstallRoot: true`), advances the bare upstream's `main` by 1 commit while leaving the staging clone stale, runs `runCli(["update"], { installRoot, io })`, and verifies `installRoot` advances to the bare upstream's new commit and repairs `remote.origin.url` from the staging clone to the `file://` upstream URL.

Verification during implementation: run `test/update.test.ts` in full via Vitest (`pnpm vitest run test/update.test.ts`).

## Alternatives Rejected

1. **Replicating the issue's shell sequence (wildcard cleanup under temporary storage, `gh repo clone`, and invoking the bootstrap script with `--source`):**
   - Wildcard deletion under temporary storage is unsafe and can race with unrelated processes.
   - Requires `gh` even though upstream is public and bootstrap intentionally needs no `gh`.
   - The existing bootstrap script ignores `--source` when the install root already exists and fetches the checkout's existing `origin`, so cloning into a fresh temp directory would not even reach the install root unless its `origin` already pointed at that exact hardcoded path.
2. **Shelling out directly to the existing bootstrap script with `--root <installRoot> --no-path`:**
   - Still ignores `--source` on existing checkouts and fails when an earlier temporary-clone `origin` is stale or deleted.
   - Prompts the terminal for Homebrew installs of optional `gh`/`tmux` on macOS and prints initial-onboarding messages rather than update summaries.
3. **Always rewriting a local `origin` regardless of bootstrap ownership, or running `git reset --hard` on dirty/diverged checkouts:**
   - Violates the repository's fail-closed no-reset/no-force invariant and could silently overwrite a developer's intentional local remote or discard uncommitted changes.
4. **Skipping `pnpm install --frozen-lockfile` and `pnpm build` when `HEAD` does not move:**
   - If a prior `coord update` advanced `HEAD` and then failed during `pnpm install` or `pnpm build` (e.g. transient network or wrong `pnpm` version), re-running `coord update` would falsely report "already up to date" while leaving dependencies or compiled output stale. Always running install and build matches bootstrap behavior and guarantees recovery.
5. **Automatically running `coord onboard` across workspaces:**
   - Coordination maintains no global registry of all workspaces, and `coord doctor` intentionally reports install drift so owners adopt workspace hook/launcher upgrades deliberately.

## Risks and Mitigations

- **Self-overwrite of compiled output while `coord update` is running:** Node loads all static ESM modules before `pnpm build` writes compiled files, `src/update.ts` performs no dynamic imports after build, and `updateCoord` verifies the compiled entry exists before returning so the next `coord` invocation runs the new build.
- **Partial mutation on fetch or fast-forward failure:** `git remote set-url` / `remote add` and `update-ref` execute only after both `git fetch` and `git merge --ff-only` succeed, so offline or diverged runs leave Git configuration and `HEAD` untouched.
- **Failure during `pnpm install` or `pnpm build` after `HEAD` advances:** `HEAD` is never reset; the error message explains what failed and instructs the user to resolve it and re-run `coord update`, which re-runs Node selection, `pnpm install --frozen-lockfile`, and `pnpm build` cleanly.
- **Ambient Git environment interference when invoked from a product repo or agent clone:** All Git commands execute via `runArgv`, which applies `hermeticGitEnv` to strip `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `GIT_CONFIG*`, with `cwd` set explicitly to `installRoot`.
- **Private forks or custom upstreams:** Normal Git credentials/SSH environment are preserved (with `GIT_TERMINAL_PROMPT=0` so non-interactive runs never hang), local staging-clone recovery reads that clone's own upstream remote URL before falling back to `DEFAULT_UPDATE_SOURCE`, and `--source` / `COORD_SOURCE` allow overriding the source explicitly.
- **Accidental mutation of the repository under test:** `CliDependencies.installRoot` targets disposable test fixtures, and `src/cli.ts` refuses to run `coord update` against `coordinatorSourceRoot` under Vitest unless `installRoot` or `processRunner` is explicitly supplied.

## Conclusion

Adding `coord update [--source <git-url-or-path>]` in `src/update.ts` and wiring it into `src/cli.ts` replaces the manual temporary-clone and bootstrap update routine with a single fail-closed self-update command. It validates a clean `main` worktree, recovers stale or deleted bootstrap-owned local-clone origins transactionally, fast-forwards without reset or force, resolves Node via the updated checkout's runtime selector, verifies `pnpm`, runs `pnpm install --frozen-lockfile` and `pnpm build`, and reports the version and commit transition clearly.
