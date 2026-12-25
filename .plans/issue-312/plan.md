# Issue #312 Plan — Split `test/install.test.ts` and `test/runLoop.test.ts` into smaller Vitest files

## Exact File List to be changed or deleted

### Files to be changed
- `vitest.config.ts` — replace `"test/install.test.ts"` in `test.exclude` with the six explicit `test/install.*.test.ts` file paths so the fast tier excludes every split system test file.
- `vitest.system.config.ts` — replace `"test/install.test.ts"` in `test.include` with the same six explicit `test/install.*.test.ts` file paths so every split install suite runs in the system tier.
- `test/support/workspaceFixture.ts` — serialize stale/missing `dist/main.js` rebuilds in `ensureBuilt()` with an atomic lock file in `tmpdir()` (keyed by SHA-256 of `repoRoot`, with double-checked freshness, dead-PID / stale-empty-file reclamation, and optional overrides for unit testing) so parallel `install.*.test.ts` workers cannot race on concurrent `pnpm build` writes into `dist/`.
- `test/verify-config.test.ts` — add focused tests covering `ensureBuilt()` cross-worker lock serialization (fresh fast-path, live-owner wait + double-checked skip, dead-PID reclamation, timeout without stealing a live lock) and explicit suite-tier assertions for the split `test/install.*.test.ts` and `test/runLoop.*.test.ts` files alongside the existing disjoint-partition test.

### Files to be deleted
- `test/install.test.ts` — replaced without loss by the six `test/install.*.test.ts` files (all 96 test cases preserved verbatim) and `test/support/installFixture.ts`.
- `test/runLoop.test.ts` — replaced without loss by the seven `test/runLoop.*.test.ts` files (all 273 test cases preserved verbatim) and `test/support/runLoopFixture.ts`.

## Exact file list to be created

### Shared test-support modules (2 files)
- `test/support/installFixture.ts` — extracts the cross-file install test helpers from `test/install.test.ts` (`createInstallHarness`, `installOnce`, `uninstallOnce`, `expectCoordinationDeletionRefused`), built on `test/support/workspaceFixture.ts`.
- `test/support/runLoopFixture.ts` — extracts the cross-file run-loop test helpers from `test/runLoop.test.ts` (`createRunLoopHarness`, `IDLE_PANE`, `MUSE_IDLE_PANE`, `grokBox`, `responseDigestFixture`, `gitShaFixture`, `actionIdFor`, `acceptedResponseFixture`, `publishedBallotBatchFixture`, `ownerViews`, `seedPendingPublication`).

### Split `install` system test files (6 files, 96 test cases total; empirical serial baseline 229.08s)
- `test/install.terminalProfiles.test.ts` (6 cases, ~20.8s baseline):
  - `describe("Terminal profiles")` (`test/install.test.ts` L67–233: 5 cases, 17.06s)
  - `writes per-agent Terminal profile defaults into workspace config` (`test/install.test.ts` L450–464: 1 case, 3.73s)
- `test/install.footprint.test.ts` (10 cases, ~43.5s baseline):
  - Core two-mode footprint & clone isolation from `coord install — two-mode footprint` (`test/install.test.ts` L443–448, L466–599: manual-work advertisement, active identities, empty product git status, fresh human clone, wires agent clone, `keeps tracked instructions and hooks clean through uninstall` x2 [31.78s], `preserves and reports a edited/tracked Git shim` x2 [5.34s], seeds clones from origin)
- `test/install.trustAndAuth.test.ts` (17 cases, ~26.9s baseline):
  - Setup helpers, vendor folder trust & GitHub account binding from `coord install — two-mode footprint` (`test/install.test.ts` L236–442 [14 cases: native pnpm without Corepack, bootstrap Node PATH isolation, vendor trust persistence/setup-scripts/disallowed-parents/failures/unrelated-Codex-value/malformed-settings] and L600–706 [3 cases: selected GitHub account binding/reinstall/uninstall, token verification at launch, SSH origin refusal])
