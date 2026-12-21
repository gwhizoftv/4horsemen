## Comparison

Bound implementation pins audited against issue `#287` and the selected plan (`.plans/issue-287/plan.md`):

- `codex`: `bb13d8120dad5699628d4b5313ac2f0615042502`
- `claude`: `a3122b21dd136de34712ecde4599e3c35a8fd241`
- `antigravity`: `991f9e942a299f380239c852e9b9e0b5ec9cf6b6`

All three pins implement the core feature set (`requiredChanges` on plan/comparison/consensus/plan-verify ballots, bounded `R3.plan-revise` / `R3.plan-verify` loop, `## Review Dispositions` validation without leaking rejected paths into `approvedPaths`, materialized ballot/revision inputs, owner escalation answers, analytics round tracking, and updated protocol/operator docs) with zero new files and zero out-of-scope product paths.

---

### `codex` (`bb13d8120dad5699628d4b5313ac2f0615042502`)

#### Strengths
- Stays close to the selected plan's data model by deriving approved plan authority from durable `R3.plan-revise` submissions and published `plan-verify-ballot-batch` / `acceptedResponses` rather than duplicating `approvedPlanSha` on `planSelection`.
- Strongest state-machine precondition guards (`src/machine.ts:276-289`): waits if the prior plan/revision, published `R3.plan-ballot` batch, or any prior round's published `R3.plan-verify` batch is missing, and includes `sameRoster` in the pending-batch check (`src/machine.ts:300`).
- Cleanest Markdown section stripping in `src/evidence.ts:127-164, 334-357`: strips `## Review Dispositions` before `checkPlan`, rejects duplicate `## Review Dispositions` sections, ignores fenced code blocks inside dispositions, and handles CRLF line endings.
- Preserves an already-published unanimous plan approval across a 2→1 drop occurring during `R3.plan-verify` before `advance-step` (`src/ownerControls.ts:179-182`).
- Updates all 28 approved files including `README.md`, and renders `requiredChangeIds` in both `R3.plan-revise` and `R3.plan-verify` scaffolds.

#### Findings

1. **`src/ballotResponse.ts:27` (and `src/orderScaffold.ts:181`, `docs/coord-driver.md:662`)**
   - **Rule**: `RESPONSE_MAX_BYTES` must fit every schema-valid ballot payload (up to 16 `requiredChanges` entries of 1,000 non-whitespace UTF-16 code units plus a 1,000-unit `rationale`) under any valid JSON encoding, so a schema-valid ballot is never refused solely as oversized.
   - **Failure**: `RESPONSE_MAX_BYTES` is capped at `65536` (`src/ballotResponse.ts:27`). Any valid JSON serializer emitting ASCII `\uXXXX` escapes (6 bytes per BMP code unit) encodes 17,000 non-whitespace code units into >102,000 bytes (and even unescaped text with whitespace padding exceeds 64 KiB because `rationaleNonWhitespaceUtf16Length` strips whitespace). `readAgentResponse` rejects such schema-valid ballots with `{ status: "oversized" }`. `test/ballotResponse.test.ts:47` only writes raw 3-byte UTF-8 (`"表"`, ~48 KiB) and misses the escaped-JSON case.
   - **Illustrative test**: Write a schema-valid `R3.plan-verify` response with `rationale` and 16 `requiredChanges` entries of `"\u8a08".repeat(1000)` serialized using `\u8a08` escapes (~102 KiB), call `readAgentResponse(path, paths.issueRoot)`, and assert `status === "read"`.

2. **`src/evidence.ts:338`**
   - **Rule**: Every `await` mirror call inside `evaluateEvidence` must be followed by `assertAuthority()` before returning an observation so a concurrent owner pause, drop, or state-revision change aborts evaluation immediately (matching lines 307, 319, 324).
   - **Failure**: `plan-revision-published` awaits `mirror.isAncestor(prior.commitSha, submissionSha)` at line 338 without calling `assertAuthority()` afterward. Direct callers of `evaluateEvidence` receive `{ status: "satisfied" }` even when authority was revoked while the Git ancestry check was in flight.
   - **Illustrative test**: Call `evaluateEvidence` for `R3.plan-revise` with a `mirror.isAncestor` stub that triggers authority revocation and an `assertAuthority` callback that throws `StateConflictError`; assert `evaluateEvidence` rejects instead of returning `{ status: "satisfied" }`.

