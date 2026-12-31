# Issue 389 — Verify selected revisions before consensus

Revision of `b52ac598311abf1fd28703856e7b4df1db5bc9ea` for protocol version 1.

## Exact File List to be changed or deleted

- `src/cli.ts` freezes the feature for new consensus issues.
- `src/state.ts` validates the optional start flag and typed review results and provides the shared lookup.
- `src/runLoop.ts` handles selection, scheduling, result publication, recovery, delivery checks, failure routing and the consensus persistence guard.
- `src/machine.ts` joins published ballots with the matching verification outcome.
- `src/steps.ts` adds the evidence reference and previous failure summary to InternalOrder.
- `src/action.ts` renders those fields and reviewer instructions.
- `src/verificationRunner.ts` supports review runs and records missing executables.
- `src/verificationLog.ts` validates the review phase and rejects forged hook measurements.
- `src/issueReport.ts` displays the current shared review failure and recovery instructions.
- `test/cli.test.ts` verifies the settings saved by startIssue for each profile.
- `test/issueReport.test.ts` covers the shared failure report from persisted state.
- `docs/coord-driver.md` documents timing, correction, resume, upgrade and cache configuration.
- `test/runLoop.verification.test.ts`, `test/machine.test.ts`, `test/action.test.ts`, `test/runLoop.decisions.test.ts`, `test/runLoop.workflow.test.ts` and `test/integration.test.ts` cover the boundaries below. Change existing fixtures only where needed.

No deletions.

## Exact file list to be created

No new repository files or dependencies. One runtime JSON projection per review target under paths.issueInputsRoot lets reviewers read a result that settles after delivery without replacing action.md or changing its digest.

## Reuse and Scope

### 1. Authority and compatibility

In startIssue freeze reviewVerification true for new consensus issues in either verification mode. Keep it optional without a read-time default in startStateSchema. Absent means the original sequence throughout, including an upgraded issue already at the last ballot. Finalization still checks it. Leave solo, reviewed, competing R4 candidate checks and existing candidate results unchanged.

Add optional typed records to cursorsStateSchema, scoped to the frozen issue session and baseline, keyed by productPin and effective policyDigest. Bind the current selection to the exact revision submission and round or final review target. Store explicit pending, passed, failed or baseline-failed status, ordered CheckResult entries and bounded diagnostics. Replace the whole record on settlement so a subsequent pass clears errors. Use acceptedAt and the same revision as buildOrder, or nextFinalReview's target for independent review. A missing, superseded or mismatched binding never authorizes consensus. A matching pass can serve the same pin again, including after an unchanged fix. A failed attempt is terminal for that review, never proof for a replacement submission.

### 2. One policy calculation

Extract the read-only proposal resolution from prepareCheckAmendment. Use the selected implementation winner for R4 and the authorized product author for later work. Include the validated incoming submission's proposal when checking before acceptance, in the same order it would be appended to accepted. Preserve mirror.isAncestor filtering against the target, latest proposal per sorted entry-point set, existing additions, recordCheckAddition and deduplication by ID. Respect already recorded amendments for the authorized pin. Keep amendment persistence and final cleanup validation at R7.

Share selectVerification over rangeChanges from start.baselineSha to the checked tree with the finalization profile and start.checks, amendedChecks and effectiveCheckDigest. This runs the configured full product suite (here pnpm run check), preserves the documentation profile and records legitimate empty selections explicitly. Use the same policy calculation for the review pin and final cleanup, resolving proposals against the authorized pre-cleanup pin at R7. Candidate success alone cannot establish this result.

### 3. Concurrent review and evidence

Before preparing R6.ballot orders, resolve and bind the selected revision and atomically publish pending evidence or project an existing matching result. Use containedPath, validated SHA and digest components and atomicWriteJson under the issue inputs root. Include issue, session, round, productPin, policyDigest, status, command, exitCode, receiptId, logPath, failure, excerpt and ordered per-command results with argv. Use null for unavailable values. Treat the file as a projection only. Recover missing exports from cursor state before delivery or after restart. Give current voters the stable path in their original order and instruct them to evaluate the terminal result and request corrections before submitting, without running the suite themselves. Include prior failure details and the path in the next R6.revise order. Keep independent review evidence free of voter identities, prior opinions and comparison material.

In CoordinatorRunLoop.runTick continue normal preparation, maybeLifecycleNudge and response processing. After the decision loop, await runGateVerification inside the tick for a pending ordinary ballot only once all outstanding orders exist and each nudge or both recipient has actually been sent its current action. Check lifecycle delivery for the matching action ID and digest. A deferred ready receipt or unsent order delays the check. Pull-only and terminal-free delivery require published orders alone. Already submitted voters need no delivery. External agents review concurrently while the tick awaits the runner. Do not launch during observe-only, pause, hold, abandonment, completion or an open owner question. Do not launch ballot checks after consensus. Preserve the existing authority checkpoints, lock order and cursor revision checks. A waiting runner leaves pending work for the next tick. On interruption or state conflict re-read the live binding and resume through existing receipt locks. Commit results with mutate before exporting them, and never publish a stale completion over a replacement.

