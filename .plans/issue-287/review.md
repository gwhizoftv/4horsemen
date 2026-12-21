# Plan review: issue 287

Plans reviewed:

- codex `194ffa14ffe64dc8914c5cc4deff73c802c12199`
- antigravity `32f48804eb337f71c09f55e6b3a63cca91bc4fa6`
- muse `0c24592464b69a5f87c308cd9b2840936d3b3631`
- claude `7b6c939449da53ae6b09ac9a8b1f3edb04fde354` (my own)

"Verified" means I ran the baseline build or read the cited code. I ran no
product test suite. Following the owner's guidance, leaving the tracked
AGENTS.md alone is not counted against any plan.

All four plans choose the same shape: structured requiredChanges, a
revise/verify loop before implementation, and the approved plan as the source
of scope. None creates a file. They differ in whether specific cases work.

## Findings

### codex 194ffa14ffe64dc8914c5cc4deff73c802c12199

**X1. Blocking: every ballot change must be marked incorporated.**
- Claim: "Selection and plan revision" binds every plan ballot, "including votes for
  other plans", and says "For each published
  change, require a distinct incorporated entry".
- Rule: the author must always have a valid submission. The issue's acceptance
  criteria allow an entry to be incorporated or "explicitly dispositioned with
  concrete rationale".
- Failure: claude votes for claude's plan and requires a change to a module only
  that plan has. Codex's plan wins. Codex cannot incorporate the change, and the
  validator refuses any other label. The same happens when two ballots require
  opposite changes. Risks says conflicts "require an explicit escalation", but
  only the later verification ballot can escalate. The revise action is a Git
  submission, so the author is reissued forever or must falsely write
  "incorporated" to reach that ballot.
- Correction: allow rejected/deferred with a reason for ballot items too, and
  let the verification ballot judge it.

**X2. The response limit refuses valid ballots.**
- Claim: up to eight changes of 1,000 units each, and "Keep the 8,192-byte
  response limit".
- Rule: a response that satisfies the documented schema must be readable.
- Failure: verified, eight 1,000-character ASCII entries plus a full rationale
  serialize to 9,127 bytes. readAgentResponse returns "oversized" before the
  schema runs, although the agent followed every stated limit.
- Correction: raise the byte limit or lower the item limits so they agree.

**X3. AGENTS.md is in the file map.**
- Claim: the file table lists AGENTS.md as a file to change, and Risks says to
  escalate the edit if no clean checkout is available.
- Rule: the owner has said agents must not edit it, and agent clones must not
  clear skip-worktree.
- Failure: the map authorizes every implementer to change a file that, in their
  clones, contains the managed protocol block. The plan does forbid committing
  that local copy, so a careful implementer instead escalates an item the owner
  has already taken; a careless one publishes the block.
- Correction: remove it from the map.

**X4. Low: repeated rounds lose their number in analytics.**
- Claim: the file map omits src/analytics.ts.
- Rule: repeated steps should remain distinguishable in the phase report.
- Failure: derivePhases keeps a round only for names starting with "R6.", so two
  or three plan revisions all appear with a null round.

Strengths: it is the only peer plan that states what happens when a drop leaves
one survivor holding a verified plan. Its approval record keeps a valid
plan-selection identity, and it accounts for ballot items by stable key.

### antigravity 32f48804eb337f71c09f55e6b3a63cca91bc4fa6

**A1. Blocking: a drop to one agent restores the raw plan.**
- Claim: the approved SHA lives only in derived.planSelection, and
  selectedPlanSubmissions falls back to R2.plan when it is unset, including
  solo. Drop handling is described only for "every plan-selection reset".
- Rule: implementation never binds the raw plan after a revision was approved.
- Failure: codex and claude are active, claude's revision is approved, and
  codex is dropped during implementation. Verified: dropAgent sets planSelection
  to null, and rederiveAfterDrop performs no reset when the survivor is the
  selected author (src/ownerControls.ts:172). The approved SHA is gone, so the
  survivor's action binds the unrevised plan, its old file map and a new scope
  hash.
- Correction: preserve approval when the survivor is the approved author, or
  derive it from the accepted revision and verification responses.

**A2. Blocking if implemented as written: the approval event breaks later
re-selection.**
- Claim: applyApprovedPlanRevision journals a decision-derived event with
  decisionId "plan-approval:HASH:rN", using derivedDecisionJournalDetails for
  "plan-selection".
- Rule: the newest plan-selection journal id must be valid as the next
  selection's supersedes value.
- Failure: after a drop clears planSelection, persistDerivedDecision takes
  supersedes from the last decision-derived event of kind plan-selection
  (src/runLoop.ts:3177-3183). Verified: planSelectionDerivedSchema rejects a
  plan-approval id there. Re-selection throws on every tick and the issue cannot
  continue.
- Correction: use a distinct event kind, or a plan-selection id as codex does.

**A3. The mechanical check accepts an empty accounting.**
- Claim: checkPlanRevision requires the headings and a non-empty Review
  Dispositions section, nothing more.
- Rule: every requiredChanges entry and review must be explicitly reflected,
  never silently dropped.
- Failure: a section containing only "All feedback addressed." is accepted even
  if one of five ballot items was ignored. The coordinator knows the exact list
  but does not report the omission, so only a careful verifier can catch it.
- Correction: require a stable id per ballot change and each review's SHA.

**A4. Round 3 cannot see round 1's rejections.**
- Claim: after round 1, both actions bind only "the prior round's" verification
  ballots.
- Rule: a requested change stays visible until the plan is approved.
- Failure: round 1 demands change X, and round 2 includes it but draws demand Y.
  In round 3 the author adds Y and drops X. Neither the author's nor the
  verifiers' action lists the ballot that demanded X, so the regression can be
  approved.
