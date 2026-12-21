# Implementation Plan — Issue #287: Structured `requiredChanges`, Plan Revision & Verification Gate, Updated Plan Binding, and Architectural-Preservation Discipline

## Exact File List to be changed or deleted

### Protocol, workflow steps, ballots, and validation

- `src/protocol.ts`
  - Add bounded `requiredChanges` validation constants and schemas matching `rationaleSchema` discipline:
    - `export const REQUIRED_CHANGES_MAX_ITEMS = 20;`
    - `export const REQUIRED_CHANGE_MAX_NON_WHITESPACE_UTF16 = 500;`
    - `requiredChangeItemSchema`: `z.string().trim().min(1, "required change must not be blank")` refined with `rationaleNonWhitespaceUtf16Length(value) <= REQUIRED_CHANGE_MAX_NON_WHITESPACE_UTF16`.
    - `export const requiredChangesListSchema = z.array(requiredChangeItemSchema).max(REQUIRED_CHANGES_MAX_ITEMS);`
    - `export const requiredChangesSchema = requiredChangesListSchema.default([]);`
  - Extend `planComparisonBallotResponseSchema` (strict) with `requiredChanges: requiredChangesSchema`.
  - Extend `consensusBallotResponseSchema` (strict) with `requiredChanges: requiredChangesSchema` and a refinement forbidding non-empty `requiredChanges` when `disposition === "approve"` (`"approve ballots must not include requiredChanges"`).
  - Add `planVerificationBallotResponseSchema` (strict) with `{ actionId, disposition: z.enum(["approve", "revise", "escalate"]), rationale: rationaleSchema, requiredChanges: requiredChangesSchema }` and a `superRefine` enforcing:
    - `disposition === "approve"` requires `requiredChanges.length === 0`;
    - `disposition === "revise"` requires `requiredChanges.length >= 1` (`"revise plan-verification ballots require at least one requiredChanges entry"`).
  - Extend published protocol-v2 ballot schemas (`planBallotArtifactSchema`, `comparisonBallotArtifactSchema`, `consensusBallotArtifactSchema`) with `requiredChanges: requiredChangesSchema` (plus the `approve` => empty `requiredChanges` refinement on `consensusBallotArtifactSchema`).
  - Add `planVerificationBallotArtifactSchema` (strict, `protocolVersion: 2`, `artifact: "plan-verification-ballot"`, `round: z.number().int().min(1)`, `revisedPlanSha: gitShaSchema`, `disposition`, `requiredChanges: requiredChangesSchema`, with the same `approve`/`revise` `superRefine` rules) and include it in `publishedArtifactSchema`.
  - Export `PlanVerificationBallotResponse`, `PlanVerificationBallotArtifact`, and `z.input<...>` input helper types so existing callers that omit defaultable `requiredChanges` remain type-safe.

- `src/steps.ts`
  - Add `"plan-revision-published"` and `"plan-verification-response-accepted"` to `EvidenceId`.
  - Add `"R3.plan-revise"` and `"R3.plan-verify"` to `WorkflowStepId`.
  - Append the architectural-preservation rule verbatim to `BUILD_DISCIPLINE_NOTE`:
    `"Preserve existing working mechanisms (concurrency models, worker/queue topologies, lock hierarchies, scheduling order, and public lifecycles) unless an explicit requirement or a concrete baseline failure proves the existing mechanism cannot work; do not replace working architecture to defend against speculative edge cases not required by the issue."`
  - Update `STEP_DEFINITIONS`:
    - `"R3.plan-ballot"`: update `task` to describe `choice`, `rationale`, and `requiredChanges` (concrete changes required before acceptance; `[]` when none) and include the architectural-preservation rule (free of banned agent-facing vocabulary).
    - `"R3.plan-revise"`: `gateId: "gate-3-selection"`, `evidenceId: "plan-revision-published"`, `participants: "reviser"`, `submissionMode: "git"`, `requiredPath: (issue) => \`.plans/issue-${issue}/plan.md\``, `task` instructing the selected plan author to incorporate every bound ballot `requiredChanges` item and explicitly account for every bound review objection in the updated plan, plus `BUILD_DISCIPLINE_NOTE`.
    - `"R3.plan-verify"`: `gateId: "gate-3-selection"`, `evidenceId: "plan-verification-response-accepted"`, `participants: "all"`, `submissionMode: "response"`, `requiredPath: (issue, agent, round) => \`.plans/issue-${issue}/plan-verify-ballot-${agent}-round-${round ?? 1}.json\``, `task` instructing every active agent to verify that every stipulated `requiredChanges` item landed and every review objection against the selected plan is explicitly accounted for (none silently dropped), submitting `disposition`, `rationale`, and `requiredChanges` (non-empty on `revise`, empty on `approve`), without committing or pushing.
    - `"R5.compare-ballot"` and `"R6.ballot"`: update `task` to mention `requiredChanges` (empty `[]` when none; must be empty on `approve`).
  - Update `roundForStep` to return `round ?? 1` for `"R3.plan-revise"` and `"R3.plan-verify"` alongside `"R6.*"` and `"R4.amend-ballot"`.
  - Add `"R3.plan-verify"` to `BallotStepId` and `isBallotStep`.
  - Insert `"R3.plan-revise"` and `"R3.plan-verify"` between `"R3.plan-ballot"` and `"R4.implement"` in both `consensusSteps` and `reviewedSteps`; keep `soloSteps` unchanged (`["R1.join", "R2.plan", "R4.implement", "R7.finalize"]`).
  - Add `requiredChanges?: readonly string[]` to `EvidenceObservation` and to the `accept-response` variant of `MachineDecision`.
  - Add `{ type: "approve-plan-revision"; round: number }` to `MachineDecision`.
  - Extend `owner-action-required` `kind` in `MachineDecision` to `"ballot-escalation" | "revision-limit" | "plan-ballot-escalation" | "plan-revision-limit"`.

