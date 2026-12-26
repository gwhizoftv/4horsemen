## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `085a8dd0d2797b9bfdb41db595cbdb1c6fd5f6f2` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| claude | `c6ae30e174256216f7e8af72ad54b7c183d4b1ae` | 3 | 3 | 3 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| antigravity | `2d3a727e5e1379a69cb2509f314e40fc8e9dc9ad` | 3 | 2 | 3 | 3 | 3 | 4 | 71.25 | 0 | 71.25 | none |

- selected-plan from codex: `5c74c2f6f6ca6c6eb65a218fcd32806073286521`

All three implementations change the same 27 approved product paths. Each adds only the requested audit, extends existing tests and uses the shared fixture modules. None changes production scheduling, installation logic, test partitioning, dependencies or time limits. All three put the instruction in the root guidance, shipped protocol and four build actions.

Each audit reports the same breakdown for the 220 full products at baseline. After migration, 50 use real origins, 152 use local Git and 18 use directories. All three preserve the actual push, independent clone, clean reinstall, missing-baseline fetch and offline fallback paths. The differences below concern the evidence for those savings, fixture cleanup and what the tests would detect.

The action lists no coordinator check results or check proposals. These ratings use the bound source, the audits and focused checks of the assertions described below. I checked assertion inputs in memory and did not run the product suites.

### Codex

- codex / Correctness / observed: test/prepareAgentBranch.test.ts:645
  Finding: The offline fallback must still try the unavailable origin. The test prepares the issue branch with both commits present, removes the configured remote, then checks the local base, log and cleanup. The separate missing-baseline test at line 173 still calls the reachable factory.
- codex / Coverage / observed: docs/issue-313-fixture-audit.md:29
  Finding: The count must include child processes that clear tracing. The audit adds eight bootstrap clones and the wipe mirror and linked checkout from source. Its 988 to 748 repository total keeps the 83 linked worktree additions separate. Line 39 also distinguishes the 16 installer warnings from the other failed fetches.
- codex / Regression / observed: test/support/workspaceFixture.ts:100
  Finding: Setup must release its first root if the second allocation fails. The outer cleanup guard owns the workspace before runtime creation. Teardown also attempts runtime removal if workspace removal throws.
- codex / Simplicity / observed: test/vendor.test.ts:14
  Finding: The existing installer should own the common setup. Both vendor cases reuse `installOnce` and its cleanup registry, retaining a published product for the human checkout and a local tracking tip for the ownership refusal.
- codex / Test quality / observed: test/agentLanguage.test.ts:249
  Finding: The root rule must be checked independently of any managed protocol overlay. I counted the normalized instruction with the bound template between `AGENTS_PROTOCOL_MARKERS` in memory. The raw working file counted two with both copies present and one after removing the root rule. The assertion therefore rejects the first layout and accepts the missing rule in the second. The existing prose check at line 378 strips the overlay first.

### Claude

- claude / Correctness / observed: test/verify-config.test.ts:471
  Finding: The outgoing comparison needs a stable base through later commits. The helper seeds the tracking tip before the documentation commit and leaves the index and working tree distinct, so the test still exercises actual push ranges without a setup fetch.
- claude / Correctness / observed: docs/issue-313-fixture-audit.md:116
  Finding: Physical totals must include setup that clears Git environment variables. In `test/wipeIssue.test.ts:52` the helper removes Trace2 along with the other Git variables. Lines 612 and 616 create another bare mirror and a linked checkout. The wipe row reports nine bare clones and zero linked checkouts. The actual counts are ten and one. The eight script clones explicitly excluded at audit line 48 also belong in the physical totals. These omissions affect both sides equally.
- claude / Coverage / observed: test/doctor.test.ts:144
  Finding: The approved healthy-install case requires checking that the product tracking tip equals its initial commit. This case checks only the doctor report. A different resolvable commit in the tracking ref would not be compared with HEAD.
- claude / Coverage / observed: docs/issue-313-fixture-audit.md:60
  Finding: Migration acceptance requires comparing installer warnings by case, including discarded log messages. The audit compares transfer arguments and exit codes and infers warnings from the 33 failed onboarding and CLI fetches. The fetch at `src/prepareAgentBranch.ts:45` runs without the branch argument and bypasses the warning at `src/setupWorkspace.ts:464`. Counting both paths together cannot establish which installs logged that warning.