- `test/install.configuration.test.ts` (18 cases, 36.43s baseline):
  - `coord install — idempotence` (`test/install.test.ts` L708–731: 2 cases, 3.72s)
  - `coord install — emitted config` (`test/install.test.ts` L733–799: 8 cases, 14.59s)
  - `coord install — preflight before effects` (`test/install.test.ts` L1016–1055: 4 cases, 4.39s)
  - `coord install — reinstall` (`test/install.test.ts` L1057–1120: 3 cases, 10.65s)
  - Top-level `preserves chosen timing on reinstall and refuses malformed saved settings` (`test/install.test.ts` L1898–1913: 1 case, 3.08s)
- `test/install.uninstall.test.ts` (22 cases, 50.59s baseline):
  - `install deletion guard` (`test/install.test.ts` L877–924: 4 cases, 0.00s)
  - `coord uninstall` (`test/install.test.ts` L926–1014: 6 cases, 15.96s)
  - `coord uninstall — scope` (`test/install.test.ts` L1122–1216: 5 cases, 12.22s)
  - `coord install — opt-in product changes` (`test/install.test.ts` L801–850: 7 cases, 22.41s — 5 of 7 cases verify `--write-product` preservation/cleanup across reinstall and uninstall)
- `test/install.agents.test.ts` (23 cases, 50.90s baseline):
  - `completion mailbox wiring` (`test/install.test.ts` L1218–1517: 9 cases, 26.92s)
  - `generated git shim` (`test/install.test.ts` L1530–1723: 7 cases, 11.46s, keeping `shimEnv` private to this file)
  - `generated agent launchers` (`test/install.test.ts` L1725–1896: 7 cases, 12.52s)

### Split `runLoop` fast test files (7 files, 273 test cases total; empirical serial baseline 112.33s)
- `test/runLoop.deliverySafety.test.ts` (53 cases, 22.06s baseline):
  - `describe("durable delivery safety")` (`test/runLoop.test.ts` L1185–1670: 53 cases, 22.06s)
- `test/runLoop.deliveryWatchdog.test.ts` (48 cases, ~20s baseline):
  - `describe("ready-driven delivery and stall watchdog")` (`test/runLoop.test.ts` L5191–5470: 17 cases, 11.02s, keeping `editingFixture` and `nextAction` private to this file)
  - Delivery, readiness, completion-reissue & stall-health cases from `effectful run loop` (`test/runLoop.test.ts` L1746–1833 [9 cases: ready-before-verification x2, ready-receipt handling x7] and L2752–3428 [22 cases: malformed completion reissue, deferred reasons, Codex composer deferral, accepted/reread, delayed correlation, 45s/Stop, JOIN stale report, busy-pane retry, legacy degraded, delayed SessionStart x2, lost prompt resend x3, pull-only, transient fetch failure, missing harness hold, pause/abandon/drop x3, in-flight completion during owner question])
- `test/runLoop.remindersAndInit.test.ts` (52 cases, 17.49s baseline):
  - `describe("bounded process runner")` (`test/runLoop.test.ts` L72–121: 3 cases, 5.10s)
  - `describe("owner reminders and advisory diagnostics")` (`test/runLoop.test.ts` L290–550: 29 cases, 7.89s)
  - `describe("runner waiting and initialization")` (`test/runLoop.test.ts` L608–896: 20 cases, 4.50s)
- `test/runLoop.resources.test.ts` (23 cases, 12.83s baseline):
  - `describe("vendor resource evidence and recovery")` (`test/runLoop.test.ts` L897–1184: 23 cases, 12.83s, keeping `QUOTA_BASE`, `hoursFromBase`, `codexLimits`, `quotaFixture`, `claudeFailure`, and `bucketLimits` private to this file)
- `test/runLoop.verification.test.ts` (16 cases, 17.81s baseline):
  - `describe("coordinator verification gates")` (`test/runLoop.test.ts` L4017–4302: 12 cases, 17.06s, keeping `cached` and `gateFixture` private to this file)
  - `describe("advisory verification ingestion")` (`test/runLoop.test.ts` L4303–4405: 4 cases, 0.75s, keeping `measurementFixture` private to this file)
