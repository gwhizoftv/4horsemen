# Issue 389 — Verify the selected revision during review

## Exact File List to be changed or deleted

- `src/runLoop.ts` — schedule verification after review delivery, publish evidence, share final policy resolution, and enforce the result at acceptance and consensus persistence.
- `src/state.ts` — validate and persist optional selected verification state in the issue cursors.
- `src/machine.ts` — join verification and ballot outcomes before consensus, including revision-limit closeout.
- `src/ownerControls.ts` — allow a verification-only retry for a matching failed capped pin. Preserve sealed ballots and ordinary capped retry restrictions.
- `src/steps.ts` — carry the coordinator evidence location and applicable prior failure on InternalOrder.
- `src/action.ts` — render instructions and evidence for reviewers and the reviser.
- `test/runLoop.verification.test.ts` — exercise scheduling, failure reporting, rechecking and final receipt reuse.
- `test/machine.test.ts` — exercise the consensus barrier and failure routing.

No deletions.

## Exact file list to be created

None in the repository. The coordinator produces a runtime JSON result beside exported inputs under the issue inputs directory, scoped by round and pin. This lets an already delivered review see completion without changing its action digest.

## Reuse and Scope

The comparison selects an author and implementation. The first R6.revise submission pins the actual selected product for review, including changes requested in comparison. R6.ballot is the concurrent code review of that pin. R6.final-review already depends on persisted consensus through finalAuthority and nextFinalReview. Waiting until that step to start would allow unchecked consensus. Carry the same result into the first independent final review without repeating the suite. Keep R4 candidate policy, comparison, follow-ups, reviewer selection, skip rules and solo/reviewed workflows intact.

1. Use acceptedAt and the same current revision input as buildOrder for R6.ballot. Bind the state to issue session, baseline, round, product SHA and effective policy digest. Store pending, passed or failed with CheckResult entries and bounded failure detail. Treat absent or mismatched evidence as pending for a new decision. Keep old cursor files readable. Scope the gate to consensus reviews in either hook mode.
2. Factor the existing final gate selection into a shared calculation using rangeChanges from start.baselineSha, selectVerification with the finalization profile and start.checks, authorized amendments via amendedChecks and effectiveCheckDigest. Use the configured full product suite (pnpm check here), preserving documentation and evidence classifications. Record an explicit no-check outcome for a legitimately empty selection. Never infer full coverage from a green candidate subset.
3. In CoordinatorRunLoop.runTick, let the normal preparation and delivery of ballot actions finish first. Before processing their completions, run the shared full selection once through runGateVerification on the immutable revision in its own mirror worktree. External agents can review while the coordinator awaits the runner. Keep the tick's existing ownership checks and runner locks. Use candidate-phase measurement with a distinct selected-review journal event and the final policy digest. Do not require a second worker or hold a cursor mutation lock during commands. Defer acceptance while waiting for a live runner and retry through its existing join path. Recover pending work on restart through the same receipt lookup. Persist terminal results under the cursor revision check and reconstruct missing exports from them without executing per voter or poll.
4. Publish a coordinator-owned atomic JSON snapshot, initially pending, with issue, round, productPin, policy digest, status and ordered command names, argv, exit codes, receipt IDs and log paths where available. Include the failing excerpt and log location. Use containedPath and existing safe writes. Give each voter the location up front and require reading the terminal result before submitting, evaluating failures and requesting corrections without running suites. Reissue premature approvals on failure with the details before the cap. At the cap retain votes for the verification-only retry. Include failure evidence directly in the next R6.revise action alongside the sealed ballot requirements. Give the independent reviewer the result for its exact target.
5. In decide, after ordinary ballot collection and publication, require a matching pass before either derive-consensus branch. Recheck under the persistence guard in applyDerivedConsensus against the actual consensusPin. Failure forces the existing next R6.revise round even if votes approve. Preserve escalation handling. At the revision limit use existing owner escalation with retry or abandon, never automatic closeout on failure. Exclude this failure from automatic terminal-question retirement. Explicit retry preserves the sealed batch, bypasses ballot reset, invalidates failed state and republishes pending evidence. A changed revision gets its own gate. Preserve already committed consensus on recovery and require fresh proof for any new target.
6. For a changed R6.final-fix product, apply the same full selection before accepting the fix, including the last allowed fix and skipped review paths. Use the existing rejected observation and reissue mechanism with command and log on failure. Supply the successful results to the next reviewer. An unchanged rejected-finding pin retains its matching pass. Leave finalization's independent runGateVerification call and explicit fresh retry intact.

## Tests

Run `pnpm exec vitest run test/runLoop.verification.test.ts test/machine.test.ts` during implementation.

- In test/runLoop.verification.test.ts extend “shares one execution across equivalent pins and finalization runs only what no receipt covers” using gateFixture and its existing real history for Git tree identity. Exercise a full command absent from candidate coverage at review, verify one execution and the same receipt across evidence cleanup, then show changed relevant inputs require execution.
- In that file use fixture, plainHistory and an injected processRunner for one failure then a corrected pin. Assert actions are delivered before execution, pending evidence is visible, failure survives reload with the command and log for both roles, and the new pin runs and passes. Check a failing final fix is reissued before acceptance. No agent clones or timed polling.
- In test/machine.test.ts extend existing R6.ballot fixtures with matching passes for successful paths. Check missing or stale evidence waits, failure routes to revision, and a failed capped ballot cannot derive consensus even with unanimous approval. Exercise the capped owner retry in test/runLoop.verification.test.ts and assert the sealed batch survives. Retain existing successful closeout and independent review assertions.

## Alternatives Rejected

Expanding every candidate gate would spend full-suite time on losing implementations. Starting at finalization misses the correction window. Moving the independent reviewer ahead of consensus would break its authority and follow-up dependencies. A second cache keyed by SHA would miss evidence cleanup and overlook environmental changes.

## Risks and Mitigations

A synchronous process runner can delay coordinator polling. Deliver reviews first and let agents work independently. Check authority after execution before recording results. Never rewrite an issued action or accept a stale completion for another pin. Keep failure evidence diagnostic only. For finalization rely on runVerification and readReceipt to validate successful cacheable commands against policy, declared environment, probes, dependencies and input identity. Only configured tree-excluding-evidence rules permit cleanup reuse. Missing, invalid or noncacheable results require execution. Interrupted runs without receipts may need to run again.

## Conclusion

The selected revision must pass the configured full gate and satisfy review before consensus. Later product fixes must pass before acceptance. Finalization independently validates reusable receipts against the final tree.
