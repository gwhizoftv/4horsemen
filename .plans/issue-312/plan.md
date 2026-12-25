# Issue 312: split the two largest Vitest files

Vitest runs files in parallel but the tests inside a file in sequence, so
`test/install.test.ts` and `test/runLoop.test.ts` each set the duration of their
tier. Move their existing top-level `describe` blocks, unchanged, into ten files
along existing subject lines. No test body, assertion, timeout, worker setting or
product source changes.

Baseline measured at `6540505c48660433500a5291dcdc5c336443edba` (one run per tier,
tiers run one after the other, 12 CPUs, 64 GB, Vitest JSON reporter):

| Tier | Wall | Longest file | Next longest file |
| --- | --- | --- | --- |
| `test:system` | 234.0s | `install.test.ts` 233.0s, 96 tests | `hookSync.test.ts` 111.6s |
| `test:fast` | 119.5s | `runLoop.test.ts` 118.4s, 273 tests | `doctor.test.ts` 88.8s |

All 367 system tests and 1095 fast tests passed. After the split the next longest
file becomes the floor, so the most this issue can save is about 52% of the system
tier and 25% of the fast tier, before any added contention.

## Exact File List to be changed or deleted

- `test/install.test.ts`: deleted; every test moves to an `install.*` file below.
- `test/runLoop.test.ts`: deleted; every test moves to a `runLoop.*` file below.
- `vitest.config.ts`: in `exclude`, replace `test/install.test.ts` with
  `test/install.*.test.ts`. `runLoop.*` files are picked up by the existing include.
- `vitest.system.config.ts`: in `include`, make the same replacement.
- `test/support/yieldEventLoop.ts`: comment only. It names `install.test.ts` as the
  file that runs for over a minute; describe subprocess-heavy files generally.

## Exact file list to be created

Seconds are summed test durations from the baseline run, not predictions of
duration under the new parallelism. Line numbers refer to the baseline files.

| File | Blocks moved | Tests | Baseline |
| --- | --- | --- | --- |
| `test/install.terminalProfiles.test.ts` | Terminal profiles (67) | 5 | 21.1s |
| `test/install.footprint.test.ts` | two-mode footprint (235), idempotence (708) | 30 | 74.8s |
| `test/install.configuration.test.ts` | emitted config (733), opt-in product changes (801), preflight before effects (1016), reinstall (1057), top-level saved-settings test (1898) | 23 | 53.9s |
| `test/install.uninstall.test.ts` | deletion guard (877), uninstall (926), uninstall scope (1122) | 15 | 29.8s |
| `test/install.launchers.test.ts` | completion mailbox wiring (1218), generated git shim (1530), generated agent launchers (1725) | 23 | 53.2s |
| `test/runLoop.runner.test.ts` | bounded process runner (72), owner reminders and advisory diagnostics (290), runner waiting and initialization (608) | 52 | 20.3s |
| `test/runLoop.resources.test.ts` | vendor resource evidence and recovery (897) | 23 | 11.7s |
| `test/runLoop.delivery.test.ts` | durable delivery safety (1185), ready-driven delivery and stall watchdog (5191) | 70 | 33.0s |
| `test/runLoop.workflow.test.ts` | effectful run loop (1744), including nested plurality selection | 79 | 31.9s |
| `test/runLoop.verification.test.ts` | coordinator verification gates (4017), advisory verification ingestion (4303), materialized bound inputs (4406), coordinator-resolved change scope (4743), third revision closeout (4900) | 49 | 21.3s |

The install rows total 96 tests and the runLoop rows total 273.

Two support modules hold only helpers that more than one new file needs:

- `test/support/installFixture.ts`: `fixtures`, its `afterEach` cleanup, `product`,
  `installOnce`, `uninstallOnce`.
- `test/support/runLoopFixture.ts`: `roots`, its `afterEach` cleanup,
  `responseDigestFixture`, `gitShaFixture`, `actionIdFor`,
  `acceptedResponseFixture`, `publishedBallotBatchFixture`, `fixture`, `IDLE_PANE`,
  `safetyFixture`, `ownerViews`, `seedPendingPublication`, plus the unexported
  `MUSE_IDLE_PANE` and `grokBox` that `safetyFixture` uses.

## Reuse and Scope

- Move the helpers above verbatim, adding only `export` and corrected relative
  import paths. No options, wrappers or new behavior.
- Keep single-file helpers beside their tests:
  `expectCoordinationDeletionRefused` in `install.uninstall`, `shimEnv` in
  `install.launchers`, and `QUOTA_BASE`, `hoursFromBase`, `codexLimits` and
  `quotaFixture` in `runLoop.resources`.
