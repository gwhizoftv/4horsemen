## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `5a6ff6e2c69f4ac306da3b874a7b77419aac7a16` | 4 | unknown | 3 | 4 | 4 | 4 | 76.25 | 20 | 96.25 | none |
| codex | `005abe42f26a5c4de413b51e31db7e74679151b3` | 4 | 4 | 3 | 4 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| claude | `e32af6e8ac6f5a61e5942d3583878b8b7a8e9dd5` | 4 | 3 | 3 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |

- selected-plan from codex: `08c4907ea2582a1acba30ed6a896ff60665c7af7`

### Common checks

I compared the three exported worktrees with the approved 22 product paths and the inventories captured before moving the tests. All three remove both original entries and put the same seven installer groups in system and eight run-loop groups in fast. The matching pattern at `vitest.system.config.ts:8` and `vitest.config.ts:10` prevents a second run of the installer cases in fast. Both setup hooks, the event-loop yield, worker defaults and e2e membership stay intact.

I checked the TypeScript declarations by suite name and body, including guards, table inputs and embedded scripts. All 80 installer and 159 run-loop declarations map to the planned files. They account for 96 and 273 cases in the macOS inventory, including both identically named trust cases. The three timeout arguments detailed below are the only differences in those declarations. All 49 helper statements match after accounting for exports, and each file imports the same bindings across pins.

Each implementation reuses two fixture modules for the 15 focused files. The tests still exercise real temporary Git repositories, installation failures, mailbox isolation and recovery. No pin adds a build lock, changes the scheduler, duplicates test bodies or expands product scope. The existing tier partition test checks exclusive ownership. Comparing the file lists also catches a file moving to the wrong tier.

This action lists no coordinator check results. Timing evidence comes from the implementation commit messages and my saved Codex reports. I did not rerun product suites for this review. Wall times are comparisons within a layout pair on one host. A pass under one load does not establish timing safety under another.

### Evidence by pin

- antigravity / Correctness / observed: test/support/installFixture.ts:15
  Finding: Each product must be cleaned up after environment restoration. The shared registry drains after each test and includes the second product at `test/install.uninstall.test.ts:231`, keeping the workspace-scope test isolated.
- antigravity / Coverage / unknown: requirement Tests step 4 matched full-tier measurements for this pin
  Resolve: The commit and supplied action give no timing report. Supply the prebuilt baseline and split system-then-fast runs with wall times, longest files and split groups, pass/skip/failure counts and any contention or repeats. Equivalent test bodies alone cannot establish the measured saving.
- antigravity / Regression / risk: test/runLoop.recovery.test.ts:392
  Finding: The 1,200-file Git fixture must complete within the existing 15-second budget alongside other workers. The same case took 15.79 seconds in the Codex repeat and still passed. Comparable contention could cause an intermittent timeout here. No failure at this pin was supplied.

- codex / Coverage / observed: repro pnpm test:system followed by pnpm test:fast after pnpm build on each layout, 367 and 1,095 passed on both repeats with zero skips or failures
  Finding: The matched runs cut system wall time from 189.11 to 96.12 seconds and fast from 131.66 to 89.18 seconds. The longest files shifted to hookSync and doctor. Clones and recovery were the longest split groups at about 52 and 72 seconds.
- codex / Test quality / observed: repro pnpm exec vitest run --config vitest.system.config.ts test/install.terminalProfiles.test.ts selected six cases and passed on retry
  Finding: The focused file exercises profile migration, safe template substitution and failure handling without collecting the other 90 installer cases. The separate delivery and partition runs passed 53 and 66 cases respectively.
- codex / Regression / observed: test/install.terminalProfiles.test.ts:53
  Finding: Repeated installs must tolerate concurrent Git work. Under heavy load this case timed out in both layouts. The first system run had one timeout before the split and eleven after it, including three in unchanged onboarding tests. Load varied, so the split's contribution is uncertain. On the passing repeats this case rose from 10.55 to 13.40 seconds against a 15-second limit.

- claude / Correctness / observed: test/support/runLoopFixture.ts:12
  Finding: Parallel workers must keep receipts and cleanup separate. The fixture puts each mailbox inside a fresh temporary workspace and drains the registered roots after every case, including those created directly by runner and recovery tests.
- claude / Coverage / observed: test/runLoop.recovery.test.ts:409
  Finding: The plan requires existing timeouts to remain intact. This case and the cases at `test/install.terminalProfiles.test.ts:75` and `test/install.mailbox.test.ts:218` now allow 30 seconds. A 20-second run can escape the former 15-second limit. The author reports up to 16.7 seconds for recovery, which explains the extra margin.
- claude / Coverage / observed: requirement Tests step 4 matched measurements and longest split groups
  Finding: The commit reports passing system runs of 198.1 and 106.8 seconds and fast runs of 111.5 and 101.0 seconds. It says the system timings predate both installer timeout edits and omits the slowest installer and run-loop group times. That leaves the final layout only partly measured.
- claude / Regression / risk: vitest.config.ts:5
  Finding: Parallel discovery must leave enough time for other fast suites. The commit reports doctor growing from 76.2 to 100.2 seconds and prepareAgentBranch from 42.7 to 80.0 seconds. That contention could erase the fast-tier gain on a busy host. The first uncached pair already tied at 110.3 seconds.