### 4. Join and repair

Accept and publish valid ballots as cast. In decide, once the batch is published, wait for the bound result before ordinary revision or consensus. Preserve escalation priority. A product failure below maxRevisionRounds advances once to the next R6.revise with diagnostics even on unanimous approval. Do not reissue votes or modify sealed batches. A pass follows existing vote rules. Guard both consensus algorithms including capped closeout, and recheck the actual consensusPin and binding under the persistence guard in applyDerivedConsensus. Retain published consensus on roster replay without launching redundant work.

After verifyCandidateChecks and before accepting the last allowed R6.revise or any R6.final-fix, verify the incoming product with the same full policy. On product failure return a rejected observation with command, excerpt and log for normal reissue to the author in the same round. Preserve the completion on waiting or owner pause. Bind success to the accepted pin and reuse it at the capped ballot or independent review. This covers the last fix, a skipped next review and unchanged rejected findings. No fourth revision or new owner question is needed.

R6.final-review depends on existing consensus. Supply the matching pass to its first and subsequent orders. If a target lacks one, publish pending evidence and run the same gate after review delivery, separately from the post-consensus ban on ballot work. Hold acceptance until settlement. On product failure give the reviewer diagnostics and require a blocking finding through the existing review validation and reissue path so nextFinalReview owes a fix. Preserve the existing skip mechanism, but require a pass before entering R7 on any such outstanding target, even on skip. If no reviewer can supply a finding, pause with diagnostics for owner intervention rather than silently authorizing finalization. Normal accepted pins already passed at ballot or fix acceptance.

### 5. Failures and final receipts

Extend RunVerificationInput and runGateVerification with phase review and verificationMeasurementSchema accordingly. Reject review claims in createVerificationIngestor alongside other coordinator-only phases. Extend the finalization ENOENT handling to review for a missing command in an existing worktree, recording exit 127 and its log without emitting a final-check event.

Reuse skippedBaselineReason and extract the eligible frozen baseline diagnostic and signature comparison from verifyFinalizationChecks and decideFinalizationChecks. Run only through the failing command with the same environment and baseline execution semantics. A matching failure persists baseline-failed with the command, target and baseline SHAs, both bounded excerpts and both log paths before pausing via setPaused without using a round. Keep the current target binding for an unaccepted capped revision or final fix using its action ID and submission SHA as well as its product pin and policy. This lets the owner diagnose a pause after a restart even when no accepted submission yet identifies the target.

In renderIssueReport look up the current bound review record independently of finalRetry. For baseline-failed, reuse the shared-failure wording of finalRetryMessage, labeling the product as the review target. Show the command, both SHAs, excerpts and log paths, then direct the owner to repair the shared failure and run the exact command generated by issueCommand("resume", start.issue, start.coordRoot) while paused. After resume show pending verification until the record resets. Omit historical failures for superseded bindings and preserve existing final retry reporting. On coord resume reset that attempt to pending and recheck the same target. An unresolved diagnostic waits. A distinct product failure follows section 4. Diagnostic retries cannot confer success.

Keep verifyFinalizationChecks and its fresh retry independent. runVerification and readReceipt validate successful declared cache entries against command, policy, tree identity, dependencies, probes and declared environment. Document an explicit cache declaration using tree-excluding-evidence for cleanup reuse. Changed relevant inputs, missing or invalid receipts and uncached checks require execution. Failed runs create no success receipt. A saved review status alone cannot skip R7.

## Tests

- In test/runLoop.verification.test.ts extend the existing equivalent-pin gateFixture case with one applicable proposal and a review run. Confirm the same effective policy and successful receipt survive evidence cleanup. Keep real history for tree identity and rely on existing runner invalidation tests for the broader matrix.
- In that file use plainHistory, fixture and an injected processRunner to exercise one deferred nudge followed by delivery, pending JSON before execution, failure visible to both roles and a corrected pin passing. Verify a later tick or independent review reuses the pass. Exercise missing-target recovery and a waiting result without duplicate work. Cover capped revision and final-fix rejection with the same fixture, correcting the capped pin in place. Use a matching baseline failure and resume to verify stale diagnostics disappear. Exercise ENOENT and extend the existing hook ingestion case with a forged review measurement.
- In test/machine.test.ts use consensusResponses and consensusBatch with published ballots to check missing or stale evidence waits, failure forces revision, escalation survives, and only a matching pass enables ordinary or capped consensus. Keep existing independent review fixtures for terminal and skipped fix transitions.
- In test/action.test.ts extend results rendering for the stable path, author failure details and independent reviewer isolation. In test/runLoop.decisions.test.ts check agreedFixture compatibility without the flag. In test/runLoop.workflow.test.ts exercise the open owner question with checks configured and assert no launch. Preserve legacy last-round progress.
- In test/cli.test.ts extend “freezes the final reviewer preference at start” using its existing begin calls and readStartState to assert reviewVerification is true for consensus and absent for solo. Assert absence for reviewed in the existing runCli start case with that profile. No additional starts are needed.
- In test/issueReport.test.ts add one renderIssueReport case using start, initialCursors and cursorsStateSchema with a persisted current baseline-failed review, manual pause and no finalRetry. Assert the command, both distinct excerpts and log paths, target and baseline pins and the issue-specific coord resume command. Switch the binding to a new target and verify the old recovery message disappears.
- In test/integration.test.ts explicitly enable reviewVerification in the consensus initializeOperationalState fixture. Retain the existing real workflow and assert the checkArgv count for each distinct selected revision plus uncached finalization. Avoid extra clones or rounds. Each scenario uses one event per transition, repeating only for delivery, correction, recovery or reuse.

