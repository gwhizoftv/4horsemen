# Issue 287 — Verify the selected plan before implementation

In reviewed and consensus runs, a plurality chooses the author and starting plan. Every active agent then verifies the revised plan before anyone implements it. Always run this review cycle, even with empty change lists. A review can contain a blocking finding that nobody repeated on a ballot. Solo keeps its existing sequence.

## Exact File List to be changed or deleted

Change the following existing files. No deletions.

| File | Change |
| --- | --- |
| `src/protocol.ts` | Share bounded change-list validation across private responses and published ballots. Add the strict plan verification response, published artifact, discriminator and types. |
| `src/ballotResponse.ts` | Dispatch verification by disposition, limit eligibility checks to choice ballots and preserve compatibility for callers writing responses with omitted defaults. |
| `src/ballotPublication.ts` | Carry change lists through the canonical builders. Add the verification batch kind, mapping, path, round, message and evidence citations. |
| `src/steps.ts` | Define the two actions, evidence IDs, participants, profile order, ballot classification, rounds, decision and observation fields, and preservation guidance. |
| `src/state.ts` | Extend strict workflow, evidence, response, batch and derived selection schemas. Keep format 4 readable. |
| `src/machine.ts` | Route selection, revision, verification, publication, approval and owner questions, including resumed decisions. |
| `src/runLoop.ts` | Carry accepted changes, bind feedback, persist approval, select the approved submission for scope and handle replay. |
| `src/ownerControls.ts` | Route plan answers and invalidate superseded work on roster changes. |
| `src/materializedInputs.ts` | Export the two new ballot document kinds in the existing input packet. |
| `src/evidence.ts` | Validate revised plans and disposition coverage, and exclude disposition-only path mentions from scope. |
| `src/orderScaffold.ts` | Render change lists, revision accounting, verification rules and architecture guidance. |
| `src/agentLanguage.ts` | Register both new evidence IDs in the banned list and the exhaustive map of readable subjects. |
| `src/issueReport.ts` | Give both new actions readable names in the exhaustive stage map without exposing responses. |
| `templates/product/AGENTS.protocol.md` | Update the installed implementation discipline, plan revision rules and private ballot instructions. |
| `AGENTS.md` | Align the tracked plan headings, revision and verification instructions and architectural guidance with the installed protocol. Respect the managed overlay as described below. |
| `docs/coord-driver.md` | Document profile sequences, ballot limits, evidence paths, rounds, recovery, approval authority and amendments. Distinguish plan exhaustion from product closeout. |

Extend existing tests in `test/protocol.test.ts`, `test/ballotResponse.test.ts`, `test/ballotPublication.test.ts`, `test/evidence.test.ts`, `test/machine.test.ts`, `test/runLoop.test.ts`, `test/cli.test.ts`, `test/orderScaffold.test.ts`, `test/agentLanguage.test.ts` and `test/integration.test.ts` as detailed below.

## Exact file list to be created

None. The coordinator will publish one verification ballot per agent and round on its existing evidence branch at `.plans/issue-<n>/plan-verify-<agent>-round-<r>.json`. These are runtime outputs. The author revises the existing `.plans/issue-<n>/plan.md` on their own issue branch.

## Reuse and Scope

### Ballots and publication

Use a shared Zod array for `requiredChanges`. Allow up to eight ordered strings, trim each, reject blanks, and apply the existing `rationaleSchema` limit of 1,000 non-whitespace UTF-16 units per item. Keep the 8,192-byte response limit. Default omitted lists to empty for existing choice and consensus responses and old published artifacts. New canonical ballots always include the array. Keep amendment schemas and scaffolds unchanged by applying the field outside `commonPublishedBallotFields`.

| Judgment | Rule |
| --- | --- |
| Plan or comparison choice | Keep eligible choice and rationale. List every concrete condition of acceptance, including when choosing one's own work. |
| Product consensus | Forbid changes on approve. Support changes on revise and escalate, retaining compatibility with existing rationale-only revisions. |
| Plan verification | Require approve, revise or escalate plus rationale. Approve requires an empty list, revise requires at least one change, and escalation can describe a conflict with no proposed fix. |

Render an empty array in each applicable private scaffold, describe the limits and prompt for concrete conditions separately from the rationale. Retain the action UUID and strict field checks. Enforce the same disposition rules on published artifacts. Use Zod input types for `writeAgentResponse` and parsed output types for `parseBallotResponse`, including the separate amendment shape.

Pass the normalized array through `EvidenceObservation`, the accept-response decision, `acceptResponse`, `acceptedResponseSchema`, `BallotAcceptedSemantics` and `buildBallotBatchFileMap`. Read absent legacy cursor lists as empty. Preserve the archive and digest of the exact submitted bytes. Keep change text out of status, diagnostics shared with others and journal summaries.

Add a distinct `plan-verify-ballot-batch` and protocol-v2 `plan-verify-ballot` with round, exact revised plan citation, original plan ballot and review citations, prior verification citations, judgment and normal provenance. Align `canonicalBallotPath` and the step's publication path. Reuse `prepareBallotBatch`, sorted citations, response digests, roster ordering, canonical serialization and the frozen evidence outbox. Use `isBallotStep` and `ballotBatchKindForStep` in all dispatch, pending and publication checks, including the run loop's explicit allowlist. Preserve existing comparison and consensus paths and their feedback bindings.

