# Plan: issue 287 - structured required changes and a plan revise/verify loop

Convention: outside "Reuse and Scope", only real file paths are in backticks,
because the extractor treats every backticked path-like token as approved scope.

## Summary of behavior

Consensus and reviewed profiles gain two steps between R3.plan-ballot and
R4.implement. Solo is unchanged.

    R3.plan-ballot -> R3.plan-revise (round 1) -> R3.plan-verify (round 1)
                          ^                            |
                          +---- any revise, round + 1 -+--> unanimous approve -> R4.implement

1. R3.plan-revise: Git mode, winning plan author only, same plan.md path.
2. R3.plan-verify: private response from every active agent, published as a
   coordinator ballot batch.
3. The loop reuses maxRevisionRounds (3). Escalate, or revise in round 3,
   opens an owner question.
4. R4.implement, R6.revise and amendments all bind the approved revised plan.

The loop always runs when more than one agent is active. The issue allows a
skip only if no objection exists, but review findings are free text, so the
coordinator cannot prove that. Running it always is the variant the issue
offers for that case.

## Exact File List to be changed or deleted

No file is deleted.

### Protocol and ballots

- `src/protocol.ts`
  - Add requiredChangesSchema: at most 16 entries, each non-blank after trim
    and otherwise bounded by the existing rationale rule.
  - Add requiredChanges, default [], to the plan/comparison response, the
    consensus response, and the plan, comparison and consensus published
    artifacts. The default keeps older published ballots and in-flight
    responses readable. The amendment ballot schemas do not change.
  - Consensus response and artifact: refuse a non-empty list on approve.
  - Add planVerifyBallotResponseSchema: the consensus response plus "revise
    needs at least one entry". R6.ballot does not get that extra rule, so an
    R6 action already in flight at upgrade is not rejected.
  - Add planVerifyBallotArtifactSchema (artifact plan-verify-ballot, round,
    cited revised plan, disposition, requiredChanges) with the same two rules,
    and add it to the published-artifact union.
- `src/ballotResponse.ts`
  - Select the new response schema for R3.plan-verify and skip the choice
    check for it.
  - Raise RESPONSE_MAX_BYTES from 8192 to 65536. Otherwise a schema-valid list
    could be refused only as "oversized". The bounded read stays.
  - Type the response writer on schema input, so omitting the field compiles.
- `src/ballotPublication.ts`
  - Carry requiredChanges in the accepted semantics and the canonical plan,
    comparison and consensus artifacts.
  - Add batch kind plan-verify-ballot-batch, its artifact, a round suffix in
    the commit message, and the canonical evidence path
    .plans/issue-N/verify-ballot-AGENT-round-R.json.

### Workflow

- `src/steps.ts`
  - Add both step ids and definitions under gate-3-selection. Evidence ids:
    plan-revision-published and plan-verification-accepted. The revise step
    uses participants "reviser"; the verify step uses "all".
  - Add both to the consensus and reviewed sequences, extend roundForStep to
    them, and add the verify step to the ballot-step type and predicate.
  - Carry requiredChanges on the observation and accept-response types. Add
    optional requiredChangeIds to InternalOrder.
  - Add PRESERVATION_NOTE with the issue's exact wording. Append it to
    BUILD_DISCIPLINE_NOTE and the plan-ballot task.
  - Tell the R6.revise task to address each requiredChanges entry in its
    bound ballots.
- `src/state.ts`
  - Extend the step, evidence, ballot-step and batch-kind enums. Add optional
    requiredChanges to acceptedResponseSchema so cursors.json keeps it. The
    runtime format number is unchanged because every addition is optional or a
    new enum member.
- `src/machine.ts`
  - Add both steps to the global order. Designate the selected plan author for
    the revise step. Apply the existing stale-selection wait to both steps.
  - Recognize the new batch kind in the published and pending batch checks.
    The pending check must also match the round.
  - After a published verify batch: any escalate opens a ballot-escalation
    question; otherwise any revise goes to the next revise round, or opens a
    revision-limit question at the limit; otherwise advance to R4.implement.
    Allowed answers are retry, revise, abandon below the limit, and retry,
    abandon at it.
  - Compute the next round with roundForStep rather than a second step list.
  - Pass requiredChanges through accept-response.