- `test/runLoop.publication.test.ts` (32 cases, ~16.5s baseline):
  - Publication, PR policy, final-profile checks & post-completion hook cases from `effectful run loop` (`test/runLoop.test.ts` L1834–1839 [1 case: `githubRepositoryFromOrigin`] and L3429–4016 [16 cases: durable R7 outbox x2, owner hooks, relative graders, live hook owner, interrupted process group x2, frozen-pin recovery guard, draft PR, coord-merged PR, merge failure URL retention, invalid origin, final profile selection x3, failed final checks])
  - `describe("third revision closeout")` (`test/runLoop.test.ts` L4900–5190: 15 cases, 2.66s, keeping `terminalFixture` private to this file)
- `test/runLoop.selectionAndInputs.test.ts` (49 cases, ~7s baseline):
  - `effectful run loop > plurality selection` (`test/runLoop.test.ts` L1840–2080: 11 cases, 1.35s)
  - Selection, plan/amendment binding, phase-clock & terminal-reopen cases from `effectful run loop` (`test/runLoop.test.ts` L2081–2751: 20 cases)
  - `describe("materialized bound inputs")` (`test/runLoop.test.ts` L4406–4742: 10 cases, 1.14s, keeping `documents` and `readingMirror` private to this file)
  - `describe("coordinator-resolved change scope")` (`test/runLoop.test.ts` L4743–4899: 8 cases, 0.25s, keeping `pinnedInputs` and `countingMirror` private to this file)

## Reuse and Scope

### Scope boundaries
- Stay strictly within Issue #312: split only the two largest Vitest suites (`test/install.test.ts` and `test/runLoop.test.ts`), update Vitest tier config for the split `install` files, and harden the shared `ensureBuilt()` fixture helper against concurrent worker rebuilds.
- Zero production (`src/`, `githooks/`, `scripts/`, `templates/`) changes. Do not split other test files (`test/cli.test.ts`, `test/tmux.test.ts`, etc.), do not alter Vitest pool/worker architecture or global timeouts, and do not rewrite historical documentation in `docs/` or `plan.md`.
- Keep all split files directly in `test/` matching `test/<suite>.<domain>.test.ts` so `test/verify-config.test.ts`'s non-recursive `readdirSync(join(repoRoot, "test"))` disjoint-partition check covers every split file automatically, and so focused runs like `pnpm exec vitest run --config vitest.system.config.ts test/install.terminalProfiles.test.ts` and `pnpm exec vitest run test/runLoop.verification.test.ts` work directly.

### Reused existing helpers, setup files, and tests
- `test/support/workspaceFixture.ts`: reuse `repoRoot`, `ensureBuilt`, `git`, `tryGit`, `makeProduct`, `writeDeclaration`, `passingVerify`, `declaredChecks`, `silence`, and `type ProductFixture` across `test/support/installFixture.ts`, `test/install.*.test.ts`, and `test/runLoop.*.test.ts`.
- `test/support/isolateGitEnvironment.ts` and `test/support/yieldEventLoop.ts`: reuse unchanged in both `vitest.config.ts` and `vitest.system.config.ts` `setupFiles` (other system suites such as `hookSync.test.ts`, `onboard.test.ts`, and `cli.test.ts` still run >60s synchronously and need `yieldEventLoop.ts`).
- `test/verify-config.test.ts`: reuse and extend the existing `"declares coordinator verification whose final components equal pnpm check, over a disjoint test partition"` and `"test Git isolation"` test-harness coverage rather than creating a new config test file.
- `test/tsconfig.json` (`"./**/*.ts"`) and `eslint.config.mjs` (`eslint src test`): reuse unchanged — all created `test/*.test.ts` and `test/support/*.ts` files are automatically typechecked and linted.