### Selection and plan revision

Insert R3.plan-revise and R3.plan-verify under gate-3-selection in both multi-agent sequences and the machine's global order. Extend `roundForStep` and both advance paths, including `applyDerivedPlanSelection` and the ordinary successor after a persisted selection. Start at round 1. Reuse the single-reviser participant mode with the active winner from the first selected agent. Require a current roster and eligible winner before dispatch so the generic first-agent fallback cannot choose the author. Verification uses all active agents, including the author, with private responses and no eligible choices.

In `deriveBoundInputsBase`, bind one selected-plan for revision, initially the winner's accepted R2.plan and subsequently that author's accepted preceding revision. For verification bind the current revised plan instead. For **both** actions include every active accepted review and every published plan ballot, including votes for other plans. From round two include the published verification feedback from each earlier round so earlier requests stay visible. Generalize `consensusBallotInputs` to project the matching batch commit and per-agent paths with explicit plan-ballot and plan-verify-ballot kinds. Reuse `acceptedAt`, `publishedBallotBatch` and `inputFromSubmission`. Require complete active sets and exact round, author, paths and response identities before dispatch. Never substitute a partial packet of citations or an older batch. Use the existing materializer and action renderer for initial orders, refresh and reissue.

Reuse `checkPlan` and `extractApprovedPaths` in `evaluateEvidence`. Require a fresh descendant of the bound plan, all ordinary sections and a nonempty map. Only revisions also require a nonblank `## Review Dispositions` section. Have the scaffold supply the exact `computeInputSetHash` of the revision inputs to echo there, so an old revision cannot answer a different request. Check the section body up to the next sibling or parent heading. A heading, whitespace, fenced example or following section alone cannot satisfy it.

* For each published change, require a distinct incorporated entry keyed by source ballot agent, evidence SHA and one-based item number, pointing to the changed design, file list or test. Derive the expected keys in `buildOrder` from the matched batches and accepted lists and pass them to the scaffold and validator. Keep keys stable across retries. Do not print private response text.
* For each bound review require its author and SHA with a separate entry per relevant finding. Each gives the finding reference and either **incorporated** with a location or **rejected/deferred** with a concrete reason and applicable boundary or test. Allow an explicit no-applicable-findings statement for a review with none. Check source coverage, labels and nonblank details mechanically. Verifiers read the original reviews and check every finding, including omitted or misclassified ones. Free prose cannot establish semantic completeness mechanically.
* Exclude the entire disposition section and nested headings using `stripSections` alongside the reuse aliases. Put real additions and removals in the file map. Rejected path examples must grant no authority. Store the resulting paths on the accepted Git submission keyed by step, author and round.

### Verification, recovery and scope

Close each ballot only after one valid response per active agent and successful publication matching the ordered roster, round, action IDs and digests. Check the verification batch's `computeBallotBatchInputSetHash` against the actual bound inputs and ordered responses before approval. Reuse the persisted `maxRevisionRounds` independently for planning. Escalate takes precedence over revise. A revise below the cap opens the next revision. Any objection at the cap or explicit escalation requires an owner answer. Only unanimous approval advances. Plan exhaustion never invokes the product follow-up or terminal-question retirement rules.

Route `applyOwnerAnswer` by the persisted question's current ballot step and round. Retry clears only that verification round's responses and stale orders, preserving published history, and reissues fresh IDs against the same plan. Revise retains the feedback and advances one round when below the cap. Allow retry or abandon at the cap, never a fourth revision or owner approval. Preserve idempotent answers, guidance reset, pause and hold behavior, and existing product rules.

On unanimity emit a derive-plan-approval decision. Persist a second plan-selection decision with a distinct content hash. Keep the plurality winner and original citations, add active reviews, the accepted plan revision and published verification citations, and include the round in `computeDerivedInputSetHash`. Store `approvedPlanSha` and the approved round together in the superseding selection. Reuse `persistDerivedDecision`, `derivedDecisionJournalDetails` and the existing decision identity check. Replay from a journal-only append deduplicates by ID. Replay after cursor replacement advances from the matching approval without deriving again. Preserve partial responses, retry the exact frozen publication SHA, and reset the round to null on entry to implementation.

Factor one resolver for the approved submission. Use it in `selectedPlanInputs`, R4.implement bindings, `approvedPathsForOrder` and `resolveApprovedPaths`. Match author, revision round and approved SHA. Prefer re-extraction at that pin, falling back only to its own frozen paths. Existing `scopeHashFor`, `beginAmendment` and `approvedAmendments` then share that identity. R4.amend-ballot cites the approved plan from the pending request. A prior plan's amendments cannot survive replacement, even with identical plan text. Retain the single product parent from `revisionProductInputs` for R6.revise. Reviewed still assigns only the winner to implement. Consensus assigns everyone.