During implementation run each changed file in full using the applicable commands below.

```sh
pnpm exec vitest run test/cli.test.ts test/issueReport.test.ts test/runLoop.verification.test.ts test/machine.test.ts test/action.test.ts test/runLoop.decisions.test.ts test/runLoop.workflow.test.ts
pnpm exec vitest run --config vitest.e2e.config.ts test/integration.test.ts
pnpm lint
pnpm typecheck
```

## Alternatives Rejected

A detached task can change stateRevision during terminal delivery and leave an uncertain reservation. Awaiting after delivery preserves overlap without that race. Waiting until independent review misses pre-consensus correction. Reissuing accepted votes conflicts with sealed batches. Retrying an immutable failing pin at the cap leaves no repair path.

## Risks and Mitigations

Polling waits during verification. Check delivery first and retain the existing authority fence even if an interrupted uncached run must repeat. The capped revision and final fixes trade overlap for repairability because a later ballot cannot safely reopen an accepted terminal submission. Keep review results separate from candidate data and final receipts. Publish evidence atomically and recover from cursor state after a crash.

## Conclusion

Ordinary selected revisions receive concurrent verification and review. Consensus requires a matching pass. Terminal submissions stay repairable, and finalization independently validates receipt reuse.

## Review Dispositions

Original ballot IDs refer to batch `fa0cc9891438d60c27859e82e708c6ce6b54d764`.

Claude review `dc4371988b7b88b8dea9e8d32c1cae6254474b20` and Antigravity review `db2ec7ef5f66cf3e6e52b834f8a1507578ddd94b` are incorporated as follows.

- X1, [ballot:claude#1] [ballot:codex#1] — section 4 and capped repair test replace retry-only escalation.
- X2, [ballot:claude#2] [ballot:codex#5] — section 5 and shared baseline resume test.
- X3 and Antigravity finding 3, [ballot:claude#3] [ballot:codex#6] — section 5 and launch and ingestion tests.
- X4 and Antigravity finding 4, [ballot:claude#4] [ballot:codex#3] — sections 3–4 preserve votes and route failure once.
- X5 and Antigravity finding 1, [ballot:claude#7] [ballot:codex#7] — expanded file map, driver documentation and fixture coverage.
- Antigravity finding 2, [ballot:claude#6] [ballot:codex#2] — section 3 and deferred delivery test. Retain conflict fencing because concurrent state changes can revoke authorization.
- Antigravity finding 5, [ballot:antigravity#2] [ballot:claude#5] [ballot:codex#4] — section 2 and proposal receipt test.
- [ballot:antigravity#1] — section 3 and evidence rendering tests.
- [ballot:antigravity#3] — section 1 and recovery test separate typed status from candidate results.
- [ballot:antigravity#4] [ballot:claude#8] — sections 1, 3 and 4 and legacy, owner-question and independent target tests.

Codex review `bed9056717ac902413b855a5bce8d41a267c762c` addressed peer plans. Its overlap concern is incorporated for ordinary ballots in section 3. C1 and A3 inform live evidence delivery, but reopening early votes is rejected under the sealed batch boundary in section 4. C2's capped overlap and delaying nonterminal fix checks are rejected because a capped failure needs same-round repair and a skip can remove the next review. A1 and A2 are covered by pre-acceptance fix checks and a single corrective route in section 4.

Verification round 1, batch `34272ddbfc28294cb83a715f73e576a84b921d64`.

- [verification-1:antigravity#1] [verification-1:claude#1] — incorporated in the file map and CLI profile assertions. The integration fixture supplies its own start state and checks execution counts only.
- [verification-1:claude#2] — incorporated in the file map, section 5 and the persisted report test. The current review record supplies both diagnostics and the resume command even without a finalization retry.
