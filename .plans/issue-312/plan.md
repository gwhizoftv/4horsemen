# Issue 312 — Split the installer and run-loop suites by behavior

Let Vitest schedule independent files in parallel while keeping each file's tests sequential. Preserve the existing test bodies, names and tier membership. Measure the change against the unsplit suites on the same machine.

## Exact File List to be changed or deleted

- `test/install.test.ts` — delete after moving all installer cases and helpers.
- `test/runLoop.test.ts` — delete after moving all run-loop cases and helpers.
- `vitest.system.config.ts` — replace the single installer entry in the include list with the installer pattern below.
- `vitest.config.ts` — make the identical replacement in the fast exclusion list. Its existing include already collects the run-loop files.

## Exact file list to be created

Each row is an independently runnable group. Line ranges refer to the original suite for that family at baseline `6540505c48660433500a5291dcdc5c336443edba`. Counts come from Vitest collection on macOS, including expanded parameter rows.

| New file | Original lines | Cases | Focus |
| --- | --- | ---: | --- |
| `test/install.terminalProfiles.test.ts` | 67–233, 450–465 | 6 | Profile import, templates, host behavior and per-agent defaults |
| `test/install.setup.test.ts` | 236–442, 1016–1055 | 18 | Bootstrap tools, vendor trust and preflight checks |
| `test/install.clones.test.ts` | 443–449, 466–705 | 13 | Manual use, clone wiring, tracked files, origins and GitHub accounts |
| `test/install.configuration.test.ts` | 708–850, 1057–1120, 1898–1913 | 21 | Idempotence, emitted config, opt-in product edits, reinstall and saved timing |
| `test/install.uninstall.test.ts` | 877–1014, 1122–1216 | 15 | Deletion guard, teardown and workspace scope |
| `test/install.mailbox.test.ts` | 1218–1517 | 9 | Completion mailbox grants, migrations and revocation |
| `test/install.launchers.test.ts` | 1519–1896 | 14 | Generated Git shim and agent launchers |
| `test/runLoop.runner.test.ts` | 72–120, 290–549, 608–895, 2709–2751 | 53 | Bounded processes, owner reminders, initialization and reopening Terminal windows |
| `test/runLoop.recovery.test.ts` | 897–1183, 5191–5470 | 40 | Vendor resource recovery and the ready/stall watchdog |
| `test/runLoop.delivery.test.ts` | 1185–1669 | 53 | Durable delivery safety, reservations, retries and holds |
| `test/runLoop.decisions.test.ts` | 1840–2495, 4900–5189 | 36 | Plurality selection, plan approval, amendments and third revision closeout |
| `test/runLoop.workflow.test.ts` | 1745–1833, 2496–2708, 2752–3428 | 40 | Ready handoff, action preparation, phase timing, lifecycle and completions |
| `test/runLoop.publication.test.ts` | 1834–1839, 3429–4014 | 17 | Origin parsing, R7 outbox, owner hooks, PRs and final checks |
| `test/runLoop.verification.test.ts` | 4017–4398 | 16 | Coordinator gates and advisory verification ingestion |
| `test/runLoop.inputs.test.ts` | 4400–4897 | 18 | Materialized inputs and resolved change scope |

- `test/support/installFixture.ts` — share the existing product lifecycle and installer defaults across the seven system files.
- `test/support/runLoopFixture.ts` — share the existing isolated runtime, delivery simulation and publication setup across the eight fast files.

## Reuse and Scope

Use `test/install.*.test.ts` in both configs. Keep all other entries, isolation, worker settings, timeouts, `test/support/isolateGitEnvironment.ts`, `test/support/yieldEventLoop.ts` and the integration-only e2e config intact. No runtime, dependency, script or workflow changes.

Move complete test declarations, including tables, guards, timeouts, comments and embedded scripts. Reopen the original `coord install — two-mode footprint` and `effectful run loop` describe blocks around their respective fragments in each destination. Retain the nested plurality group and the final installer timing test at its original top level. Adjust relative ESM imports for the support directory and keep only used imports in each file. No test file imports another test file.