- Both modules keep building on `test/support/workspaceFixture.ts` (`makeProduct`,
  `ensureBuilt`, `git`, `repoRoot`, `silence`, `writeDeclaration`), unchanged.
  They stay separate from it because it is also used by suites that need neither
  the install cleanup nor the run-loop state.
- Each test file is justified by the parallelism the issue asks for and by focused
  runs, such as `install.terminalProfiles.test.ts`, which the issue names. Each
  support module avoids copying a stateful fixture and its cleanup into five files.
- Registering `afterEach` on import is safe here: Vitest's default isolation, which
  neither config overrides, evaluates the module once per test file. Existing setup
  files already register hooks this way.
- Move explanatory comments with the block they describe, and give each file only
  the imports it uses.
- Out of scope: speeding up or splitting `hookSync`, `onboard`, `cli` or `doctor`;
  changing worker counts, pools, timeouts or `package.json` scripts; editing
  historical documents that mention the old file names.

## Tests

This moves existing tests, so it adds no new case: a test asserting the file layout
would only restate the Vitest configs. These checks establish the result.

1. **Inventory.** Before editing, save the baseline test names:

   ```sh
   pnpm exec vitest list --config vitest.system.config.ts --json=<tmp>/system-before.json
   pnpm exec vitest list --config vitest.config.ts --json=<tmp>/fast-before.json
   ```

   Repeat afterwards and compare the sorted `name` values per tier. They must be
   identical. Keep duplicates (`sort`, not `sort -u`): two install tests share one
   full name, so a unique comparison could hide a lost test. The listing was
   confirmed on the baseline files: 96 and 273 entries.
2. **Tier membership.** In those listings every `install.*` file appears only in the
   system tier and every `runLoop.*` file only in the fast tier.
3. **Focused run, fails before and passes after.** This finds no file at baseline:

   ```sh
   pnpm exec vitest run --config vitest.system.config.ts test/install.terminalProfiles.test.ts
   ```

   Install files need `--config vitest.system.config.ts`. The issue's shorter command
   uses the default config, which excludes them today and still will.
4. **Benchmark.** Run `pnpm test:system` and `pnpm test:fast` one after the other on
   an otherwise idle machine, and report wall time and the longest files against the
   table above. Timing is reported evidence, not an automated threshold.
5. **Mandatory check.** The commit hook runs `pnpm check:fast` (lint, typecheck, both
   tiers). The coordinator owns the final checks at the approved pin.

## Alternatives Rejected

- **`describe.concurrent` or `it.concurrent`:** these tests change `process.env`,
  stub built-in modules, use fake timers and make synchronous subprocess calls, so
  they would interfere within one worker and still block its event loop.
- **Vitest `--shard`:** it distributes whole files, so it cannot divide either one.
- **One file per `describe`:** 26 top-level units would mean more worker startup and
  imports, with no gain once each file is well below the 111.6s and 88.8s floors.
- **Dividing the "effectful run loop" block:** at 31.9s it is already far below the
  fast-tier floor, and dividing it would change test names and weaken the inventory
  check.
- **Copying helpers into each file:** fixture cleanup could then drift between copies.
- **Listing all five install files in both configs:** a future install file added to
  only one list would run in both tiers or neither. The glob avoids that.

## Risks and Mitigations

- **A test is lost or duplicated.** The before-and-after inventory catches both.
- **More concurrent Git and disk work slows other files or reaches the 15s test
  timeout.** The benchmark run exposes it. If a timeout appears, merge the smallest
  affected files rather than raising timeouts or changing worker settings.
- **Shared-resource collisions.** Install fixtures and the run-loop `fixture` use
  unique `mkdtempSync` directories, and environment stubs are local to a worker. The
  inspected `repoRoot` uses in both files are reads or the install root passed to
  `install`, a checkout that parallel system suites already share.
- **Concurrent rebuilds.** `ensureBuilt` has no lock, so several files starting with a
  stale `dist/` can each run `pnpm build`. This race already exists between current
  suites, but more install files widen it. Run `pnpm build` before the standalone
  benchmark. `check:fast` runs the fast tier first, where `doctor.test.ts` already
  refreshes `dist/`. Report any observed failure instead of adding a lock here.
- **Savings fall short of the ceiling.** The baseline is a single run and contention is
  unmeasured. Report the measured result, not the issue's illustrative 39%.
- **Conflicts with concurrent edits to the old files.** Keep blocks verbatim and in
  their original order so edits can be carried across mechanically.

## Conclusion

Replace two files with ten subject-based files and two support modules, and update
one glob in each Vitest config. All 369 tests keep their names and bodies. The change
is accepted when the inventories match, `check:fast` passes and the measured timings
are reported.