3. **`src/orderScaffold.ts:137` and `src/runLoop.ts:2352, 2400, 2610`**
   - **Rule**: Avoid duplicating instruction prose across `steps.ts` and `orderScaffold.ts`, and avoid refactoring unrelated retirement lifecycles outside the selected plan.
   - **Failure**: `src/orderScaffold.ts:137` appends a second paraphrased preservation paragraph to `R2.plan` and `R3.plan-revise` even though `BUILD_DISCIPLINE_NOTE` (`src/steps.ts:74`) already includes verbatim `PRESERVATION_NOTE` in both tasks. Additionally, `src/runLoop.ts:2352, 2400, 2610` refactors ordinary `accept()` and `acceptResponse()` file cleanup into `amendmentRetirements` (`retireActions`), which is outside the selected plan's scope. Minor: `src/machine.ts:204, 318` reuses generic `"ballot-escalation"` / `"revision-limit"` owner-question kinds, reporting `"at revision round N"` rather than distinguishing plan verification escalations from `R6.ballot` in journal/status output.

---

### `claude` (`a3122b21dd136de34712ecde4599e3c35a8fd241`)

#### Strengths
- Most concise, minimal implementation of its own selected plan: no extra `approvedPlanSha` state slot or extra machine decision type, shared `isRevisionLoopStep` helper reused by both `src/steps.ts` and `src/analytics.ts`, and `RESPONSE_MAX_BYTES = 131_072` with an explicit worst-case `\u8a08`-escaped test (`test/ballotResponse.test.ts:89-97`).
- Distinct `"plan-ballot-escalation"` and `"plan-revision-limit"` owner-question kinds, clean `assertAuthority()` after `mirror.isAncestor` (`src/evidence.ts:345`), and clean non-duplicated `orderScaffold.ts`.

#### Findings

1. **`src/evidence.ts:341`**
   - **Rule**: Required plan sections (`Exact File List`, `Reuse and Scope`, `Tests`, `Alternatives Rejected`, `Risks and Mitigations`, `Conclusion`) must be checked against the plan body with `## Review Dispositions` stripped, not the raw blob.
   - **Failure**: `evaluateEvidence` calls `checkPlan(blob)` on the unstripped `blob` (`src/evidence.ts:341`). A revised plan that omits `## Conclusion` (or `## Tests`) from the plan itself but includes a `### Conclusion` (or `### Tests`) subheading inside `## Review Dispositions` passes `checkPlan(blob)` and is wrongly accepted.
   - **Illustrative test**: Submit a revised plan for `R3.plan-revise` that omits `## Conclusion` from the plan body and places `### Conclusion` only inside `## Review Dispositions`; assert `evaluateEvidence` returns `status: "rejected"` mentioning the missing `Conclusion` section.

2. **`src/machine.ts:235-286` (and `src/ballotPublication.ts:368`)**
   - **Rule**: `decide()` must guard `R3.plan-revise` against a missing prior plan (`R2.plan` in round 1; `R3.plan-revise` round `r - 1` in round `r > 1`) and guard `R3.plan-verify` against a missing current-round `R3.plan-revise` submission (returning `wait`), and pending-batch waits must match `sameRoster(batch.activeRoster, cursors.activeRoster)` (consistent with `R4.amend-ballot` at `src/machine.ts:169`).
   - **Failure**: When `issueCursor` is at `R3.plan-verify` round 1 without an accepted round-1 `R3.plan-revise` submission in `cursors.accepted`, `decide()` dispatches `prepare-action` to every active agent with zero `plan-revision` bound inputs (`src/runLoop.ts:689-694`). Once votes arrive, `buildBallotBatchFileMap` calls `planVerifyBallotArtifactSchema.parse({ ..., revisedPlan: citationsFromBoundInputs(input.boundInputs, "plan-revision")[0] })` (`src/ballotPublication.ts:368`) with `revisedPlan: undefined`, throwing a Zod runtime error instead of waiting cleanly. Similarly, `R3.plan-revise` round 2 with a missing round-1 revision dispatches an action with no bound `selected-plan`.
   - **Illustrative test**: Call `decide({ start, cursors })` with `issueCursor: { stepId: "R3.plan-verify", gateId: "gate-3-selection", round: 1 }`, a current `planSelection`, and no `R3.plan-revise` entry in `cursors.accepted`; assert it returns `[{ type: "wait", ... }]` instead of `prepare-action`.