- **Installer.** Move lines 31–65 and 852–865 into the installer helper. Keep `product`, `installOnce`, `uninstallOnce` and the `ProductFixture` registry with their existing `afterEach`. Continue using `ensureBuilt`, `makeProduct`, `repoRoot`, `silence`, `writeDeclaration`, `declaredChecks` and `passingVerify` from `test/support/workspaceFixture.ts`. Preserve temporary homes and override order. Import the same registry for the explicit second product at line 1181. Keep `expectCoordinationDeletionRefused` local to uninstall and `shimEnv` with the shim tests.
- **Run loop.** Move the roots registry and cleanup (67–70), `actionIdFor`, `fixture`, `IDLE_PANE`, the Muse and Grok pane helpers, `safetyFixture` and `seedPendingPublication` into the run-loop helper. Preserve the per-call temporary workspace, private mailbox, `RunLoopDependencies`, scripted `TmuxController`, clock and fresh `CoordinatorRunLoop` per tick. Keep the extra process and watchdog roots at lines 88 and 5196 registered with that same cleanup. Keep `ownerViews` in runner, the quota helpers in recovery, and the digest, Git SHA, `AcceptedResponse` and `BallotBatch` fixtures in decisions. Leave suite-local helpers with their suites.
- **Isolation.** Each file imports its family's helper as a value so its original module-level cleanup registers once in that file's isolated Vitest context. Keep environment restoration before product cleanup, root removal after each case and all existing timer, spy, subprocess and built-in export restoration. Keep temporary workspace creation inside tests.

## Tests

Use the existing cases as regression coverage. The new file discovery and focused runs below fail on the unsplit layout. No extra product cases or permanent test-count assertions are needed.

1. Before moving code and again afterwards, collect with `pnpm exec vitest list --config vitest.system.config.ts test/install. --json --includeTaskLocation` and `pnpm exec vitest list --config vitest.config.ts test/runLoop. --json --includeTaskLocation`. Compare sorted full names per family with duplicates preserved. Two malformed Claude trust rows have the same title. Expect 96 installer and 273 run-loop cases on macOS. Compare on the same platform because list omits skipped cases. Also compare the source declarations including guards and table data to catch changes to skipped cases.
2. Run `pnpm exec vitest list --config vitest.config.ts --filesOnly` and repeat with the system and e2e configs. Require all seven installer files only in system, all eight run-loop files only in fast, neither original, no support modules and unchanged membership for every other file.
3. Exercise independent selection with `pnpm exec vitest run --config vitest.system.config.ts test/install.terminalProfiles.test.ts` and `pnpm exec vitest run --config vitest.config.ts test/runLoop.delivery.test.ts`. Expect just the selected group's cases in each run.
4. Benchmark both families before and after using `pnpm build` once per layout before timing, then `pnpm exec vitest run --config vitest.system.config.ts test/install.` and `pnpm exec vitest run --config vitest.config.ts test/runLoop.` separately. Keep the same machine, worker defaults, versions and comparable load. Record wall time, slowest file, pass and skip counts and any failures. Repeat noisy measurements. Use available full-tier timings from `pnpm test:system` and `pnpm test:fast` to distinguish suite impact from focused speedup. Report missing evidence and regressions explicitly.

Leave mandatory `pnpm check:fast` and final `pnpm check` to the configured hooks and coordinator as applicable. Avoid duplicating their suites.

## Alternatives Rejected

Concurrent cases inside the original files could interfere through environment stubs, timers and cleanup. Importing all groups through one test entry would keep them on one worker. Arbitrary equal line counts would split related setup and make focused runs harder to find.

## Risks and Mitigations

More parallel Git processes can contend for disk, CPU and memory. Keep per-test repositories and homes, prebuild for comparable timings and watch for timeouts or leaked processes under normal parallelism. Keep the existing lazy build check for standalone runs. Compare elapsed time directly because summed worker durations overstate the wait. The issue's 39% example is illustrative.

## Conclusion

The split lets developers run Terminal profile or delivery tests independently while preserving all 369 collected macOS cases. Verify coverage, tier membership and check results, then report the measured change in elapsed time for each family.