### Justification for each new file
- `test/support/installFixture.ts` (1 file): avoids duplicating `product`, `installOnce`, `uninstallOnce`, `expectCoordinationDeletionRefused`, and `afterEach` cleanup across six `install.*.test.ts` files, while keeping `test/support/workspaceFixture.ts` free of `src/install.ts`, `src/state.ts`, and `vitest` imports (since 15 unrelated test suites import `workspaceFixture.ts`). Exposes `createInstallHarness()` which registers `afterEach(() => { vi.unstubAllEnvs(); for (const f of fixtures.splice(0)) f.cleanup(); })` explicitly per test file with no import-time side effects.
- `test/support/runLoopFixture.ts` (1 file): avoids duplicating `fixture`, `safetyFixture`, `IDLE_PANE`, `MUSE_IDLE_PANE`, `grokBox`, `ownerViews`, `seedPendingPublication`, and the ballot/digest fixture builders across seven `runLoop.*.test.ts` files. Exposes `createRunLoopHarness()` with explicit per-file `afterEach` temp-root cleanup (`trackRoot`, `fixture`, `safetyFixture`). All single-file helpers (`quotaFixture`, `gateFixture`, `measurementFixture`, `terminalFixture`, `editingFixture`, `readingMirror`, `countingMirror`) remain private to their owning test file.
- Six `test/install.*.test.ts` files: empirical baseline measurement (`pnpm exec vitest run --config vitest.system.config.ts test/install.test.ts`) showed 96 tests taking 229.08s serially, with `coord install — two-mode footprint` alone taking 74.10s. Splitting by domain into six files brings the heaviest chunk down to ~50.9s (4.5x reduction in critical path, well under the ~81–91s duration of `cli.test.ts`, `onboard.test.ts`, and `hookSync.test.ts`) and provides the exact focused entry point `test/install.terminalProfiles.test.ts` cited in Issue #312.
- Seven `test/runLoop.*.test.ts` files: empirical baseline measurement (`pnpm exec vitest run --config vitest.config.ts test/runLoop.test.ts`) showed 273 tests taking 112.33s serially, dominated by `effectful run loop` (27.06s), `durable delivery safety` (22.06s), `coordinator verification gates` (17.06s), `vendor resource evidence and recovery` (12.83s), and `ready-driven delivery and stall watchdog` (11.02s). Splitting into seven domain-coherent files caps the heaviest chunk at ~22.1s (5x reduction in critical path) with every file between 330 and 1,400 lines.

## Tests

### Existing test suite migration and parity checks
- Preserve every test case, assertion, timeout (`30_000` on multi-agent install tests), `it.each` matrix, and platform guard (`it.runIf(process.platform === "darwin")`, `it.skipIf(process.platform === "win32")`) verbatim across the split files:
  - Total `install` cases before = 96; sum across the 6 `test/install.*.test.ts` files = 6 + 10 + 17 + 18 + 22 + 23 = **96**.
  - Total `runLoop` cases before = 273; sum across the 7 `test/runLoop.*.test.ts` files = 53 + 48 + 52 + 23 + 16 + 32 + 49 = **273**.

### New focused tests (added to existing `test/verify-config.test.ts`)
1. `ensureBuilt()` cross-worker lock serialization (fails before the `workspaceFixture.ts` change, passes after):
   - Fresh fast-path: when `entry` mtime is newer than `srcDir`, `build` is not invoked and no lock file is created.
   - Live-owner contention + double-checked skip: when a live child process holds `lockPath`, updates `entry` to be newer than `srcDir`, and releases the lock, a concurrent `ensureBuilt()` caller waits until release, observes the fresh `entry`, and invokes `build` zero times.
   - Dead-PID lock reclamation: when `lockPath` contains a terminated process's PID and `entry` is stale, `ensureBuilt()` reclaims the stale lock, runs `build` once, and removes `lockPath`.
   - Timeout fail-closed: when `lockPath` is held by a live PID (`process.pid`) past a short `timeoutMs`, `ensureBuilt()` throws a timeout error without invoking `build` and without deleting the live owner's lock file.
2. Suite partition & split ownership (extends existing `test/verify-config.test.ts` partition test):
   - Existing disjoint-partition check guarantees every `test/*.test.ts` file is matched by exactly one of `vitest.config.ts`, `vitest.system.config.ts`, or `vitest.e2e.config.ts`.
   - Assert explicitly that all `test/install.*.test.ts` files are owned exclusively by `systemConfig` and all `test/runLoop.*.test.ts` files are owned exclusively by `fastConfig`.