- `src/orderScaffold.ts`
  - Update `artifactScaffoldValue`:
    - `"R3.plan-ballot"` and `"R5.compare-ballot"` include `requiredChanges: []`.
    - `"R3.plan-verify"` and `"R6.ballot"` include `disposition: "approve"`, `rationale: "<one sentence>"`, `requiredChanges: []`.
    - Keep `"R4.amend-ballot"` unchanged (no `requiredChanges`).
  - Update `markdownHeadingScaffold`:
    - `"R2.plan"`, `"R3.review"`, and `"R5.compare"`: include the architectural-preservation rule explicitly.
    - Add `"R3.plan-revise"`: require all 7 standard plan headings plus `## Review Dispositions` (accepted alias `Review Disposition`), explain that every stipulated `requiredChanges` item must be incorporated into design/file-lists/tests, every review objection against the selected plan must be explicitly marked incorporated (pointing to where the plan was updated) or rejected/deferred with concrete justification (and a test or boundary where applicable), paths cited only in `## Review Dispositions` or `## Reuse and Scope` do not expand the approved file map, and include the architectural-preservation rule.
  - Update `renderArtifactScaffold`:
    - Include `"R3.plan-verify"` in `isResponse`.
    - Add concise response-ballot guidance above the JSON scaffold for `"R3.plan-ballot"`, `"R5.compare-ballot"`, `"R3.plan-verify"`, and `"R6.ballot"` explaining `requiredChanges` semantics (`[]` when none; must be `[]` on `approve`; must be non-empty on `revise` for plan verification ballots), keeping all prose free of banned internal vocabulary.

- `src/ballotResponse.ts`
  - Raise `RESPONSE_MAX_BYTES` from `8192` to `16384` so schema-valid responses carrying up to 20 bounded `requiredChanges` entries remain accepted while keeping payloads tightly capped.
  - Update `BallotResponseValue` and `writeAgentResponse` input typing to cover `PlanComparisonBallotResponse`, `ConsensusBallotResponse`, `PlanVerificationBallotResponse`, and `AmendmentBallotResponse` (accepting optional `requiredChanges` on write input).
  - Route `"R3.plan-verify"` in `parseBallotResponse` to `planVerificationBallotResponseSchema`, and restrict the `eligibleChoices` check to `"R3.plan-ballot"` and `"R5.compare-ballot"`.

- `src/ballotPublication.ts`
  - Add `"plan-verification-ballot-batch"` to `BallotBatchKind`, `canonicalBallotPath`, `ballotBatchKindForStep`, and `evidenceCommitMessage` (appending ` round ${round ?? 1}` for both `"consensus-ballot-batch"` and `"plan-verification-ballot-batch"`).
  - Add `requiredChanges?: readonly string[]` to `BallotAcceptedSemantics`.
  - Pass `requiredChanges: [...(input.requiredChanges ?? [])]` through `buildCanonicalPlanBallot`, `buildCanonicalComparisonBallot`, and `buildCanonicalConsensusBallot`.
  - Add `buildCanonicalPlanVerificationBallot` validating against `planVerificationBallotArtifactSchema` with `revisedPlanSha` from the bound `"revised-plan"` input and `requiredChanges`.
  - Handle `"plan-verification-ballot-batch"` in `buildBallotBatchFileMap` and forward `response.requiredChanges` on all non-amendment ballot kinds.