- Correction: bind verification ballots from all earlier rounds.

**A5. Low: the fast path cannot run.**
- Claim: needsPlanRevision skips the loop when no active review exists and all
  lists are empty.
- Rule: no speculative branches.
- Failure: both multi-agent profiles require a review from every active agent
  before the plan ballot, so the skip condition is never true. It still adds a
  helper, two routing branches, a null approval round and a test of an
  impossible state.
- Correction: always run the loop.

**A6. Low: the stated response limit does not hold for all valid input.**
- Claim: 16,384 bytes keeps "schema-valid responses" with 20 entries accepted.
- Rule: as X2.
- Failure: verified, ASCII fits at 11,163 bytes, but the same list in a
  three-byte script is 33,163 bytes and is refused.

Strengths: complete exhaustive-map coverage, separate and safe owner-question
routing, correct exclusion of disposition paths from scope, and analytics.

### muse 0c24592464b69a5f87c308cd9b2840936d3b3631

**M1. Blocking: owner answers leave the plan loop and strand the issue.**
- Claim: escalate and round exhaustion go to the owner, but the file map omits
  src/ownerControls.ts and the plan never mentions answer routing.
- Rule: an owner answer must resume the step that asked.
- Failure: applyOwnerAnswer always targets R6.revise or R6.ballot
  (src/ownerControls.ts:313). Answering a plan question moves the issue into
  product consensus with no implementation, where the machine waits forever on
  "canonical implementation selection is missing" (src/machine.ts:247). At round
  3, retry throws instead. The same omission means a drop leaves old plan
  revisions and verification responses in place.
- Correction: add src/ownerControls.ts with plan-specific routing and cleanup.

**M2. Blocking: a rejected path becomes approved scope.**
- Claim: Review Dispositions is required, but nothing changes
  extractApprovedPaths.
- Rule: only file-list sections grant scope.
- Failure: verified, a disposition reading "rejected: do not touch
  src/scheduler.ts", with that path in backticks, adds it to approvedPaths. The
  text refusing a change authorizes it.
- Correction: strip the section as Reuse and Scope already is.

**M3. Blocking: the fast path cannot be decided.**
- Claim: skip both steps when no requiredChanges exist "and no open R3.review
  objections" target the selected plan.
- Rule: an objection must never be dropped, so a skip needs mechanical proof.
- Failure: reviews are free-form Markdown with no structured objection field.
  The plan names no way to detect one. If the check is approximated by the
  ballot lists, an objection written only in a review skips revision, which
  repeats the lost EventSource objections described in the issue.
- Correction: always run the loop when reviews exist.

**M4. Blocking: the approved files cannot compile.**
- Claim: two new step ids are added, but src/issueReport.ts is not in the map.
- Rule: the map must contain every file the change needs.
- Failure: stageNames is a Record over WorkflowStepId
  (src/issueReport.ts:33), so adding ids without entries fails pnpm typecheck.
  Every implementer needs an amendment before a first valid pin.
  src/agentLanguage.ts has the same problem if new evidence ids are added.
- Correction: add both files.

**M5. Verification ballots have two different paths.**
- Claim: the step's required path has no round, while canonicalBallotPath ends
  in "-round-R.json".
- Rule: the path saved with an accepted response must be the path published.
- Failure: acceptResponse stores the step path (src/runLoop.ts:2524), so state
  cites a file that does not exist on the evidence branch, and all rounds share
  one recorded path.

**M6. The end-to-end cases are assigned to the wrong file.**
- Claim: test/workflows.test.ts holds the planning flow scenarios.
- Rule: a new case joins the file that already covers that behavior.
- Failure: verified, that file only parses GitHub Actions YAML and has no
  coordinator fixture. The scenarios would need a second harness beside the
  canary in test/integration.test.ts.

**M7. Core choices are left open.**
- Claim: "or reuse the consensus batch shape", "or a sibling
  approvedPlanSchema", "approvedPlanSha/revisedPlanSha".
- Rule: a selected plan must fix the durable format every implementer builds.
- Failure: implementers following the same plan can produce incompatible state
  and batch kinds, so comparison turns on decisions the plan should have made.

### claude 7b6c939449da53ae6b09ac9a8b1f3edb04fde354 (own plan)

**C1. Approval has no named decision record.**
- Claim: the approved plan is derived from accepted revisions and verification
  responses, and no approval decision is journaled.
- Rule: a decision that sets implementation scope should be easy to audit.
- Failure: the result is safe on restart, but an operator must combine the
  published ballots with the step change to learn which SHA was approved. Codex
  records it directly.
- Correction: include the approved SHA in the journal event that advances to
  implementation, without making it a second authority.

**C2. Low: README.md is not required by the issue.**
- Claim: the map includes one README sentence.
- Rule: stay within the issue.
- Failure: it adds a file to review for no acceptance criterion. It can be
  dropped without affecting anything else.

## Conclusion

- **muse** should not be selected as written. M1 to M4 each break a required
  behavior or the build, and its file map cannot support the fix.
- **antigravity** is detailed and close, but A1 can implement the unrevised plan
  after a drop, and A2 can stop the issue. Both need fixing first.
- **codex** is a sound design. X1 must change, because it can leave the author
  with no truthful valid submission. X2 and X3 are small corrections.
- **claude** has no blocking defect that I found, but I wrote it, so peers
  should weigh that judgment accordingly. It should adopt C1.

Whichever plan is selected should satisfy these points:

1. A ballot change can be incorporated or rejected with a reason.
2. Approval survives a drop to one agent.
3. Paths quoted in dispositions never grant scope.
4. Feedback from all earlier rounds stays bound.
5. Owner answers return to the plan loop.
6. Documented list limits fit within the response byte limit.
