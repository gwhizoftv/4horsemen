# Issue 313 — Test Fixture Audit and Migration Inventory

Baseline commit: `fcd7080380ea070a89f844027c6661165beef351`
Scope: All 58 test files partitioned across `vitest.config.ts` (fast), `vitest.system.config.ts` (system), and `vitest.e2e.config.ts` (e2e).

## Method and Counting Rules

- Enumerated all 58 `test/*.test.ts` files across the three Vitest configs and traced direct and indirect Git creation through `test/support/workspaceFixture.ts`, `test/support/installFixture.ts`, `test/support/runLoopFixture.ts`, `test/support/safetyFixture.ts`, file-local helpers, and invoked product code (`src/install.ts`, `src/setupWorkspace.ts`, `src/doctor.ts`, `src/prepareAgentBranch.ts`, `src/agentTrust.ts`, `scripts/bootstrap.sh`, `scripts/lib/launcher.sh`, `scripts/setup_common.sh`).
- Starting grep: `rg -n 'makeProduct|installFixture|\b(init|clone|worktree)\b|BareMirror|initializeEffects' test -g '*.ts'`.
- Counts assume one successful pass per expanded case (including `it.each` rows and repeated allocations inside a single test; excluding retries and platform-skipped rows where noted, e.g., `it.runIf(process.platform === "darwin")` in `test/install.terminalProfiles.test.ts` creates zero Git repos).
- Wrappers and callees are never double-counted; shared product-factory setups (`makeProduct` and its file-local wrappers) are reconciled separately from direct Git setups (`seedClone`, `gateFixture`, `setup`, `bootstrap` `fixture`, direct `git init`/`clone`/`BareMirror`), and physical resource types (worktrees/repos, bare origins, bare mirrors, agent/second clones, linked worktrees) are reported separately so no resource is counted twice.
- Prioritization order followed historical Vitest timing data (`hookSync` ~90s, `doctor` ~88s, `onboard` ~88s, `prepareAgentBranch` ~76s; obsolete unsplit suites ignored) supplemented by baseline measurements during implementation.

## Reconciled Totals

### Shared product family (15 files — 187 call sites in 173 declarations, 220 setups in 206 expanded cases)

| File | Suite | Before (Full) | Directory | Local Git | After (Full) | Bare origins avoided | Worktrees avoided | Agent clones avoided |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `test/hookSync.test.ts` | system | 39 | 1 | 14 | 24 | 15 | 1 | 0 |
| `test/doctor.test.ts` | fast | 30 | 1 | 29 | 0 | 30 | 1 | 1 |
| `test/onboard.test.ts` | system | 17 | 1 | 15 | 1 | 16 | 1 | 0 |
| `test/install.clones.test.ts` | system | 12 | 0 | 6 | 6 | 6 | 0 | 0 |
| `test/install.configuration.test.ts` | system | 21 | 0 | 13 | 8 | 13 | 0 | 0 |
| `test/install.uninstall.test.ts` | system | 13 | 0 | 13 | 0 | 13 | 0 | 0 |
| `test/install.mailbox.test.ts` | system | 11 | 1 | 6 | 4 | 7 | 1 | 0 |
| `test/install.launchers.test.ts` | system | 14 | 1 | 11 | 2 | 12 | 1 | 0 |
| `test/install.terminalProfiles.test.ts` | system | 4 | 1 | 1 | 2 | 2 | 1 | 0 |
| `test/install.setup.test.ts` | system | 21 | 11 | 9 | 1 | 20 | 11 | 0 |
| `test/shellGuard.test.ts` | fast | 11 | 1 | 10 | 0 | 11 | 1 | 0 |
| `test/vendor.test.ts` | fast | 2 | 0 | 1 | 1 | 1 | 0 | 0 |
| `test/verify-config.test.ts` | fast | 4 | 0 | 4 | 0 | 4 | 0 | 0 |
| `test/cli.test.ts` | system | 18 | 0 | 17 | 1 | 17 | 0 | 0 |
| `test/workspace.test.ts` | system | 3 | 0 | 3 | 0 | 3 | 0 | 0 |
| **Shared family total** | | **220** | **18** | **152** | **50** | **170** | **18** | **1** |