- `src/evidence.ts`
  - Define `REVIEW_DISPOSITIONS_HEADINGS = ["Review Dispositions", "Review Disposition"] as const`.
  - Strip both `REUSE_SECTION_HEADINGS` and `REVIEW_DISPOSITIONS_HEADINGS` in `extractApprovedPaths` so file paths cited only while rebutting/explaining an objection in `## Review Dispositions` cannot silently expand `approvedPaths`.
  - Add `hasNonEmptyMarkdownSection(raw, alternatives)` (scanning line-by-line until the next sibling-or-parent ATX heading and requiring at least one non-empty non-heading content line) and `checkPlanRevision(raw)` checking all `checkPlan(raw)` headings plus a non-empty `## Review Dispositions` section.
  - Handle `order.evidenceId === "plan-revision-published"` in `evaluateEvidence`:
    - validate `checkPlanRevision(blob)`;
    - reject submitting the exact unchanged prior `selected-plan` commit SHA (`submissionSha === priorPlan.commitSha`);
    - verify `mirror.isAncestor(order.baselineSha, submissionSha)`;
    - extract `approvedPaths = extractApprovedPaths(blob)` and reject when empty;
    - return `{ ...satisfied(order, submissionSha), approvedPaths }`.

### State, state machine, materialization, run loop, owner controls, reporting, and analytics

- `src/state.ts`
  - Add `"R3.plan-revise"` and `"R3.plan-verify"` to `stepIdSchema`.
  - Add `"plan-revision-published"` and `"plan-verification-response-accepted"` to `evidenceIdSchema`.
  - Add `"R3.plan-verify"` to `ballotStepIdSchema`.
  - Add `"plan-verification-ballot-batch"` to `ballotBatchSchema.shape.kind`.
  - Add optional `requiredChanges: requiredChangesListSchema.optional()` to `acceptedResponseSchema` (keeping format-4 backward compatibility for pre-existing `cursors.json` and amendment ballots while persisting `requiredChanges` arrays on all plan, comparison, consensus, and plan-verification responses).
  - Add optional `approvedPlanSha: gitShaSchema.optional()` and `approvedPlanRound: z.number().int().min(1).nullable().optional()` to `planSelectionDerivedSchema` (preserving the existing `plan-selection:<inputSetHash>` decision identity and format-4 compatibility).
  - Extend `ownerQuestion.kind` enum to `["ballot-escalation", "revision-limit", "plan-ballot-escalation", "plan-revision-limit"]`.

