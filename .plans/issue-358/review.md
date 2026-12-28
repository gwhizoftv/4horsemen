# Plan Review — Issue #358

Reviewed peer plan:
- `codex`: `62a00fd7921a77c7a3a58bba8e0f32dce35bed2c` (`.plans/issue-358/plan.md`)

Own bound plan for reference:
- `antigravity`: `21f3f8f16cfcb7f6b5f409ff31b21af716ebf479` (`.plans/issue-358/plan.md`)

## Findings

No blocking findings in `codex`'s plan (`62a00fd7921a77c7a3a58bba8e0f32dce35bed2c`).

Evaluation against issue #358 and workflow discipline:
- **Scope and preservation of existing mechanisms**: Changes stay strictly within `src/runLoop.ts` and `test/runLoop.verification.test.ts` with no deletions and no new files. All existing guards, consensus/finalization validation, frozen-range classification, check amendments, policy digest calculation, `finalRetry` authorization checks, `[ACTION]` logging on correction only, `replacementFinalization` ancestry checks, and publication behavior are preserved verbatim.
- **Pure decision extraction**: Extracting a synchronous, side-effect-free `decideFinalizationChecks` alongside existing helpers in `src/runLoop.ts`, paired with a shared pure helper for skipped-comparison precedence (`modified` over issue-added checks) and explicit handling of missing baseline, `waiting`, `passed`, shared failure, first-time rejection (with `unmatchedFailures`), and repeat matching on `(agent, actionId, finalSha, policyDigest)`, matches every branch of `verifyFinalizationChecks` lines 3622–3664.
- **Reuse of existing code and test fixtures**: Reuses `FinalCheckObservation`, `FinalCheckCorrection`, `waitingObservation`, `unmatchedFailures`, `report`, `diff`, `failureDiagnostics`, `finalGate`, `effectiveCheckDigest`, `replaceCursor`, `setPaused`, `writeCursorsState`, `setOwnerPause`, and `renderIssueReport` without introducing new files, dependencies, or production injection points.
- **Focused tests and Git-process reduction**: Covers every Git-free case in Issue #358 (including negative boundaries such as modified baseline, unequal result counts, null signatures, and modified-plus-added precedence) directly in memory, shortens the existing 5-round integration test to the requested 3-round story without the 30-second override, and moves the unknown-SHA and older-signal resume checks into a seeded 2-round real-repository test that still exercises real commits, mirror reachability, `replacementFinalization` ancestry, and `runTick` cursor/retry handling. Scoping `vi.spyOn` on `runVerification` (restored on cleanup) in just those two tests eliminates synthetic worktree churn while adjacent tests in `test/runLoop.verification.test.ts` retain full real-worktree runner coverage.
- **Verification and measurement plan**: Names real repository commands (`vitest`, `pnpm typecheck`), includes an isolated `GIT_TRACE2_EVENT` count of distinct Git processes for the shortened story compared with 286, and relies on coordinator-owned untraced `pnpm check` runs for loaded `< 10s` verification.

## Conclusion

Approve `codex` plan `62a00fd7921a77c7a3a58bba8e0f32dce35bed2c` with no required changes. It is mechanically complete, strictly scoped to Issue #358, reuses existing code and fixtures without new files, preserves coordinator behavior and messages, and achieves substantial Git-process savings while keeping real-commit ancestry and publication coverage intact.