3. **`src/ownerControls.ts:175-180, 250-265` (with `src/state.ts:1616` and `src/runLoop.ts:392-398`)**
   - **Rule**: On a 2→1 drop where the surviving agent is the selected plan author, (a) a revision whose unanimous approval batch was already published must stay in force (matching `docs/coord-driver.md:645-647`), and (b) if the revision was not yet approved, leaving `R3.plan-revise` / `R3.plan-verify` for solo `R4.implement` must clear stale local `complete` markers and unapproved drafts.
   - **Failure**: When `activeRoster = ["codex", "claude"]` with `priorPlan.selectedAgents = ["codex"]` and `dropOwnerAgent(paths, "claude")` runs while `issueCursor.stepId === "R3.plan-verify"` after unanimous approval publication (before `advance-step`), `dropAgent` (`src/state.ts:1616`) removes `claude`'s `R3.plan-verify` response because `response.stepId === cursors.issueCursor.stepId`. Because `rederiveAfterDrop` (`src/ownerControls.ts:175-180`) takes no branch when `priorPlan.selectedAgents[0] === next.activeRoster[0]`, `planRevisionApproved` (`src/runLoop.ts:392-398`) fails to find `claude`'s response in `acceptedResponses` and returns `false`, silently reverting the already-approved revised plan to `R2.plan`. When the draft is unapproved, skipping `resetTo` also leaves `runtime.complete` uncleared (`src/ownerControls.ts:258-265` never calls `clearCompletion`) and leaves `issueCursor` on `R3.plan-revise`/`R3.plan-verify` until a later normalization tick.
   - **Illustrative test**: Seed a 2-agent issue (`["codex", "claude"]`) at `R3.plan-verify` round 1 with an accepted `codex` revision, two `approve` responses, and a published `plan-verify-ballot-batch`; call `dropOwnerAgent(paths, "claude")` and assert `selectedPlanInputs(dropped)[0]?.commitSha` equals the approved revision SHA (not the `R2.plan` SHA).

4. **`src/runLoop.ts:376-384`**
   - **Rule**: `requiredChangeIds` rendered in `R3.plan-revise` should follow deterministic published-batch / active-roster order rather than response arrival order.
   - **Failure**: `requiredChangeIdsFor` iterates `acceptedResponsesAt(...)` directly in arrival order, so identical published ballot sets whose responses arrived in different orders render different `requiredChangeIds` ordering in `action.md`.

5. **`README.md:29-30` and `src/state.ts:708`**
   - **Rule**: Complete every file committed in the approved plan (`README.md` workflow item 2) and validate persisted `acceptedResponseSchema.requiredChanges` with `requiredChangesSchema`.
   - **Failure**: `README.md` was omitted completely (`README.md:29-30` still omits the plan revision/verification gate despite the selected plan naming it explicitly), and `src/state.ts:708` validates `acceptedResponseSchema.requiredChanges` only with `z.array(z.string().min(1)).optional()`, accepting blank/whitespace-only entries or >16 entries if loaded from malformed state. Minor: `src/ownerControls.ts:342` also omits `evidenceId` in `replaceCursor` after owner `retry`/`revise`.

---

### `antigravity` (`991f9e942a299f380239c852e9b9e0b5ec9cf6b6`)

#### Strengths
- Raises `RESPONSE_MAX_BYTES = 131_072` (`src/ballotResponse.ts:32`) with a worst-case 6-byte `\u2014`-escaped test (`test/ballotResponse.test.ts`), matching `docs/coord-driver.md` and `src/orderScaffold.ts`.
- `checkPlanRevision` (`src/evidence.ts:196-216`) runs `checkPlan(kept)` on `partitionMarkdownSections` with `## Review Dispositions` stripped, fails closed if `priorPlan` is absent, checks both `priorPlan` and `baselineSha` ancestry, and calls `assertAuthority()` after async mirror calls (`src/evidence.ts:379-395`).
- Guards missing prior plan / missing current-round revision in `src/machine.ts:257-274` and checks `sameRoster` in the pending-batch wait (`src/machine.ts:320-328`).
- Derives `requiredChangeIds` in canonical published-batch roster order (`src/runLoop.ts:376-413`), uses distinct `"plan-ballot-escalation"` / `"plan-revision-limit"` question kinds, updates all 28 planned files (including `README.md`) without duplicating `PRESERVATION_NOTE`, and verifies published `requiredChanges` blobs across all four ballot kinds plus `R4.amend-ballot` binding in `test/ballotPublication.test.ts` and `test/integration.test.ts`.