- `src/machine.ts`
  - Add `"R3.plan-revise"` and `"R3.plan-verify"` to `globalOrder` between `"R3.plan-ballot"` and `"R4.implement"`.
  - Export pure helper `needsPlanRevision(cursors: CursorsState): boolean` returning `true` whenever any active `R3.plan-ballot` response has `(requiredChanges?.length ?? 0) > 0` OR any active accepted `R3.review` submission exists (fast-pathing directly from `R3.plan-ballot` to `R4.implement` only when neither condition holds).
  - Propagate `requiredChanges` on `accept-response` decisions.
  - Map `"R3.plan-verify"` to `"plan-verification-ballot-batch"` in `hasPublishedBatch` and pending-batch checks.
  - Route `designated` for `"R3.plan-revise"` to `cursors.derived.planSelection?.selectedAgents[0]`, and fail closed (`wait`) on `"R3.plan-revise"` / `"R3.plan-verify"` when `planSelection` is missing or stale (and on `"R3.plan-verify"` when the winning author's `"R3.plan-revise"` submission for the current round is missing).
  - Handle `"R3.plan-ballot"` completion after `planSelection` is derived (including crash recovery between decision persistence and step advance): advance to `"R3.plan-revise"` round `1` when `needsPlanRevision(cursors)` is true, otherwise `"R4.implement"` round `null`.
  - Handle `"R3.plan-verify"` completion after `plan-verification-ballot-batch` publication:
    - any `"escalate"` => `owner-action-required` with `kind: "plan-ballot-escalation"`, `round: currentRound`, `allowedAnswers: currentRound < start.maxRevisionRounds ? ["retry", "revise", "abandon"] : ["retry", "abandon"]`;
    - else any `"revise"`:
      - if `currentRound < start.maxRevisionRounds` => `advance-step` to `"R3.plan-revise"` with `round: currentRound + 1`;
      - else => `owner-action-required` with `kind: "plan-revision-limit"`, `round: currentRound`, `allowedAnswers: ["retry", "abandon"]`;
    - else (unanimous `"approve"`):
      - if `cursors.derived.planSelection?.approvedPlanSha !== revised.submissionSha || cursors.derived.planSelection?.approvedPlanRound !== currentRound` => `{ type: "approve-plan-revision", round: currentRound }`;
      - else => `advance-step` from `"R3.plan-verify"` to `"R4.implement"` with `round: null`.
  - Include `"R3.plan-revise"` and `"R3.plan-verify"` in round-bearing step transitions (`normalized !== current` and `nextRound`), and format pending `ownerQuestion` reasons accurately for plan vs. code revision questions.

- `src/materializedInputs.ts`
  - Add `"revised-plan"`, `"plan-ballot"`, and `"plan-verification-ballot"` to `MATERIALIZED_MARKDOWN_KINDS` so `R3.plan-revise` and `R3.plan-verify` bound documents are exported read-only under `## Bound input files` with digest verification.

- `src/runLoop.ts`
  - Reuse `needsPlanRevision` from `src/machine.ts`.
  - Generalize `consensusBallotInputs(batch)` to `ballotBatchInputs(batch, kind = "consensus-ballot")` so `"R6.revise"` / `"R6.follow-up"` keep `"consensus-ballot"` while `"R3.plan-revise"` / `"R3.plan-verify"` bind `"plan-ballot"` and `"plan-verification-ballot"`.
  - Update `computePlanSelectionDerived`: when `!needsPlanRevision(cursors)` (fast-path), set `approvedPlanSha: winnerPlan.submissionSha` and `approvedPlanRound: null`; when `needsPlanRevision(cursors)` is true, leave `approvedPlanSha` unset until `R3.plan-verify` approves.
  - Add `selectedPlanSubmissions(cursors)` resolving the exact approved revised plan (`R3.plan-revise` matching `approvedPlanSha` and `approvedPlanRound`) when `derived.planSelection?.approvedPlanSha` is set, falling back to winning `R2.plan` only when no plan revision occurred (`solo`, fast-path, or pre-upgrade format-4 state); fail closed (`[]`) if `approvedPlanSha` is set but its accepted submission is missing.
  - Refactor `selectedPlanInputs`, `deriveBoundInputsBase` (`"R4.implement"`), `approvedPathsForOrder`, and `resolveApprovedPaths` to use `selectedPlanSubmissions(cursors)` so `R4.implement`, `R4.amend-ballot`, and `R6.revise` bind the approved revised plan commit and compute `approvedPaths` and `scopeHash` from that updated plan.
  - Extend `deriveBoundInputsBase`:
    - `"R3.plan-revise"`: bind the winning `R2.plan` on round 1 (or the prior round's accepted `R3.plan-revise` on round `> 1`) as `"selected-plan"`, all active published `R3.plan-ballot` files as `"plan-ballot"`, all active accepted `R3.review` files as `"review"`, and on round `> 1` the prior round's published `R3.plan-verify` files as `"plan-verification-ballot"`.
    - `"R3.plan-verify"`: bind the current round's accepted `R3.plan-revise` as `"revised-plan"`, all active published `R3.plan-ballot` files as `"plan-ballot"`, all active accepted `R3.review` files as `"review"`, and on round `> 1` the prior round's published `R3.plan-verify` files as `"plan-verification-ballot"`.
  - Persist `requiredChanges` on `AcceptedResponse` in `acceptResponse` (without leaking ballot values to stdout logs), pass `requiredChanges` in `runTick` response observations, and forward `requiredChanges` in `publishBallotBatch` (gating `publishBallotBatch` via `isBallotStep(decision.stepId)` so `"R3.plan-verify"` publishes `"plan-verification-ballot-batch"`).
  - Update `applyDerivedPlanSelection` to advance to `"R3.plan-revise"` round `1` when `needsPlanRevision(cursors)` is true, else `"R4.implement"` round `null`.
  - Add crash-idempotent `applyApprovedPlanRevision(cursors, round)` (wired to `"approve-plan-revision"` in `applyDecisions`) that verifies unanimous active `"approve"` responses and the published `"plan-verification-ballot-batch"`, persists `approvedPlanSha` and `approvedPlanRound` on `derived.planSelection` with an exact-once `decision-derived` journal event (`decisionId: \`plan-approval:${batch.inputSetHash}:r${round}\``), and advances to `"R4.implement"`.
  - Include optional `approvedPlanSha` / `approvedPlanRound` in `derivedDecisionJournalDetails` for `"plan-selection"`.

- `src/ownerControls.ts`
  - Update `rederiveAfterDrop` so every plan-selection reset clears `"R3.plan-revise"` and `"R3.plan-verify"` accepted submissions/responses alongside `"R4.implement"`..`"R7.finalize"`, preventing stale revised plans or verification ballots from surviving a roster drop.
  - Update `applyOwnerAnswer` to handle `question.kind === "plan-ballot-escalation"` and `question.kind === "plan-revision-limit"`:
    - allow `retry` at `maxRevisionRounds` for plan questions (only code revision round 3 has automatic `R6.follow-up` closeout);
    - route `retry` to `stepId: "R3.plan-verify"`, `gateId: "gate-3-selection"`, `round: question.round` (clearing `R3.plan-verify` accepted responses for that round);
    - route `revise` to `stepId: "R3.plan-revise"`, `gateId: "gate-3-selection"`, `round: question.round + 1` (still bounded by `<= start.maxRevisionRounds`).

- `src/agentLanguage.ts`
  - Add `"plan-revision-published"` and `"plan-verification-response-accepted"` to `EVIDENCE_IDS` and `AGENT_FACING_SUBJECT` (`"the revised plan"` and `"the plan verification ballot"`).

- `src/issueReport.ts`
  - Add `"R3.plan-revise": "revising the selected plan"` and `"R3.plan-verify": "verifying the revised plan"` to `stageNames`.

- `src/analytics.ts`
  - Update `derivePhases` to preserve round numbers on `"R3.plan-revise"` and `"R3.plan-verify"` alongside `"R6.*"` steps.

### Templates and documentation

- `templates/product/AGENTS.protocol.md`
  - Document structured `requiredChanges` on ballot responses (`[]` when none; forbidden non-empty on `approve`; required non-empty on `revise` for plan verification ballots).
  - Document revised plans (`.plans/issue-<n>/plan.md` during plan revision): required `## Review Dispositions` section accounting for every review objection and ballot `requiredChanges` item (incorporated or explicitly justified if rejected/deferred), and note that paths cited only in `## Review Dispositions` or `## Reuse and Scope` do not expand the approved file map.
  - Update `## Implementation discipline` with the exact architectural-preservation rule, keeping all text clean under `findAgentLanguageViolations`.

- `docs/coord-driver.md`
  - Document structured `requiredChanges` on private ballot responses, published canonical ballot batches, and `cursors.json`.
  - Document the `R3.plan-revise` -> `R3.plan-verify` loop in `consensus` and `reviewed` profiles (no-op in `solo`), `## Review Dispositions` validation, fast-path condition, round bounds and owner escalations (`plan-ballot-escalation` / `plan-revision-limit`), restart/replay safety, agent drop behavior, and binding of `approvedPlanSha` / updated `approvedPaths` / `scopeHash` into `R4.implement`, `R4.amend-ballot`, and `R6.revise`.

### Tests

- `test/protocol.test.ts`
- `test/ballotResponse.test.ts`
- `test/ballotPublication.test.ts`
- `test/orderScaffold.test.ts`
- `test/evidence.test.ts`
- `test/machine.test.ts`
- `test/runLoop.test.ts`
- `test/integration.test.ts`
- `test/agentLanguage.test.ts`
- `test/action.test.ts`
- `test/state.test.ts`
- `test/analytics.test.ts`

## Exact file list to be created

None. All implementation, documentation, and test changes extend existing files in place.

## Reuse and Scope

### Existing functions, types, helpers, tests, and fixtures reused

- **Protocol & response parsing (`src/protocol.ts`, `src/ballotResponse.ts`)**: reuse `rationaleNonWhitespaceUtf16Length`, `rationaleSchema`, `commonPublishedBallotFields`, `artifactCitationSchema`, `gitShaSchema`, `digestSchema`, `actionIdSchema`, `parseJsonWithSchema`, `readAgentResponse`, `archiveAcceptedResponse`, `responseDigest`, and `writeAgentResponse`.
- **Evidence publication (`src/ballotPublication.ts`)**: reuse `COORDINATOR_EVIDENCE_AUTHOR`, `serializeCanonicalJson`, `computeBallotBatchInputSetHash`, `prepareBallotBatch`, `resolveEvidenceParentSha`, `reconcileEvidencePublication`, `createEvidenceCommit`, and the existing `issue-<n>/coordinator-evidence` branch machinery.
- **Markdown plan validation & path extraction (`src/evidence.ts`)**: reuse `checkPlan`, `stripSections`, `REUSE_SECTION_HEADINGS`, `expandFileMapBraces`, `isFileMapPath`, `extractApprovedPaths`, `satisfied`, and `rejected`.
- **State, journaling, and owner controls (`src/state.ts`, `src/ownerControls.ts`, `src/interactive.ts`, `src/cli.ts`)**: reuse `RUNTIME_FORMAT_VERSION` (format 4 without breaking existing runtimes), `appendJournal` (`decisionId` deduplication for crash-idempotent `decision-derived` events), `mutateCursorsState`, `cursorsStateSchema`, `planSelectionDerivedSchema`, `bindOwnerGuidance` / `ownerGuidanceFor`, `invalidateUnpublishedBatches`, `clearAgentLocalWork`, and existing `coord answer` / interactive owner-question menus (`src/interactive.ts` and `src/cli.ts` require no edits because `OwnerQuestion.kind` is already a string and `applyOwnerAnswer` owns all routing).
- **Action rendering, hooks, and materialization (`src/action.ts`, `src/hookPolicy.ts`, `src/changeClassification.ts`, `src/materializedInputs.ts`)**: reuse `renderGitAction`, `renderResponseAction`, `verificationSection` (which already classifies non-product Git steps as coordination evidence and response steps as ballot-only), `assertRequiredArtifact` (which already checks `.plans/issue-<n>/plan.md` for Git steps and skips response steps), `isCoordinationEvidencePath`, `materializeBoundInputs`, `readPacketManifest`, and `pruneSupersededWorktrees`.
- **Agent-clone protocol overlay (`templates/product/AGENTS.protocol.md`, `src/agentsProtocol.ts`, `src/prepareAgentBranch.ts`, `AGENTS.md`)**: tracked `AGENTS.md` in this repository has `skip-worktree` set in automated agent clones with the managed overlay rendered from `templates/product/AGENTS.protocol.md`, and clone protocol rules forbid clearing `skip-worktree` or changing index flags on `AGENTS.md` (`src/prepareAgentBranch.ts` also refuses edits hidden behind `skip-worktree`). Consistent with prior automated issues, all agent-facing protocol updates land in `templates/product/AGENTS.protocol.md` (which `coord install` installs into every clone's `AGENTS.md`) and operator documentation lands in `docs/coord-driver.md`; tracked `AGENTS.md` is intentionally not modified.
- **Existing test suites and fixtures**: extend existing unit, system, and integration fixtures (`acceptedResponseFixture`, `publishedBallotBatchFixture`, `fixture`, `seedAcceptedSubmissions`, `order`, `mirror`, and the four-agent canary harness in `test/integration.test.ts`) rather than creating new test files or parallel harnesses.

### Scope discipline

- No new source or test files are created.
- `solo` profile (`soloSteps`) and `R4.amend-ballot` schema/flow remain unchanged.
- Existing working verification hooks, receipt caching, mirror fetch/push mechanics, tmux delivery/watchdog logic, and `R6.follow-up` third-revision closeout are preserved untouched.

## Tests

Extend existing test files with the fewest focused cases that fail before the change and pass after it:

1. `test/protocol.test.ts`
   - Validate `requiredChanges` on `planComparisonBallotResponseSchema`, `consensusBallotResponseSchema`, `planVerificationBallotResponseSchema`, `planBallotArtifactSchema`, `comparisonBallotArtifactSchema`, `consensusBallotArtifactSchema`, and `planVerificationBallotArtifactSchema` (default `[]`, trimmed non-empty entries, rejecting whitespace-only items, exceeding `REQUIRED_CHANGES_MAX_ITEMS` or `REQUIRED_CHANGE_MAX_NON_WHITESPACE_UTF16`, forbidding non-empty `requiredChanges` on `approve`, and requiring non-empty `requiredChanges` on `revise` for plan verification ballots).
2. `test/ballotResponse.test.ts`
   - Verify `parseBallotResponse` parses `requiredChanges` across `R3.plan-ballot`, `R5.compare-ballot`, `R6.ballot`, and `R3.plan-verify`, rejects `approve` with non-empty `requiredChanges`, and rejects `R3.plan-verify` `revise` with empty `requiredChanges`.
3. `test/ballotPublication.test.ts`
   - Verify canonical JSON serialization and `prepareBallotBatch` persist `requiredChanges` for `plan-ballot-batch`, `comparison-ballot-batch`, `consensus-ballot-batch`, and `plan-verification-ballot-batch` (including `revisedPlanSha`, round-suffixed path/commit message, and deterministic `inputSetHash`).
4. `test/orderScaffold.test.ts`
   - Verify ballot scaffolds include `requiredChanges: []` (except `R4.amend-ballot`), `R3.plan-revise` scaffold requires all 7 plan headings plus `## Review Dispositions` and the non-expansion rule, `R3.plan-verify` renders a minimal response scaffold, `BUILD_DISCIPLINE_NOTE` applies to `["R2.plan", "R3.plan-revise", "R4.implement", "R6.revise"]`, and the architectural-preservation rule appears in `BUILD_DISCIPLINE_NOTE`, `STEP_DEFINITIONS["R3.plan-ballot"].task`, and rendered `R2.plan`, `R3.review`, `R3.plan-revise`, and `R5.compare` scaffolds.
5. `test/evidence.test.ts`
   - Verify `evaluateEvidence` for `plan-revision-published` accepts a new commit with all required plan headings and non-empty `## Review Dispositions`, rejects missing or empty `## Review Dispositions`, rejects submitting the unchanged prior `selected-plan` SHA, and ensures paths cited only in `## Review Dispositions` do not expand `extractApprovedPaths` while paths added to the file-list section do.
6. `test/machine.test.ts`
   - Verify `R3.plan-ballot -> R3.plan-revise -> R3.plan-verify -> R4.implement` transitions for `consensus` and `reviewed` profiles, fast-path only when no active `R3.review` exists and all `requiredChanges` are empty, `R3.plan-revise` ordering only the selected plan winner, `R3.plan-verify` batch publication gate, `revise` looping through round 3 before emitting `plan-revision-limit`, `escalate` emitting `plan-ballot-escalation`, unanimous `approve` emitting `approve-plan-revision` then advancing to `R4.implement`, `solo` remaining a no-op, and 1-agent degradation normalizing cleanly to `R4.implement`.
7. `test/runLoop.test.ts`
   - Verify `R3.plan-revise` binds and materializes under `## Bound input files` the selected plan (or prior revised plan on round 2), all published `R3.plan-ballot` files, all `R3.review` files, and round-1 `R3.plan-verify` ballots on round 2.
   - Verify `R3.plan-verify` round-1 `revise` -> round-2 `R3.plan-revise` -> round-2 `approve` persists `derived.planSelection.approvedPlanSha` and `approvedPlanRound` (and survives restart/replay without duplicate journal events).
   - Verify `R4.implement` binds `approvedPlanSha` (never the raw R2 SHA), extracts updated `approvedPaths` and `scopeHash` from that revised plan commit, and anchors `R4.amend-ballot` and `R6.revise` against `approvedPlanSha`.
   - Verify `applyOwnerAnswer` routes `plan-ballot-escalation` (`retry` / `revise`) and `plan-revision-limit` (`retry` / `abandon`) to `R3.plan-verify` / `R3.plan-revise` rather than `R6.*`, and `dropOwnerAgent` during `R3.plan-revise` / `R3.plan-verify` clears stale plan-revision artifacts.
   - Verify `templates/product/AGENTS.protocol.md` includes the architectural-preservation rule and revised-plan / `requiredChanges` protocol guidance.
8. `test/integration.test.ts`
   - Update the end-to-end four-agent consensus canary to submit `requiredChanges` in `R3.plan-ballot`, run `R3.plan-revise` (updating the file map and adding `## Review Dispositions`), reject once in `R3.plan-verify` round 1, revise in round 2, approve in round 2, and assert that `R4.implement` binds the approved round-2 plan SHA and updated `approvedPaths`.
9. `test/agentLanguage.test.ts`
   - Update step/subject coverage counts from 12 to 14, seed `R3.plan-revise` and `plan-ballot-batch` inputs so `R3.plan-revise` and `R3.plan-verify` render with bound inputs and corrections, and assert zero banned-language violations across all 14 steps and updated `templates/product/AGENTS.protocol.md`.
10. `test/action.test.ts`
    - Extend verification-instruction assertions to cover `R3.plan-revise` (Git coordination evidence) and `R3.plan-verify` (response ballot).
11. `test/state.test.ts`
    - Verify `planSelectionDerivedSchema` accepts optional `approvedPlanSha` / `approvedPlanRound` while preserving `decisionId` validation, and `acceptedResponseSchema` accepts both legacy responses without `requiredChanges` and new responses with `requiredChanges`.
12. `test/analytics.test.ts`
    - Verify `derivePhases` preserves round numbers for `R3.plan-revise` and `R3.plan-verify` transitions.

### Validation commands

- Focused tests during development: `pnpm vitest run --config vitest.config.ts test/protocol.test.ts test/ballotResponse.test.ts test/ballotPublication.test.ts test/orderScaffold.test.ts test/evidence.test.ts test/machine.test.ts test/agentLanguage.test.ts test/action.test.ts test/state.test.ts test/analytics.test.ts` and targeted `test/runLoop.test.ts` / `test/integration.test.ts` runs.
- Product precommit hook owns `pnpm check:fast` (`pnpm lint && pnpm typecheck && pnpm test:fast && pnpm test:system`); full product verification is `pnpm check` (`pnpm build && pnpm check:fast && pnpm test:e2e`).

## Alternatives Rejected

1. **Parsing `R3.review` prose heuristically to detect "no open objections" for the fast-path**
   - Rejected because `R3.review` is free-form Markdown under `## Findings`; heuristic prose detection ("no findings", "LGTM") is brittle and can silently drop subtle objections (recreating Observed Failure #1). Running `R3.plan-revise` + `R3.plan-verify` whenever any active `R3.review` exists or any ballot has non-empty `requiredChanges` is deterministic, pure over `CursorsState`, and guarantees no review objection can silently vanish.
2. **Reusing `ballot-escalation` / `revision-limit` owner-question kinds for `R3.plan-verify`**
   - Rejected because `applyOwnerAnswer` routes those kinds to `R6.revise` / `R6.ballot` under `gate-6-consensus` and forbids `retry` at round 3 because `R6.follow-up` auto-concludes code revision round 3. Distinct `plan-ballot-escalation` and `plan-revision-limit` kinds keep plan-verification owner controls isolated and safe.
3. **Bumping `RUNTIME_FORMAT_VERSION` from 4 to 5 or adding a separate `cursors.derived.planApproval` top-level slot**
   - Rejected because optional `approvedPlanSha` / `approvedPlanRound` on `planSelectionDerivedSchema` and optional `requiredChanges` on `acceptedResponseSchema` preserve 100% compatibility with existing format-4 runtimes (including mid-issue upgrades already past `R3.plan-ballot`) without breaking existing `DerivedState` consumers.
4. **Creating a separate revised-plan file path (e.g., `.plans/issue-<n>/plan-revised.md`) instead of updating `.plans/issue-<n>/plan.md`**
   - Rejected because `R2.plan`, `R3.plan-revise`, `R4.implement`, `R4.amend-ballot`, and `R7.finalize` cleanup already center on `.plans/issue-<n>/plan.md`, and exact commit SHA binding (`approvedPlanSha`) cleanly distinguishes R2 from round-1/round-2/round-3 revisions without proliferating files.
5. **Directly modifying tracked AGENTS.md in automated agent clones**
   - Rejected because agent clones hold `skip-worktree` on AGENTS.md with the clone-local overlay appended, and protocol rules forbid clearing `skip-worktree` or editing index flags. Updating `templates/product/AGENTS.protocol.md` updates the canonical protocol overlay installed into every clone, and `docs/coord-driver.md` documents the operator view.

## Risks and Mitigations

- **Risk: File paths cited inside `## Review Dispositions` while rejecting an objection leak into `approvedPaths`.**
  - Mitigation: Strip `REVIEW_DISPOSITIONS_HEADINGS` alongside `REUSE_SECTION_HEADINGS` in `extractApprovedPaths`, and state in both `R3.plan-revise` action instructions and `templates/product/AGENTS.protocol.md` that paths intended for modification must be listed in a file-list section above.
- **Risk: New agent-facing strings leak banned internal identifiers (`R3.*`, `gate-*`, `phase`, `step`, evidence IDs) and break `test/agentLanguage.test.ts`.**
  - Mitigation: Use plain outcome vocabulary ("plan", "plan review", "plan ballot", "revised plan", "plan verification ballot") in all task text, scaffolds, evidence diagnostics, and `templates/product/AGENTS.protocol.md`, verified by extending `test/agentLanguage.test.ts` to all 14 steps with bound inputs and correction blocks.
- **Risk: `R3.plan-revise` / `R3.plan-verify` bound documents fail to materialize under the shell guard (`git show` denied).**
  - Mitigation: Register `"revised-plan"`, `"plan-ballot"`, and `"plan-verification-ballot"` in `MATERIALIZED_MARKDOWN_KINDS` in `src/materializedInputs.ts` and verify materialized paths exist on disk in `test/runLoop.test.ts`.
- **Risk: Mid-issue crash between `R3.plan-ballot` / `R3.plan-verify` decision persistence and step advancement, or pre-upgrade format-4 runtime already at `R4.implement`.**
  - Mitigation: Make `applyApprovedPlanRevision` journal with deterministic `decisionId` deduplication and handle the already-persisted state in `src/machine.ts` before advancing; fall back to winning `R2.plan` in `selectedPlanSubmissions` only when `approvedPlanSha` is absent (pre-upgrade, `solo`, or fast-path).
- **Risk: Agent drop during `R3.plan-revise` or `R3.plan-verify` leaves stale revised plans or verification ballots in `cursors.accepted` / `cursors.acceptedResponses`.**
  - Mitigation: Extend `rederiveAfterDrop` in `src/ownerControls.ts` to clear `"R3.plan-revise"` and `"R3.plan-verify"` on plan-selection resets and cover it with a dedicated `test/runLoop.test.ts` test.
- **Risk: Strict `requiredChanges` schema changes break existing callers or `consensusBallotResponseSchema` `revise` fixtures.**
  - Mitigation: Default `requiredChanges` to `[]` in Zod response/artifact schemas, keep `requiredChanges` optional on `acceptedResponseSchema` and `writeAgentResponse` input types, forbid non-empty `requiredChanges` on `approve` for both consensus and plan-verification ballots, and enforce non-empty `requiredChanges` on `revise` specifically in `planVerificationBallotResponseSchema` / `planVerificationBallotArtifactSchema`.

## Conclusion

This plan closes the planning-side feedback gap symmetrically with the `R5` -> `R6` code review loop by adding structured `requiredChanges` across ballot schemas, scaffolds, and published evidence, introducing the bounded `R3.plan-revise` -> `R3.plan-verify` revision/verification gate with mandatory `## Review Dispositions` accounting in both `consensus` and `reviewed` profiles (no-op in `solo`), binding the approved revised plan commit SHA and its updated file map/scope hash into `R4.implement`, `R4.amend-ballot`, and `R6.revise`, and reinforcing architectural-preservation discipline across `templates/product/AGENTS.protocol.md`, `src/steps.ts`, and `src/orderScaffold.ts` while maintaining format-4 compatibility, restart/replay safety, and agent-facing language invariants.