- claude / Regression / risk: test/workspace.test.ts:257
  Finding: Every constructed fixture must be registered before the next fallible allocation. If creating the second same-name worktree throws, the first worktree and its runtime never enter the teardown list. The same window exists between the two directory allocations at `test/support/workspaceFixture.ts:108`.
- claude / Test quality / observed: test/install.setup.test.ts:228
  Finding: Rejecting invalid agents must leave the new origin-free workspace unchanged except for the supplied declaration. Applying the filtered expectation to `declare.json`, `myserver` and an unexpected `myserver-origin.git` accepts all three. An early bare-origin write would pass.
- claude / Test quality / observed: test/agentLanguage.test.ts:254
  Finding: Owner guidance needs its own assertion. With the same in-memory managed block, removing the block before counting yields one with the owner instruction present and zero without it. This catches a missing owner rule.
- claude / Simplicity / observed: test/support/installFixture.ts:29
  Finding: Each fixture level shares the existing cleanup list. Registering local products before configuring the URL or tracking ref also covers failures during those Git calls.

### Antigravity

- antigravity / Correctness / observed: test/doctor.test.ts:329
  Finding: Malformed configuration must still reach the startup compatibility diagnosis. The directory-only case supplies the project explicitly, passes a null home and checks both the exit code and the finding class. The healthy install at line 145 also verifies the fully qualified tracking ref against HEAD.
- antigravity / Correctness / observed: docs/issue-313-fixture-audit.md:47
  Finding: Count expanded rows and repeated setups. The three profiles at `test/runLoop.verification.test.ts:164` each call the gate helper. Together with five diagnostic rows and three individual calls they leave eleven gate setups after migration, twelve before. The table reports nine and ten. The advisory cases also initialize four worktrees, including both rows at line 407.
- antigravity / Correctness / observed: docs/issue-313-fixture-audit.md:158
  Finding: Physical setup must follow the executed helper. The stub at `test/runLoop.inputs.test.ts:325` initializes the target twice during replacement and creates no bare mirror or linked checkout. The inventory assigns it a seed, mirror and linked worktrees. The finalization row at line 154 also counts two initializations where `test/finalization.test.ts:36`, 47, 55 and 58 create four.
- antigravity / Coverage / observed: docs/issue-313-fixture-audit.md:144
  Finding: The inventory must identify every creating case and show retained resources as well as savings. The remaining direct CLI cases are grouped by topic without titles or multiplicities. Lines 150–162 also group whole suites. The savings at lines 55–58 leave no per-file or overall retained clone and linked-worktree counts to reconcile against.
- antigravity / Regression / risk: test/workspace.test.ts:257
  Finding: Every constructed fixture must be registered before the next fallible allocation. If the second same-name worktree fails to initialize, the first workspace and runtime escape cleanup. The two allocations at `test/support/workspaceFixture.ts:111` also precede the cleanup guard.
- antigravity / Test quality / observed: test/install.setup.test.ts:227
  Finding: The invalid-agent case must detect newly created origins. Its filtered expectation accepts `declare.json`, `myserver` and an unexpected `myserver-origin.git` together. Creating that repository before rejection would pass.
- antigravity / Test quality / observed: test/agentLanguage.test.ts:250
  Finding: The owner rule must be independent of the managed protocol. The same in-memory overlay check counted two occurrences with the root instruction and one without it. The raw-file assertion can therefore accept guidance supplied only by the overlay.
- antigravity / Simplicity / observed: test/support/workspaceFixture.ts:175
  Finding: The common fresh-product path should avoid redundant Git processes. When origin is absent, `seedTrackingRef` queries it and then `configureLocalOrigin` at line 158 queries it again before adding it. The extra lookup runs for each freshly seeded product. The optional target and branch also have no callers overriding their defaults in this migration.
- antigravity / Coverage / observed: docs/issue-313-fixture-audit.md:166
  Finding: The transport check needs to distinguish real synchronization from silent fallback. The audit reports per-case logger observations across twelve installer suites, identifies all six pre-existing warning cases and records the successful fast-forwards separately.