### Validation and benchmark commands to run during implementation
1. Focused fast checks on new/modified infrastructure:
   - `pnpm exec vitest run --config vitest.config.ts test/verify-config.test.ts`
   - `pnpm exec vitest run --config vitest.system.config.ts test/install.terminalProfiles.test.ts` (verifies the focused ergonomics path from Issue #312)
2. Parity and benchmark measurements (recording exact test counts and wall-clock durations before vs. after on the same machine):
   - `pnpm test:fast` (verifies all 7 `test/runLoop.*.test.ts` files run in parallel with all other fast suites and total test count is unchanged + new `verify-config` tests)
   - `pnpm test:system` (verifies all 6 `test/install.*.test.ts` files run in parallel with all other system suites and total test count is unchanged)
3. Static validation (before committing; hooks run coordinated checks):
   - `pnpm lint && pnpm typecheck`
   - Note: `vitest.config.ts` and `vitest.system.config.ts` edits trigger full coordinator checks (`build`, `test:e2e`, etc.) when the coordinator evaluates the candidate pin.

## Alternatives Rejected

1. **Using Vitest `it.concurrent` inside the existing monolithic `install.test.ts` and `runLoop.test.ts` files.**
   - Rejected because tests inside `install.test.ts` mutate process-wide state (`vi.stubEnv("PATH", ...)`, `vi.stubEnv("GH_TOKEN", ...)`, `vi.spyOn(childProcess, "spawnSync")` + `syncBuiltinESMExports()`, `process.env.COORD_GIT_DELEGATE`) and tests inside `runLoop.test.ts` mutate `vi.useFakeTimers()`, `vi.spyOn(hash, "sha256")`, and `vi.spyOn(stateModule, "readJournal")`. Concurrent tests in one worker process would race on those globals; separate files isolate them cleanly per Vitest worker process.
2. **Placing split files in subdirectories (`test/install/*.test.ts`, `test/runLoop/*.test.ts`).**
   - Rejected because `test/verify-config.test.ts` scans `readdirSync(join(repoRoot, "test"))` non-recursively to enforce the disjoint suite partition, and because Issue #312 explicitly uses flat dotted names (`test/install.terminalProfiles.test.ts`, `install.agents.test.ts`, `install.configuration.test.ts`, `install.uninstall.test.ts`).
3. **Using a glob `"test/install.*.test.ts"` instead of explicit file paths in `vitest.config.ts` and `vitest.system.config.ts`.**
   - Rejected to match the existing explicit-file convention in both configs (`"test/cli.test.ts"`, `"test/onboard.test.ts"`, etc.) and to prevent any future fast unit test named `install.<something>.test.ts` from silently shifting into the system tier without an intentional config edit. `test/verify-config.test.ts` already guarantees `vitest.config.ts` and `vitest.system.config.ts` cannot drift out of sync.
4. **Adding `installOnce` / `uninstallOnce` directly to `test/support/workspaceFixture.ts`.**
   - Rejected because 15 unrelated test suites import `workspaceFixture.ts`, which currently depends only on Node built-ins. Adding `src/install.ts`, `src/state.ts`, and `vitest` imports to `workspaceFixture.ts` would couple every unit suite to the installer module graph.
5. **Moving `ensureBuilt()` into Vitest `globalSetup` instead of locking `ensureBuilt()` in `test/support/workspaceFixture.ts`.**
   - Rejected because `ensureBuilt()` is called from both `vitest.config.ts` (`doctor.test.ts`, `vendor.test.ts`) and `vitest.system.config.ts` (`hookSync.test.ts`, `onboard.test.ts`, `cli.test.ts`, and all `install.*.test.ts`), and should continue working even when invoked directly or with alternate Vitest flags. Locking the stale-rebuild slow path directly in `ensureBuilt()` is minimal (~30 lines), has zero cost when `dist/` is fresh, and protects every caller.
6. **Splitting into only 4 `install` files without splitting `coord install — two-mode footprint` (74.10s).**
   - Rejected because empirical timing showed `two-mode footprint` alone accounts for 74.10s (32% of `install.test.ts`). Splitting it cleanly into `install.footprint.test.ts` (~43.5s), `install.trustAndAuth.test.ts` (~26.9s), and the Terminal profile default case in `install.terminalProfiles.test.ts` (~20.8s total) avoids leaving a 74s straggler while keeping `install.terminalProfiles.test.ts` directly runnable.
7. **Changing Vitest `maxWorkers` or pool configuration speculatively.**
   - Rejected per implementation discipline: preserve existing Vitest worker/pool defaults unless benchmarking reveals a concrete contention failure.

## Risks and Mitigations

- **Concurrent `ensureBuilt()` race when `dist/` is missing or stale (shared resource & repeated initialization risk from Issue #312).**
  - *Mitigation*: Serialize stale rebuilds in `test/support/workspaceFixture.ts` using an exclusive lock file in `tmpdir()` keyed by `repoRoot`, with double-checked mtime freshness under the lock and dead-PID / stale-empty-file reclamation. Only one worker runs `pnpm build`; sibling workers wait and skip the redundant build. Verified by dedicated unit tests in `test/verify-config.test.ts`.
- **Disk / Git / CPU contention across more parallel workers during `pnpm test:system` and `pnpm test:fast`.**
  - *Mitigation*: Keep file counts moderate (6 `install` files, 7 `runLoop` files — balanced by empirically measured timings rather than 20+ tiny files) so Vitest worker startup and concurrent git/tmp I/O stay bounded. Benchmark `pnpm test:fast` and `pnpm test:system` before vs. after during implementation and record actual wall-clock results.
- **Accidental loss of a test case, timeout override, or `afterEach` cleanup hook during mechanical splitting.**
  - *Mitigation*: Map every line range explicitly in this plan, verify exact total test counts against baseline (96 `install` cases, 273 `runLoop` cases), preserve both explicit `30_000` test timeouts in `install.footprint.test.ts` and `install.trustAndAuth.test.ts`, and invoke `createInstallHarness()` / `createRunLoopHarness()` in every split file so `vi.unstubAllEnvs()` and temp-directory `rmSync` cleanup run after every test.
- **Vitest config drift causing a split file to run twice (in both fast and system tiers) or zero times.**
  - *Mitigation*: Update `vitest.config.ts` and `vitest.system.config.ts` in lockstep and validate with `test/verify-config.test.ts`'s disjoint-partition invariant (`expect(owners, file).toHaveLength(1)`).
- **Shared global state leaking across tests within or between split files.**
  - *Mitigation*: Audited all `process.env`, `vi.stubEnv`, `vi.spyOn`, `vi.useFakeTimers`, and `mkdtempSync` usages in both files: every test creates an isolated temp directory and home path (`join(fixture.workspaceRoot, "home")` or `mkdtempSync(join(tmpdir(), "coord-loop-"))`), and Vitest isolates module/env state per file worker. Per-file `createInstallHarness()` / `createRunLoopHarness()` keep `fixtures`/`roots` arrays file-local.
- **Single-file invocation ergonomics for system tests.**
  - *Mitigation*: Because `vitest.config.ts` excludes system tests, focused runs of `install.*.test.ts` use `pnpm exec vitest run --config vitest.system.config.ts test/install.terminalProfiles.test.ts` (matching the existing `vitest.system.config.ts` architecture without breaking the fast/system tier separation).

## Conclusion

Splitting `test/install.test.ts` (96 cases, 229.08s serial) into six domain-organized system test files (heaviest chunk ~50.9s) and `test/runLoop.test.ts` (273 cases, 112.33s serial) into seven domain-organized fast test files (heaviest chunk ~22.1s), backed by two focused shared-fixture modules and a cross-worker lock around `ensureBuilt()`, directly addresses Issue #312 with zero production-code changes, zero test loss, full compliance with `test/verify-config.test.ts`'s disjoint suite partition, and empirically balanced parallel chunks.