Mark new selections explicitly pending with null approval fields. Refuse implementation with pending or inconsistent approval. Reserve absent fields for pre-upgrade format-4 runs already past selection with no revision evidence. Old runs still choosing a plan enter revision. Solo uses its own original plan.

In `rederiveAfterDrop`, invalidate dependent revisions, verification responses, open questions, pending batches and downstream work when reselecting, even if the winner repeats. Retain published history and valid original votes. Rebuild the reduced plan batch before restarting revision. Preserve the existing sealed final-product exception. With one survivor, keep an already verified plan belonging to that survivor when continuing its approved work. Otherwise retire superseded work and resume solo on that agent's own plan.

### Architecture and instructions

Share one preservation rule in `BUILD_DISCIPLINE_NOTE`, the plan choice task and the planning, review and comparison branches of `markdownHeadingScaffold`. Preserve working concurrency models, workers and queues, lock hierarchy, scheduling order and public lifecycles unless the issue explicitly requires change or a concrete baseline failure demonstrates necessity. Ask reviewers to flag speculative replacements. Mirror the rule in the installed protocol. Use normal agent vocabulary and keep internal IDs in operator documentation. Reuse `renderAgentsProtocolBlock` and `renderAction` without changing installation, shell guards, hooks, scheduling or dependencies.

## Tests

Extend existing cases and fixtures. Avoid a second integration harness.

1. In `test/protocol.test.ts`, `test/ballotResponse.test.ts` and `test/ballotPublication.test.ts`, extend the strict response and canonical provenance tables for defaults, trimming, invalid items/count/length, approve restrictions, verification revise, unchanged amendments, and deterministic publication with exact citations and ordered changes. Update old exact-object expectations.
2. In `test/evidence.test.ts`, use the existing `order`, `mirror` and plan fixture. Reject a stale base or input hash, empty or missing dispositions, skipped changes and missing review coverage. Accept a justified rejection and prove a quoted rejected path stays excluded. Keep ordinary plan aliases working.
3. In `test/machine.test.ts`, reuse `initialCursors`, `accepted`, `acceptedResponseFixture` and `publishedBallotBatchFixture`. Cover both profiles, a non-first winner, empty change lists with reviews, incomplete or stale batches, escalation precedence, exhaustion, approval and unchanged solo routing. Extend owner-answer and drop cases in `test/cli.test.ts` to verify scoped retry, next-round routing and invalidation without affecting product ballots.
4. In `test/runLoop.test.ts`, extend the journal-before-cursor and brace-expanded scope cases. Seed complete review evidence and change the immediate post-selection expectation to revision. Assert both restart boundaries, prior feedback binding, the approved SHA on fresh and reissued work, changed and removed paths, a changed scope hash for identical text at a different pin, and exclusion of stale amendments in implementation and product revision.
5. In `test/orderScaffold.test.ts` and `test/agentLanguage.test.ts`, extend the existing scaffold assertions and `renderEveryStep` fixture. Check rendered private JSON, disposition instructions, preservation wording in the actual actions and installed protocol, and the banned-term scan.
6. In `test/integration.test.ts`, extend the four-agent canary with `currentOrder`, `submit`, `respond` and the bare mirror. Require a file change and a separate review objection. Verify exported documents against pinned bytes, reject round one by private revise, restart after partial voting, revise again and approve. Check cursor and canonical arrays, round-specific evidence, and that every implementation binds only the second plan with the revised map. Continue through the existing amendment, product revision and finalization assertions.

During development run `pnpm run test:fast test/protocol.test.ts test/ballotResponse.test.ts test/ballotPublication.test.ts test/evidence.test.ts test/machine.test.ts test/runLoop.test.ts test/orderScaffold.test.ts test/agentLanguage.test.ts` and `pnpm run test:system test/cli.test.ts`. The product hooks own `pnpm run check:fast` and `pnpm run test:e2e`. The coordinator owns `pnpm run check` at the approved pin.

## Alternatives Rejected

Parsing prose to decide when to skip revision can miss objections. Binding raw feedback only at implementation makes each implementer resolve the same disputes independently. Reusing the product consensus decision would allow its third-round closeout to authorize an unapproved plan. The existing publication and decision machinery supports a separate plan judgment without another service or configuration option.

## Risks and Mitigations

* Conflicting stipulations require an explicit escalation. A rejected finding cannot excuse an unimplemented mandatory change. Reviewers must request revision for missing accounting or ineffective fixes.
* The managed clone has skip-worktree set on its root agent instructions. Deliver the installed guidance through the protocol template. Apply the tracked documentation change only through a clean, overlay-free checkout authorized for that change. If unavailable during implementation, escalate the tracked edit to the owner. Never clear index flags, remove the managed block or commit its local copy.
* A restart or drop can leave historical batches at the same round. Match published evidence by exact inputs and response identities. Keep the original immutable history and grant no scope from stale decisions.

## Conclusion

Implementation starts from one verified plan commit. Its disposition record explains how the author handled every stipulation and objection, and its file map controls implementation, amendments and product revision. Solo behavior and the existing product review limit remain intact.