Notes on expanded shared-family counts:
- `test/doctor.test.ts`: 27 declarations expand to 29 cases (`it.each` x2 at lines 76 and 344) and 30 setups (two installs in `reports missing hooks distinctly from a missing launcher`, plus the separate vendored setup).
- `test/hookSync.test.ts`: 14 local-Git setups come from 13 single-install call sites (lines 97, 134, 144, 175, 208 x2, 231, 241, 252, 299, 550, 558, 598, 615).
- `test/install.setup.test.ts`: 11 directory setups come from 6 call sites (lines 12, 72, 142 x4, 171, 173, 208 x3).

### Direct Git setup migrations (5 files, outside shared product-factory counts)

| File | Suite | Before | After | Repos/worktrees avoided | Bare origins avoided | Bare mirrors avoided | Second clones avoided |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| `test/prepareAgentBranch.test.ts` | fast | 32 `seedClone` setups (30 sites; line 182 x3) | 14 `seedLocalClone` + 18 `seedClone` | 0 (14 single worktrees kept) | 14 | 0 | 14 |
| `test/runLoop.verification.test.ts` | fast | 10 `gateFixture` + direct local clone | 9 `gateFixture` + runtime `fixture()` at line 287 | 1 | 0 | 1 | 0 |
| `test/verificationRunner.test.ts` | fast | 13 `setup()` (seed + bare mirror) | 12 `setup()` + `makeTempDirectory()` at line 208 | 1 | 0 | 1 | 0 |
| `test/bootstrap.test.ts` | system | 14 `fixture()` (source + bare origin) | 9 full + 5 `fixture({ withSource: false })` | 5 | 5 | 0 | 0 |
| `test/cli.test.ts` (Grok host check) | system | 12 `git init` + empty commit (lines 354–355) | 3 repos + 9 compatibility-exit skips | 9 | 0 | 0 | 0 |
| **Direct migration total** | | | | **16** | **19** | **2** | **14** |

### Combined physical resources avoided (reconciled, no double-counting)

- **34 local Git repositories / worktrees avoided** (18 shared-family directory migrations + 16 direct repo skips)
- **189 bare origins avoided** (170 shared-family + 14 `prepareAgentBranch` + 5 `bootstrap`)
- **2 bare mirrors avoided** (`runLoop.verification` + `verificationRunner`)
- **15 agent / second clones avoided** (1 `doctor` malformed-config install + 14 `prepareAgentBranch` clones)
- **New regression coverage added**: 0 additional Git repositories created (assertions extend existing tests in `test/install.terminalProfiles.test.ts`, `test/workspace.test.ts`, `test/doctor.test.ts`, and `test/agentLanguage.test.ts`).

## Shared Fixture Tiers Introduced

Implemented in `test/support/workspaceFixture.ts` and wrapped with `afterEach` cleanup in `test/support/installFixture.ts`:

1. `makeTempDirectory(prefix?)` / `tempDirectory(prefix?)` — canonicalized (`realpathSync`) empty temporary directory with no Git, build, or install.
2. `makeGitRepo(name?)` / `gitRepo(name?)` — initialized local worktree on `main` with Fixture identity and separate `coordRoot`, no commits, no `origin`.
3. `makeLocalProduct(kind?, name?)` / `localProduct(kind?, options?)` — committed Go or plain local repository with no bare origin (`configureLocalOrigin` / `localProduct` configures a private unused local `origin` URL when preflight requires one).
4. `seedTrackingRef(productRoot, options?)` / `trackedProduct(kind?, options?)` — configures `origin` URL (preserving explicit overrides) and writes `refs/remotes/origin/<branch>` locally via `git update-ref` so `ensureAgentClone` exercises its real local-clone checkout path without a bare remote.
5. `makeProduct(kind?, name?)` / `product(kind?)` — full product with bare `originPath` and pushed `main`; retains `ProductFixture` (`originPath: string`) so tests depending on a bare remote stay statically distinct from `GitRepoFixture`.

## Zero-Creation Test Files (26 of 58)

None of these files initializes a Git repository, remote, mirror, or clone (in-memory, temp-directory, or mocked runner only):

