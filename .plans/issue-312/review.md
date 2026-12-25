# Issue 312 plan review

## Findings

### Claude — `d488cecdaeeb422aaadaefea488d1944f322b159`

**File lists, timing table, alternatives and risks.** The coordinator must authorize only the 17 intended paths. Its `extractApprovedPaths` function reads backticked tokens outside the file lists as well. I obtained 25 entries, including `dist/`, four bare test filenames and three JavaScript expressions. Under the directory matching rule in `src/evidence.ts`, a change anywhere under `dist/` would pass the plan's path check even though the split requires no generated files. Keep incidental examples in plain text or in Reuse and Scope, then compare the extracted set with the two lists.

The ten test files follow whole suite boundaries. The two helpers retain the fixture registries and cleanup, and the event-loop edit is limited to a stale comment. The duplicate-preserving inventory, focused Terminal run and full-tier timing comparison cover the proposed change without extra infrastructure. Keeping the 79 effectful cases together is reasonable given the reported baseline timing.

### Antigravity — `01a648bc0fafc03c07d89f5f8d975429a716a4b5`

**File lists, tests and alternatives.** The extracted scope must match the declared test-only work. I obtained 50 entries for 21 intended paths. In particular, the discussion of helper dependencies admits `src/install.ts` and `src/state.ts`, and the validation instructions admit `vitest.e2e.config.ts`. An implementation changing installer behavior or e2e routing could therefore pass the path check. Remove backticks around incidental path-like tokens outside Reuse and Scope and verify exact equality with the revised lists.

**Shared rebuild lock and four lock tests.** Changing synchronization across unrelated suites requires an issue requirement or a demonstrated failure. The reported serial timings show no failed rebuild. The proposed timeout makes an unrelated doctor or vendor test fail on a stale build when a live owner takes longer than the wait limit. It also introduces PID recovery and test-only options into a shared fixture. Retain the existing `ensureBuilt` lifecycle, prebuild before timing, and omit the lock and its tests unless a reproducible failure establishes the need.

**Migration parity checks.** The split must preserve each distinct case, its full name and its parameters. Counts and tier ownership alone can still pass if the missing-install-root row at `test/install.test.ts:384` is replaced by another missing-trust-module row. Compare sorted full names with duplicates before and after, keep the outer describe names on split groups and compare declarations including the two identically titled Claude trust rows at line 428. The existing partition test and focused file selection can verify routing.

The six installer and seven run-loop groups each have a coherent focus. Two suite-specific helpers are justified for isolated cleanup. Preserve registration of the extra product at installer line 1181 and both extra roots at run-loop lines 88 and 5196 when extracting the per-file harnesses.

### Codex — `2439a1c199b13499bc2fae9442ee927cb64d4e60`

No blocking finding. The parser returned exactly the 21 listed paths. The seven installer and eight run-loop groups isolate separately selectable behaviors, and the two shared helpers reuse the existing cleanup, temporary workspaces and scripted delivery fixtures. The inventory and two focused runs exercise both tiers. More files may add worker startup cost, so report family timings separately from whole-tier timings and leave any unmeasured suite-wide improvement open.

## Conclusion

All three mappings cover the 80 installer and 159 run-loop declarations exactly once, accounting for 96 and 273 collected macOS cases. All preserve file-level parallelism and sequential execution within each file. Codex is ready as written. Claude needs a narrower extracted file map. Antigravity also needs to remove the speculative lock and strengthen parity validation. The timing figures in the peer plans are author-reported baselines. This review checked the mappings, fixture usage and extracted paths without running product suites.