#### Findings

1. **`src/state.ts:612-622`, `src/steps.ts:497`, `src/machine.ts:375-378`, `src/runLoop.ts:3315-3367`, `src/ownerControls.ts:184-224`**
   - **Rule**: Follow the selected plan's architecture and avoid storing a second mutable approval record (`approvedPlanSha` / `approvedPlanRound`) on `planSelection` when durable `R3.plan-revise` submissions and published `plan-verify-ballot-batch` / `acceptedResponses` already establish approval.
   - **Failure**: Adding `approvedPlanSha`/`approvedPlanRound` plus an `approve-plan-revision` machine decision introduces an extra state transition between `publish-ballot-batch` and `advance-step`. If the coordinator pauses or crashes after publishing a unanimous `plan-verify-ballot-batch` in a 2-agent issue (`["claude", "codex"]`) before `applyApprovedPlanRevision` runs, `priorPlan.approvedPlanSha` is still `undefined`; a subsequent 2→1 drop of `codex` enters `else if (inPlanLoop)` (`src/ownerControls.ts:200`) and discards the already-approved revision back to `R2.plan`. Furthermore, restoring `priorPlan` verbatim on a 2→1 drop (`src/ownerControls.ts:189-195`) leaves `derived.planSelection.activeRoster` naming the 2-agent roster while `cursors.activeRoster` has 1 agent (relying on `needsPlanSelectionDerive` skipping `"solo"`), and adds unnecessary schema/journal/drop-restoration complexity explicitly rejected in `.plans/issue-287/plan.md` (`## Alternatives Rejected`).
   - **Illustrative test**: Seed a 2-agent issue (`["claude", "codex"]`) at `R3.plan-verify` round 1 with an accepted `claude` revision, two `approve` responses, a published `plan-verify-ballot-batch`, and `approvedPlanSha: undefined`; call `dropOwnerAgent(paths, "codex")` and assert `selectedPlanInputs(dropped)[0]?.commitSha` equals the approved revision SHA rather than `R2.plan`.