- `src/runLoop.ts`
  - Advance a derived plan selection to R3.plan-revise round 1.
  - Persist requiredChanges in the observation, acceptResponse and
    publishBallotBatch paths, and admit the new step to publication.
  - Add one approvedPlanSubmissions helper. For each selected agent it returns
    the newest accepted plan revision whose round has an approve response from
    every active agent; with one active agent, the newest accepted revision;
    otherwise the R2 plan. Use it in the R4.implement inputs,
    selectedPlanInputs, approvedPathsForOrder and resolveApprovedPaths.
    scopeHashFor, amendments and R6.revise scope then follow it unchanged.
  - Add one planFeedbackInputs helper: the published plan-ballot batch, all
    accepted reviews, and published verify batches from earlier rounds.
    - Revise binds the R2 plan (round 1) or the prior revision (later rounds)
      as selected-plan, plus this feedback.
    - Verify binds the accepted revision of its round as plan-revision, plus
      the same feedback.
  - In buildOrder, derive stable ids from accepted responses, such as
    [ballot:codex#1] and [verification-1:claude#2]. Put them on the order for
    both the scaffold and the evidence check. Only ids are rendered; the
    entries' text stays in the bound ballot files.
- `src/evidence.ts`
  - Accept plan-revision-published with checkPlan, path extraction and a new
    disposition check. The Review Dispositions section must have a non-empty
    body, cite every bound review commit, and contain every requiredChangeIds
    entry.
  - Refuse a submission SHA equal to the bound selected-plan SHA.
  - Exclude Review Dispositions from path extraction. A disposition that
    quotes a rejected file must not add it to approved scope.
- `src/materializedInputs.ts`
  - Export the new document kinds plan-ballot, plan-verify-ballot and
    plan-revision as readable bound files.
- `src/ownerControls.ts`
  - Resolve an answer against the plan loop when the issue cursor is on
    R3.plan-verify: retry clears that round's verify responses, and revise
    opens the next plan revision round. The ban on retry at round 3 stays for
    R6.ballot, which concludes by itself; the plan loop does not.
  - After a drop, remove plan revisions and verify responses wherever plan
    selection is reopened or its winner changes. A changed winner restarts at
    R3.plan-revise round 1, not R4.implement.
- `src/orderScaffold.ts`
  - Show requiredChanges as [] in the three existing ballot scaffolds, and say
    when it must be filled or empty. Add the verify scaffold.
  - Share the R2.plan heading text with the revise scaffold, which adds the
    Review Dispositions section, the ids to account for, and the
    "incorporated (where)" or "rejected/deferred (why, and test or boundary)"
    entry format.
  - Add the preservation rule to the R2.plan, R3.review and R5.compare text.
- `src/agentLanguage.ts`: add the two evidence ids and their agent-facing names.
- `src/issueReport.ts`: add stage names for the two steps.
- `src/analytics.ts`: keep round numbers for the two repeating steps.

### Documentation

- `templates/product/AGENTS.protocol.md`: add the preservation rule to
  Implementation discipline; document ballot requiredChanges and the revised
  plan's Review Dispositions section.
- `docs/coord-driver.md`: describe the loop, its bound inputs, limit, owner
  answers, drop behavior, and which plan implementation binds.
- `README.md`: one sentence in workflow item 2.

### Tests

- `test/protocol.test.ts`
- `test/ballotResponse.test.ts`
- `test/ballotPublication.test.ts`
- `test/orderScaffold.test.ts`
- `test/machine.test.ts`
- `test/evidence.test.ts`
- `test/runLoop.test.ts`
- `test/agentLanguage.test.ts`
- `test/analytics.test.ts`
- `test/cli.test.ts`
- `test/integration.test.ts`

## Exact file list to be created

None. Every addition extends a module or test file that already owns that
concern.

## Reuse and Scope

Existing code reused:

- Loop shape: the `R6.revise` / `R6.ballot` branch in `decide`, `roundForStep`,
  `participantsForStep`, `DEFAULT_MAX_REVISION_ROUNDS`, and the current
  `ownerQuestion` record. `issueCursor.stepId` already tells which loop a
  question belongs to, so the question schema does not change.
- Binding: `acceptedAt`, `acceptedResponsesAt`, `publishedBallotBatch`,
  `inputFromSubmission`, and `consensusBallotInputs`, which gains a kind
  argument defaulting to its current value.
- Publication: `prepareBallotBatch`, `createEvidenceCommit`,
  `reconcileEvidencePublication`. Frozen-commit retry and restart recovery come
  with them.
- Validation: `rationaleSchema`, `checkPlan`, `extractApprovedPaths`, and the
  parser in `stripSections`, extended to return the removed body so the
  disposition check needs no second Markdown parser.
- Recovery: `resetTo`, `invalidateUnpublishedBatches`, `clearAgentLocalWork`.
- Tests: `publishedBallotBatchFixture`, `acceptedResponseFixture`, `fixture()`,
  `renderEveryStep`, and the four-agent canary with `submit` and `respond`.

Out of scope:

- `requiredChanges` on amendment ballots, a new round-limit setting, changes to
  the `R6` limit behavior, and any change to vote counting.
- The tracked `AGENTS.md`. The issue names it, but agent clones hold it under
  `skip-worktree` and must not clear that bit. Its protocol text is rendered
  from `templates/product/AGENTS.protocol.md`, which this plan updates.

## Tests

Each case fails before the change. No new test file is needed.

1. `test/protocol.test.ts`: requiredChanges defaults to []; blank, 17-entry and
   over-long lists fail; approve with entries fails; verify revise without
   entries fails; an older published ballot without the field still parses.
2. `test/ballotResponse.test.ts`: R3.plan-verify parses dispositions, and a
   maximum-size valid list is not refused as oversized.
3. `test/ballotPublication.test.ts`: canonical plan, comparison, consensus and
   verify ballots contain requiredChanges; verify paths and messages carry the
   round.
4. `test/machine.test.ts`, for consensus and reviewed: ballot to revise to
   verify; one revise vote opens round 2; unanimous approve reaches
   R4.implement; escalate and a round-3 revise open the right owner question; a
   pending batch from another round does not block; solo never enters the loop.
5. `test/evidence.test.ts`: a revised plan is refused when Review Dispositions
   is missing or empty, omits a review commit, omits one id (including #1 when
   #10 is present), or reuses the bound plan SHA. A path quoted only in
   dispositions is not approved.
6. `test/runLoop.test.ts`:
   - Exact revise and verify inputs in rounds 1 and 2.
   - R4.implement and R6.revise take plan SHA, approvedPaths and scopeHash from
     the approved revision, never from a rejected revision or the R2 plan.
   - A state already at R4.implement without a revision still binds R2.
   - Owner retry and revise return to the plan loop.
   - Update the existing derive-and-advance expectation, which now stops at
     R3.plan-revise.
7. `test/cli.test.ts`: extend the existing drop-to-plan-ballot case to show
   that plan revisions and verify responses are removed.
8. `test/orderScaffold.test.ts` and `test/agentLanguage.test.ts`: scaffolds show
   the field and ids; the preservation rule appears in the required actions and
   the protocol template; new actions contain no internal vocabulary.
9. `test/analytics.test.ts`: repeated plan rounds keep their round numbers.
10. `test/integration.test.ts`: extend the canary. A plan ballot carries a
    required change, one verifier rejects round 1, the coordinator restarts,
    round 2 adds a file to the map and is approved, and every implementer's
    order cites that commit and includes the added path. cursors.json and the
    published ballots both keep requiredChanges.

Commands: during development, pnpm exec vitest run with the affected file, plus
pnpm typecheck. The canary runs under pnpm test:e2e. The commit hook runs pnpm
check:fast, and the coordinator owns the final pnpm check.

## Alternatives Rejected

- Bind reviews and ballots into R4.implement without revising the plan. Each
  implementer would reconcile them differently, and approved scope would still
  come from the stale plan.
- Skip the loop when all requiredChanges are empty. An objection written only
  in a review would vanish, which is one of the failures in the issue.
- Store an approvedPlanSha in the plan-selection record, as the issue suggests
  by example. That record is recomputed from the plan ballots, so the field
  would be a second source of truth to restore after drops. Accepted revisions
  and verify responses are already durable and give the same answer.
- Let the coordinator judge whether a disposition is adequate. It can prove
  that an item is accounted for, not that the answer is right; the verify
  ballot exists for that.
- Reuse the R6 step ids for the plan loop. R6 has product pins, a follow-up
  path and an automatic round-3 conclusion that do not apply to plans.

## Risks and Mitigations

- Longer runs: at least one more author action and one more ballot per issue.
  This is the cost of the requested gate, and it is bounded by three rounds.
- An objection exists only as review prose. The mechanical check proves each
  review is cited, not that each finding is answered. The verify task tells
  every agent to compare findings one by one and reject omissions.
- A plan that never reaches approval. Round 3 stops with an owner question.
  Retry can follow queued owner guidance; abandon ends the issue.
- Upgrade during an issue. New fields are optional or defaulted, and an issue
  already past plan selection falls back to its R2 plan. An older coordinator
  cannot read state containing the new steps, so downgrading mid-issue is not
  supported.
- A drop after selection repeats plan revision. The current reset already
  discards implementations there, and keeping a revision approved by a
  different roster would be unsafe.
- Scope widening through a revised plan. The new map is what every active agent
  approves in the verify ballot, and later additions still need an amendment.

## Conclusion

Add requiredChanges to the existing ballots, then insert one bounded
revise/verify loop built from the existing R6 and ballot-publication machinery.
A single helper decides which plan is approved, so implementation, revision and
amendment scope cannot disagree. The change adds no files, dependencies or
settings.