- **Fast suite (`vitest.config.ts`, 25 files)**: `test/action.test.ts`, `test/agentLifecycle.test.ts`, `test/analytics.test.ts`, `test/ballotResponse.test.ts`, `test/codexQuota.test.ts`, `test/cursorHookUsage.test.ts`, `test/detachIssue.test.ts`, `test/evidence.test.ts`, `test/githubAuth.test.ts`, `test/githubIssue.test.ts`, `test/hash.test.ts`, `test/interactive.test.ts`, `test/issueReport.test.ts`, `test/machine.test.ts`, `test/orderScaffold.test.ts`, `test/paths.test.ts`, `test/protocol.test.ts`, `test/runLoop.decisions.test.ts`, `test/runLoop.delivery.test.ts`, `test/runLoop.workflow.test.ts`, `test/state.test.ts`, `test/tmux.test.ts`, `test/transcriptRead.test.ts`, `test/versionBump.test.ts`, `test/workflows.test.ts`.
- **System suite (`vitest.system.config.ts`, 1 file)**: `test/wrapper.test.ts`.

## Per-Test Inventory (32 Repository-Creating Files)

Columns follow issue #313: **Test | Current fixture | Required fixture | Action** (with baseline line, multiplicity, fixture chain, dependency, and outcome).

### 1. Shared product family (15 files)

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| `test/hookSync.test.ts`: `includes the shared Node selector in the canonical hook digest` (L568, x1) | `makeProduct()` (repo + bare origin + push) | `makeTempDirectory()` (copies hook/lib dirs only) | **Reduce** — migrated to `makeTempDirectory()` |
| `test/hookSync.test.ts`: single-install hook/commit/drift/attestation cases at L97, L134, L144, L175, L208 (`vendor=false/true`, x2), L231, L241, L252, L299, L550, L558, L598, L615 (13 sites, x14) | `installed()` -> `makeProduct()` + `install()` (repo + bare origin + clone) | `installedLocal()` -> `makeLocalProduct()` + `seedTrackingRef()` + `install()` (no bare origin; never pushes or reinstalls) | **Reduce** — migrated to `installedLocal()` (14 bare origins removed; real clone/hooks preserved) |
| `test/hookSync.test.ts`: push and reinstall cases at L114, L159, L185, L262 (x3), L278, L307, L320, L378 (x2), L430 (x2), L447, L465 (x2), L478, L492, L514, L530, L580, L645, L678, L711 (19 sites, x24) | `installed()` -> `makeProduct()` + `install()` (repo + bare origin + clone) | Full `makeProduct()` + `install()` (real `git push` or clean-base reinstall `git fetch`) | **Keep** — protects real pre-push transport, ref assertions on `originPath`, and reinstall fetches |
| `test/doctor.test.ts`: `classifies a config coord start could not read` (L324, x1) | `installed()` -> `makeProduct()` + `remote set-url` + `install()` (repo + bare origin + clone) | `makeTempDirectory()` with malformed `config.json` and explicit `project` (`doctor()` returns at `readConfig`) | **Reduce** — migrated to `makeTempDirectory()` (avoids repo, bare origin, install, and clone) |
| `test/doctor.test.ts`: remaining 26 `installed()` calls (x28, with `it.each` x2 at L76 and L344, plus two calls in `reports missing hooks distinctly...`) and `reports a stale vendor stamp` (L233, x1) (x29 total) | `makeProduct()` + `remote set-url` (orphaned bare origin) + `install()` | `makeLocalProduct()` + `seedTrackingRef()` + `install()` (preserves GitHub URL, vendoring, and clone diagnostics) | **Reduce** — migrated to `makeLocalProduct()` + `seedTrackingRef()` (29 bare origins removed; healthy case asserts tracking tip equals `HEAD`) |
| `test/onboard.test.ts`: `applies the happy-path defaults...` — `product()` (L288, x1) | `product()` -> `makeProduct("plain")` + push + `remote set-url` | `productWithOrigin()` with real bare `originPath` (test clones `fixture.originPath` into independent `human` checkout) | **Keep** — protects independent human clone |
| `test/onboard.test.ts`: `applies the happy-path defaults...` — `home-owner` (L293, x1) | `product("home-owner")` (repo + bare origin + 2 pushes) | `makeTempDirectory()` (used solely for an outside `home` path) | **Reduce** — migrated to `makeTempDirectory()` |
| `test/onboard.test.ts`: `applies the happy-path defaults...` — `unrelated` (L370, x1) | `product("unrelated")` (repo + bare origin + 2 pushes) | `makeGitRepo("unrelated")` (tests `"is not onboarded in this worktree"`) | **Reduce** — migrated to `makeGitRepo("unrelated")` |
| `test/onboard.test.ts`: remaining 13 `product()` calls (x14, with `python`/`flutter` x2 at L176) at L81, L96, L136, L176 (x2), L386, L410, L458, L459, L559, L585, L586, L604, L625 | `makeProduct("plain")` + extra commit + push + `remote set-url` | `makeLocalProduct("plain")` + extra commit + `seedTrackingRef()` with existing GitHub URL (bare origin was orphaned) | **Reduce** — migrated to `makeLocalProduct()` + `seedTrackingRef()` (14 bare origins removed) |
| `test/install.clones.test.ts`: single-install cases at L14, L42, L132 (`edited`/`tracked`, x2), L215 (4 sites, x5) | `product()` -> `makeProduct()` + `installOnce()` | `trackedProduct()` + `installOnce()` (no push, fetch, or human clone) | **Reduce** — migrated to `trackedProduct()` |
| `test/install.clones.test.ts`: `refuses a selected GitHub account on an SSH origin...` (L255, x1) | `product()` -> `makeProduct()` | `gitRepo()` (explicit SSH `origin` passed to `installOnce()`; fails at `requireHttpsGitHubOrigin` before branch check) | **Reduce** — migrated to `gitRepo()` |
| `test/install.clones.test.ts`: human clone, wiring, pushed aliases (`case aliases`, x2), divergence, and credential repair at L51, L71, L94 (x2), L143, L155 (5 sites, x6) | `product()` -> `makeProduct()` | Full `product()` (clones `originPath`, pushes aliases, fetches during reinstall/repair) | **Keep** — protects real remote transport and `originPath` parity |
| `test/install.configuration.test.ts`: `dry-run reports work without performing it` (L25, x1) and `rejects unusable branch %s before clone/config writes` (L47, x3) (x4 total) | `product()` -> `makeProduct()` | `localProduct()` (committed `main` + private local `origin` URL; keeps `feature/work` checkout for `@{-1}`) | **Reduce** — migrated to `localProduct()` |
| `test/install.configuration.test.ts`: single-install and branch-switched cases at L36, L58, L88, L96, L104, L114 (`AGENTS.md`/`AGENTS.MD`, x2), L125, L219 (8 sites, x9) | `product()` -> `makeProduct()` | `trackedProduct()` (L219 switches to `claude/work` before reinstall so `syncAgentClone` skips fetch) | **Reduce** — migrated to `trackedProduct()` |
| `test/install.configuration.test.ts`: clean-base reinstall and fast-forward cases at L11, L73, L135 (`edited`/`tracked`/`unchanged`, x3), L155, L187, L207 (6 sites, x8) | `product()` -> `makeProduct()` | Full `product()` (`syncAgentClone` fetches `origin` on clean `main`) | **Keep** — protects reinstall fetch and fast-forward behavior |
| `test/install.uninstall.test.ts`: all 13 initial-install + uninstall cases (L83, L96, L114, L132, L141, L152, L166, L174, L186, L210, L231, L233 `otherserver`, L261) (x13) | `product()` / `makeProduct("go", "otherserver")` | `trackedProduct()` (single install followed by uninstall; no fetch or push) | **Reduce** — migrated all 13 to `trackedProduct()` |
| `test/install.mailbox.test.ts`: `withdraws the peer-clone trust...` (L245, x1) | `product()` -> `makeProduct()` | `tempDirectory()` (runs embedded Node script against `settings.json` only) | **Reduce** — migrated to `tempDirectory()` |
| `test/install.mailbox.test.ts`: single-install cases at L18, L67, L144, L292, L302 (x5) | `product()` -> `makeProduct()` | `trackedProduct()` (single install, no fetch/push) | **Reduce** — migrated to `trackedProduct()` |
| `test/install.mailbox.test.ts`: `refuses a second workspace that would share one mailbox` — `second` (L293, x1) | `product()` -> `makeProduct()` | `localProduct()` (committed `main` + distinct private local `origin` URL; fails at `assertMailboxClaim`) | **Reduce** — migrated to `localProduct()` |
| `test/install.mailbox.test.ts`: reinstall and existing Cursor/Grok clone cases at L47, L185, L215, L221 (x4) | `product()` -> `makeProduct()` | Full `product()` (reinstall fetch or `git clone` from `originPath`) | **Keep** — protects reinstall fetch and pre-existing clone adoption |
| `test/install.launchers.test.ts`: `check mode decides without running an allowed real Git command...` (L23, x1) | `product()` -> `makeProduct()` | `tempDirectory()` with child `myserver` dir (invokes fake-git script only) | **Reduce** — migrated to `tempDirectory()` |
| `test/install.launchers.test.ts`: single-install shim and launcher tests at L67, L98, L121, L140, L163, L294 (x4), L333, L378 (8 sites, x11) | `product()` -> `makeProduct()` | `trackedProduct()` (single install, no fetch/push) | **Reduce** — migrated to `trackedProduct()` |
| `test/install.launchers.test.ts`: reinstall cases at L201 (`replaces its own stale copy...`) and L218 (`installs OpenCode...`) (x2) | `product()` -> `makeProduct()` | Full `product()` (reinstall fetches `origin` on clean `main`) | **Keep** — protects reinstall fetch |
| `test/install.terminalProfiles.test.ts`: `reads saved names, distinguishes errors...` (L116, x1) | `product()` -> `makeProduct()` | `tempDirectory()` (fake shell commands + plist only; asserts empty root before setup) | **Reduce** — migrated to `tempDirectory()` |
| `test/install.terminalProfiles.test.ts`: `writes per-agent Terminal profile defaults...` (L187, x1) | `product()` -> `makeProduct()` | `trackedProduct()` (single install) | **Reduce** — migrated to `trackedProduct()` |
| `test/install.terminalProfiles.test.ts`: reinstall profile-import cases at L21 and L53 (x2) | `product()` -> `makeProduct()` | Full `product()` (reinstall fetches `origin` on clean `main`) | **Keep** — protects reinstall fetch |
| `test/install.setup.test.ts`: pnpm helper (L12, x1), outside homes (L72, L173, x2), trust layouts (L142 x4, L171 x1, L208 x3) (6 sites, x11) | `product()` -> `makeProduct()` | `tempDirectory()` (canonicalized via `realpathSync` for macOS `syncAgentTrust` parity) | **Reduce** — migrated all 11 to `tempDirectory()` |
| `test/install.setup.test.ts`: `explains setup trust failure for a %s` (L160, x2) and `rejects a malformed or duplicated agent id...` (L221, x1) (x3) | `product()` -> `makeProduct()` | `gitRepo()` (L160 reads local Git config only; L221 fails at `validateAgentIds` before origin/branch checks) | **Reduce** — migrated to `gitRepo()` |
| `test/install.setup.test.ts`: invalid declaration (L231, x1) and refuse-adoption preflight (L237, L244, x2) (x3) | `product()` -> `makeProduct()` | `localProduct()` (committed `main` + private local `origin` URL distinct from stranger's `https://example.com/other.git`) | **Reduce** — migrated to `localProduct()` |
| `test/install.setup.test.ts`: bootstrap Node PATH (L41, x1), shared trust setup script (L107, x1), dry-run staging (L252, x1) (x3) | `product()` -> `makeProduct()` | `trackedProduct()` (L252 second run is `dryRun: true`, no fetch) | **Reduce** — migrated to `trackedProduct()` |
| `test/install.setup.test.ts`: `persists parent trust for all vendors...` installed product (L70, x1) | `product()` -> `makeProduct()` | Full `product()` (reinstalls 4 agents on clean `main`) | **Keep** — protects repeat-install fetch |
| `test/shellGuard.test.ts`: `bounds recursion and does not interpret dynamic words or heredoc data` (L193, x1) | `fixture()` -> `makeProduct("plain")` | `makeTempDirectory()` + `writeGitWrapper` (wrapper generation + pure parser checks) | **Reduce** — migrated to `makeTempDirectory()` |
| `test/shellGuard.test.ts`: index/config/worktree cases at L27, L40 (literal origin string), L109 (x3) | `fixture()` -> `makeProduct("plain")` | `worktreeFixture()` -> `makeGitRepo()` + `writeGitWrapper` (no commit, no remote) | **Reduce** — migrated to `worktreeFixture()` |
| `test/shellGuard.test.ts`: committed log/pinned-read cases at L70 (`vendors`, x5), L133, L154 (x7) | `fixture()` -> `makeProduct("plain")` | `fixture()` -> `makeLocalProduct("plain")` + `writeGitWrapper` (no remote) | **Reduce** — migrated to `makeLocalProduct("plain")` |
| `test/vendor.test.ts`: `refuses to replace a hook the product already tracks` (L81, x1) | `product()` -> `makeProduct()` | `makeLocalProduct()` + `seedTrackingRef()` before committing `githooks/pre-commit` | **Reduce** — migrated to `trackedLocalProduct()` |
| `test/vendor.test.ts`: `leaves a human clone able to commit...` (L58, x1) | `product()` -> `makeProduct()` | Full `product()` (pushes vendored hooks and clones `originPath` into fresh human clone) | **Keep** — protects push and fresh human clone |
| `test/verify-config.test.ts`: `proposes an exact tracked prose allowlist...` (L237, x1) | `makeProduct("plain")` | `makeGitRepo("prose")` (reads Git index only via `git ls-files`) | **Reduce** — migrated to `makeGitRepo("prose")` |
| `test/verify-config.test.ts`: `inspects index and actual push refs...` (L468, x1) | `makeProduct("plain")` + `git fetch origin` | `makeLocalProduct("plain")` + `seedTrackingRef()` (pins `refs/remotes/origin/main` at initial base for `inspectOutgoingChanges`) | **Reduce** — migrated to `makeLocalProduct("plain")` + `seedTrackingRef()` |
| `test/verify-config.test.ts`: `keeps every suite's fixtures off the index...` (L726, L738, x2) | `makeProduct()` + `makeProduct("plain", "inner")` | `makeLocalProduct()` + `makeLocalProduct("plain", "inner")` (tests `.git/index` isolation; never touches `originPath`) | **Reduce** — migrated both to `makeLocalProduct()` |
| `test/cli.test.ts`: `installedWorkspace()` (L2731, x16 expanded across install/onboard CLI tests) | `makeProduct()` + `remote set-url` | `makeLocalProduct()` + `seedTrackingRef()` with `https://github.com/example/myserver.git` | **Reduce** — migrated to `makeLocalProduct()` + `seedTrackingRef()` (16 bare origins removed) |
| `test/cli.test.ts`: `activates adopted commands from code evidence...` (L3136, x1) | `makeProduct("plain")` | `makeLocalProduct("plain")` (local commits and branch checkout only) | **Reduce** — migrated to `makeLocalProduct("plain")` |
| `test/cli.test.ts`: `rejects invalid wipe product paths...` (L1268, x1) | `makeProduct("plain")` + `git clone` from `originPath` | Full `makeProduct("plain")` (snapshots `product`, `clone`, and `originPath` refs) | **Keep** — protects independent product, remote, and clone ref immutability |
| `test/workspace.test.ts`: `uses a safe owner-only locator...` (L237, x1) and `keeps same-named products registered...` (L255, x2) (x3) | `makeProduct("plain")` | `makeGitRepo()` (local worktrees + `coordRoot` only; owner-locator test asserts `remote.origin.url` is `null`) | **Reduce** — migrated all 3 to `makeGitRepo()` |

### 2. Direct Git setups migrated (5 files — including `test/cli.test.ts` Grok host check)

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| `test/prepareAgentBranch.test.ts`: local-baseline, rejoin, and dirty-refusal cases at L50, L77, L78, L97, L119, L164, L182 (x3), L207, L433, L454, L455 (11 sites, x13) | `seedClone()` (product repo + bare origin + second clone) | `seedLocalClone()` (single worktree with two-commit `AGENTS.md` history, `main` at `v1`, `v2` in object store; pre-fetch dirty refusals exit in `snapshotCloneReadiness`) | **Reduce** — migrated to `seedLocalClone()` (13 bare origins and 13 second clones removed) |
| `test/prepareAgentBranch.test.ts`: `uses and reports the local base when origin is unavailable` (L620, x1) | `seedClone()` + `git remote remove origin` | `seedLocalClone({ configureOrigin: true })` (configures private local origin URL before `git remote remove origin` so transition and offline fallback remain identical without a bare repo) | **Reduce** — migrated to `seedLocalClone({ configureOrigin: true })` (1 bare origin and 1 second clone removed) |
| `test/prepareAgentBranch.test.ts`: missing-baseline fetch (L148), manual publication/refresh/dry-run (L232 x2, L254 x4, L280, L294, L302, L315), and agent base-ready sync/reset/post-checkout (L333, L374, L399, L485, L523, L524, L586) (18 setups) | `seedClone()` (product repo + bare origin + clone) | `seedClone()` (exercises real `git fetch`, `git push`, remote branch deletion, or origin advancement) | **Keep** — protects real transport and origin-sync semantics (including reachable missing-baseline fetch at L148) |
| `test/runLoop.verification.test.ts`: `leaves local-mode submissions to the hooks...` (L287, x1) | `gateFixture("local")` (seed repo + 4 commits + bare mirror) | `runLoopFixture.fixture()` + distinct valid test pins + real `CoordinatorRunLoop` (local mode bypasses verification and mirror reads) | **Reduce** — migrated to `fixture()` (1 seed repo and 1 bare mirror removed) |
| `test/runLoop.verification.test.ts`: remaining `gateFixture` cases (L73 x5, L105, L165, L234, L250 — x9) and advisory measurement clone (L307, x3) | `gateFixture()` / `git init` | Same (real mirror worktrees, commit ranges, and hook verification recording) | **Keep** — protects mirror range checks, finalization, and hook measurement ingestion |
| `test/verificationRunner.test.ts`: `resolves installed partial Node pins and reports an unavailable pin to doctor and hooks` (L208, x1) | `setup()` (seed repo + 3 commits + bare mirror + issue runtime) | `makeTempDirectory()` with `seed` subdir, fake binaries, and NVM layout (no Git commands executed) | **Reduce** — migrated to `makeTempDirectory()` (1 seed repo and 1 bare mirror removed) |
| `test/verificationRunner.test.ts`: remaining 12 `setup()` cases (L75, L96, L113, L136, L152, L240, L275, L290, L325, L340, L360, L374) | `setup()` (seed repo + bare mirror + issue runtime) | Same (materializes real mirror worktrees and computes tree/receipt identities) | **Keep** — protects receipt identity, locking, and worktree execution |
| `test/bootstrap.test.ts`: `stops before cloning without a required tool (%s)` (L142, x3) and `stops if tmux remains missing after an approved install (brew exit %i)` (L157, x2) (x5) | `fixture()` (source repo + commit + bare origin + push) | `fixture({ withSource: false })` with private absent source path (script exits during tool checks before `git clone`) | **Reduce** — migrated to `fixture({ withSource: false })` (5 source repos and 5 bare origins removed) |
| `test/bootstrap.test.ts`: remaining 9 clone/build/update bootstrap cases | `fixture()` (source repo + bare origin) | Same (executes real `scripts/bootstrap.sh` clone, ownership stamp, and rebuild) | **Keep** — protects real bootstrap cloning and update paths |
| `test/cli.test.ts`: `checks the Grok host on fresh start (%s)` — 9 compatibility-failure rows (`missing`, `Cursor CLI`, `Grok 1.x`, `Grok 3.x`, `not unified`, `missing flag`, `prose only`, `failed version`, `timeout`) (L354–355, x9) | `setup()` + `git init -b issue-1/cursor` + empty commit | `setup()` directory without `git init` / commit (`checkGrokHost` exits before `assertGrokLaunchReady` or Git branch checks) | **Reduce** — skipped `git init` and empty commit for the 9 compatibility-failure rows |
| `test/cli.test.ts`: `checks the Grok host on fresh start (%s)` — `stale launcher`, `found as agent`, `current` (x3), plus other direct CLI `git init` / `clone` cases (branch/credential/sandbox/reset checks) | Direct `fixtureGit` init/commit/clone | Same (exercises real launcher/branch/credential/sandbox Git reads) | **Keep** — protects real CLI Git behavior |

### 3. Retained Keep-only direct Git test files (13 files)

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| `test/agentEvent.test.ts` (9 `runtimeFixture` calls across 15 tests) | `git init` + local config keys (`coord.workspaceConfig`, `consensus.agentId`) | Same (`observeAgentLifecycle` resolves worktree and clone Git config) | **Keep** — minimal local `git init` without commits or remotes |
| `test/agentHookSync.test.ts` (21 tests; direct `git init` + index/commit fixtures) | Local `git init` + index staging / tree objects | Same (tests tracked-file refusal, case aliases, and index preservation) | **Keep** — minimal local Git index/tree fixtures |
| `test/agentLanguage.test.ts` (1 `git init` at L433 across 16 tests) | Bare `git init` worktree without config | Same (`resolveWorkspaceConfig` refusal in an unwired Git repository) | **Keep** — single minimal `git init` |
| `test/ballotPublication.test.ts` (7 tests; 1 real-Git test at L186 with product, bare origin, `BareMirror`) | Product repo + bare `origin` + bare `mirror` | Same (tests real evidence-branch publication and mirror GitHub author wiring) | **Keep** — real bare transport is the behavior under test |
| `test/finalization.test.ts` (2 tests; 2 local `git init` repos) | Local `git init` + commits | Same (tests finalization commit-tree and deletion-only verification) | **Keep** — minimal local commit history |
| `test/integration.test.ts` (2 e2e tests) | Seed repo + bare `origin` + agent clones + `BareMirror` + linked worktrees | Same (full multi-agent workflow end-to-end) | **Keep** — realistic e2e integration coverage |
| `test/mirror.test.ts` (8 tests; `repository()` + bare `origin` + `BareMirror` + linked worktrees) | Work repo + bare `origin` + `BareMirror` + linked worktrees | Same (tests `BareMirror` fetch, worktree materialization, author isolation, hermetic env) | **Keep** — mirror and linked-worktree behavior under test |
| `test/pinValidation.test.ts` (3 tests; 1 local `git init` + commits) | Local `git init` + commits | Same (tests ancestor/pin validation against real Git commit graph) | **Keep** — minimal local commit history |
| `test/runLoop.inputs.test.ts` (direct `BareMirror` + local repos for bound-input materialization) | Seed repo + bare mirror + materialized linked worktrees | Same (tests real blob/worktree export from `BareMirror`) | **Keep** — real mirror export under test |
| `test/runLoop.publication.test.ts` (2 real-Git tests at L472, L535 + mocked-runner mirror tests) | Local seed repo + bare `mirror` | Same (tests PR/publication range and mirror reads) | **Keep** — real mirror required only in the 2 real-Git cases |
| `test/runLoop.recovery.test.ts` (3 `editingFixture` calls at L362, L394, L412) | Minimal `git init` worktree | Same (tests dirty-clone / editing recovery detection) | **Keep** — minimal local worktree |
| `test/runLoop.runner.test.ts` (1 local `git init` + commit at L657; remaining mirror cases use mocked runners) | Local `git init` + 1 commit (`AGENTS.md`) | Same (tests real `ls-files -v` index flags and tip preservation) | **Keep** — single minimal local repo |
| `test/wipeIssue.test.ts` (8 tests; 3 real product + bare origin + clones + mirror setups) | Product + bare `origin` + clones + bare `mirror` | Same (tests branch deletion, remote cleanup, mirror removal, and dirty refusal across real clones) | **Keep** — realistic wipe integration coverage |

## Baseline vs. Migrated Installer Fetch Comparison

To guard against silent fetch regressions in `syncAgentClone` (`src/setupWorkspace.ts`, which logs `"could not fetch origin/<branch>"` and continues without throwing), all 12 installer/reinstall suites (`test/doctor.test.ts`, `test/vendor.test.ts`, `test/hookSync.test.ts`, `test/onboard.test.ts`, `test/install.clones.test.ts`, `test/install.configuration.test.ts`, `test/install.launchers.test.ts`, `test/install.mailbox.test.ts`, `test/install.setup.test.ts`, `test/install.terminalProfiles.test.ts`, `test/install.uninstall.test.ts`, and `test/cli.test.ts`) were observed before and after migration by wrapping `ensureAgentClone`'s logger in an external temporary test config (leaving `PATH` and tracked files untouched and removing no messages).

- **Fast installer suites (`doctor`, `vendor`)**: 0 fetch/sync events at baseline; 0 after migration (**0 diffs**).
- **System installer suites (10 files)**: 174 `ensureAgentClone` lifecycle log events at baseline; exact 1-for-1 match after migration across every test title, row, and outcome (**0 diffs**):
  - **All 23 baseline `fast-forwarded` reinstall cases** remained `fast-forwarded` after migration with identical counts (`hookSync` 5 cases, `install.clones` 3 cases / 10 events, `install.configuration` 8 cases / 9 events, `install.launchers` 2 cases / 5 events, `install.mailbox` 2 cases / 7 events, `install.setup` 1 case / 4 events, `install.terminalProfiles` 2 cases / 9 events).
  - **Pre-existing `could not fetch origin/` diagnostics (unchanged)**: only the 6 tests that already used non-reachable `https://github.com/...` URLs during re-install/re-onboard (`test/cli.test.ts` `install`/`onboard` Terminal-profile opt-out x2, and `test/onboard.test.ts` happy-path x10, custom-runtime x2, nested-runtime x1, failed-doctor-re-onboard x1).
  - **New `could not fetch origin/` diagnostics**: **0**.