2. **`src/machine.ts:257-274`**
   - **Rule**: Before preparing `R3.plan-revise` or `R3.plan-verify`, `decide()` should verify that the bound `plan-ballot-batch` (and any prior round's `plan-verify-ballot-batch`) is published, not only that the prior plan/revision commit exists.
   - **Failure**: If state reaches `R3.plan-revise` round 2 with an accepted round-1 revision but without a published round-1 `plan-verify-ballot-batch`, `decide()` still emits `prepare-action` (`src/machine.ts:257-268`), causing `planFeedbackInputs` and `requiredChangeIdsFor` (`src/runLoop.ts:365-413`) to omit round 1's verification ballots and `[verification-1:...]` IDs so the author can pass without answering round 1's required changes.
   - **Illustrative test**: Call `decide({ start, cursors })` at `R3.plan-revise` round 2 with accepted round-1 `R3.plan-revise` and published `plan-ballot-batch` but no published round-1 `plan-verify-ballot-batch`; assert `decide` returns `[{ type: "wait", ... }]` instead of `prepare-action`.

3. **`src/evidence.ts:132-216`, `src/machine.ts:67-79`, `src/orderScaffold.ts:213-218`, `src/ownerControls.ts:381`**
   - **Rule**: Reuse existing helpers (`ballotBatchKindForStep`, `isBallotStep`), reject duplicate `## Review Dispositions` sections, and keep `agentCursor.evidenceId` consistent on owner-answer resets.
   - **Failure**: `src/machine.ts:67-79` and `src/orderScaffold.ts:213-218` duplicate step-to-batch-kind and ballot-step checks instead of calling `ballotBatchKindForStep` and `isBallotStep`; `partitionMarkdownSections` (`src/evidence.ts:132-198`) concatenates multiple `## Review Dispositions` headings instead of rejecting duplicate sections; and `src/ownerControls.ts:381` omits `evidenceId: STEP_DEFINITIONS[stepId].evidenceId` in `replaceCursor` after owner `retry`/`revise`.

---

### Scope, Reuse, and Test Coverage Comparison

| Dimension | `codex` (`bb13d812`) | `claude` (`a3122b21`) | `antigravity` (`991f9e94`) |
| --- | --- | --- | --- |
| Adherence to selected plan | High (derived approval, all 28 files); extra `retireActions` refactor | High (smallest delta, derived approval); omitted `README.md` | Medium-High (all 28 files, strong validation); deviated on `approvedPlanSha` / `approve-plan-revision` |
| `RESPONSE_MAX_BYTES` | 65,536 (too small for `\uXXXX` worst case) | 131,072 (passes `\u8a08` worst case) | 131,072 (passes `\u2014` worst case) |
| `evidence.ts` plan-revision hardening | Strips dispositions before `checkPlan`, rejects duplicates, ignores fences; misses `assertAuthority()` after `isAncestor` | Calls `assertAuthority()` after `isAncestor`; runs `checkPlan` on unstripped blob | Strips dispositions before `checkPlan`, fail-closed `priorPlan`, checks `baselineSha`, calls `assertAuthority()`; allows duplicate disposition sections |
| `machine.ts` guards | Guards prior plan/revision, published feedback batches, and `sameRoster` pending batches | Missing prior plan/revision guards (throws on missing revision during batch build) and missing `sameRoster` on pending batches | Guards prior plan/revision and `sameRoster` pending batches; missing published feedback-batch guard |
| 2→1 drop during `R3.plan-verify` | Preserves published unanimous approval via `formerVotes`; clears unapproved drafts via `resetTo` | Loses published approval if dropped before `advance-step`; skips `resetTo`/`clearCompletion` when author survives | Clears unapproved drafts cleanly via `resetTo`; loses approval only in the narrow post-publish / pre-`approve-plan-revision` window |
| Focused test coverage | Covers all 11 test files; misses `\uXXXX` escaped response size test | Covers all 11 test files including `\u8a08` escape test; misses unstripped heading spoof and missing-revision machine guard | Covers all 11 test files including `\u2014` escape test, all 4 ballot kinds in `ballotPublication.test.ts`, heading spoof, and integration blob readbacks |

### Overall Assessment

- **`codex` (`bb13d8120dad5699628d4b5313ac2f0615042502`)** has the strongest core invariants in `evidence.ts`, `machine.ts`, and 2→1 drop preservation while staying true to the selected plan's derived-approval architecture, and needs only a tiny, surgical revision in `R6.revise` (raise `RESPONSE_MAX_BYTES` to `131_072` with an escaped-JSON test and matching scaffold/doc text, add `assertAuthority()` after `mirror.isAncestor` at `src/evidence.ts:338`, remove the duplicate preservation paragraph at `src/orderScaffold.ts:137`, and optionally adopt distinct plan question kinds).
- **`antigravity` (`991f9e942a299f380239c852e9b9e0b5ec9cf6b6`)** has no `RESPONSE_MAX_BYTES` or unstripped-`checkPlan` bugs and strong test coverage, but carries extra state/decision surface (`approvedPlanSha` + `approve-plan-revision`) that deviates from the selected plan's `Alternatives Rejected` and leaves the post-publish/pre-approval 2→1 drop window plus missing feedback-batch guard.
- **`claude` (`a3122b21dd136de34712ecde4599e3c35a8fd241`)** is the cleanest architectural baseline and smallest diff, but has three concrete functional defects (`checkPlan` on unstripped blob, missing `R3.plan-revise`/`R3.plan-verify` machine guards that can throw in `ballotPublication.ts`, and 2→1 drop regression on `R3.plan-verify`) plus the omitted `README.md` update.

Because `codex` (`bb13d8120dad5699628d4b5313ac2f0615042502`) already satisfies the hard state-machine, evidence-parsing, and drop-preservation invariants without deviating from the selected plan's derived-approval model, `codex` is the strongest starting pin (closely followed by `claude` once its three functional defects and `README.md` are fixed, or `antigravity` if `approvedPlanSha` were simplified to derived approval).
