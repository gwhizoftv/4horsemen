# Plan Review — Issue #287

Reviewed bound plans:
- **muse**: `0c24592464b69a5f87c308cd9b2840936d3b3631` (`.plans/issue-287/plan.md`)
- **claude**: `7b6c939449da53ae6b09ac9a8b1f3edb04fde354` (`.plans/issue-287/plan.md`)
- **codex**: `194ffa14ffe64dc8914c5cc4deff73c802c12199` (`.plans/issue-287/plan.md`)
- **antigravity**: `32f48804eb337f71c09f55e6b3a63cca91bc4fa6` (`.plans/issue-287/plan.md`)

All four plans create zero new files and stay generally within issue #287's scope, reusing existing ballot-publication, evidence, state-machine, and test harnesses. Per owner guidance, the absence of tracked `AGENTS.md` edits is treated as handled and is not an objection.

## Findings

### Muse (`0c24592464b69a5f87c308cd9b2840936d3b3631`)

1. **Exact File List — omits `src/agentLanguage.ts`, `src/issueReport.ts`, `src/ownerControls.ts`, `src/materializedInputs.ts`, `src/analytics.ts`, `test/agentLanguage.test.ts`, and `test/ballotResponse.test.ts`.**
   - **Rule**: Every file that must change for `pnpm typecheck`, `pnpm test:fast`, shell-guard input materialization, owner controls, and round-aware analytics to work must appear in the plan's Exact File List (otherwise implementation is blocked by the file-map scope check and requires amendment churn).
   - **Concrete failure**: Adding `"R3.plan-revise"` / `"R3.plan-verify"` to `WorkflowStepId` and new values to `EvidenceId` immediately fails `pnpm typecheck` because `stageNames` (`src/issueReport.ts:33`) is `Record<WorkflowStepId, string>` and `AGENT_FACING_SUBJECT` (`src/agentLanguage.ts:119`) is `Readonly<Record<EvidenceId, string>>`. `test/agentLanguage.test.ts:330` fails (`expect(everyStep).toHaveLength(12)`), and `test/ballotResponse.test.ts:51` fails exact equality once `requiredChanges` defaults to `[]`. At runtime, `applyOwnerAnswer` (`src/ownerControls.ts:295-336`) hardcodes `R6.revise` / `R6.ballot` under `gate-6-consensus` and forbids round-3 `retry`, so answering a plan-verification escalation jumps straight to `R6.*` (skipping `R4.implement` and `R5.compare`) or throws; `rederiveAfterDrop` leaves stale revised plans behind; `MATERIALIZED_MARKDOWN_KINDS` (`src/materializedInputs.ts:31`) omits the new ballot/revision kinds so agents under the shell guard (`git show` denied) cannot read them; and `src/analytics.ts:271-289` drops round numbers on `R3.plan-revise` / `R3.plan-verify` to `null`.
   - **Smallest correction**: Add all seven files to the Exact File List with their corresponding updates.

2. **Exact File List (`src/steps.ts` vs. `src/ballotPublication.ts`) — conflicting canonical path for `R3.plan-verify`.**
   - **Rule**: `STEP_DEFINITIONS["R3.plan-verify"].requiredPath` (persisted on `AcceptedResponse.path` in `src/runLoop.ts:2663`) must match `canonicalBallotPath` in `src/ballotPublication.ts`.
   - **Concrete failure**: The plan defines `src/steps.ts` `requiredPath` as `.plans/issue-<n>/plan-verify-ballot-<agent>.json` (no round suffix) while `src/ballotPublication.ts` defines `.plans/issue-<n>/plan-verify-ballot-<agent>-round-<r>.json` (with round suffix), causing `cursors.acceptedResponses[].path` and derived citations to point to a path that does not exist on the evidence branch.
   - **Smallest correction**: Use `.plans/issue-<n>/plan-verify-ballot-<agent>-round-${round ?? 1}.json` in both places.

3. **Exact File List (`src/protocol.ts`) — enforces non-empty `requiredChanges` on `consensusBallotResponseSchema` `revise`.**
   - **Rule**: `consensusBallotResponseSchema` (`R6.ballot`) must forbid non-empty `requiredChanges` on `approve` while keeping rationale-only `revise` responses valid for backward compatibility (`test/protocol.test.ts:137-143` and in-flight `R6.ballot` actions); requiring non-empty `requiredChanges` on `revise` applies to `R3.plan-verify`.
   - **Concrete failure**: Making `requiredChanges` required non-empty on `consensusBallotResponseSchema` when `disposition === "revise"` breaks `test/protocol.test.ts:137-143` and rejects in-flight `R6.ballot` `revise` submissions whose prompts did not mandate it.
   - **Smallest correction**: Use a separate `planVerificationBallotResponseSchema` for `R3.plan-verify` (requiring non-empty `requiredChanges` on `revise`) while only forbidding non-empty `requiredChanges` on `approve` in `consensusBallotResponseSchema`.

4. **Exact File List (`src/runLoop.ts` and `src/evidence.ts`) — unspecified prose-based fast-path and unstripped `## Review Dispositions` in `extractApprovedPaths`.**
   - **Rule**: Fast-path skipping must be mechanically sound without fragile prose heuristics over free-form `R3.review` Markdown, and `extractApprovedPaths` must not treat paths quoted while rebutting an objection inside `## Review Dispositions` as approved write scope.
   - **Concrete failure**: Checking "no open `R3.review` objections against the selected plan" has no mechanical definition in `R3.review` Markdown and risks silently dropping objections (recreating Observed Failure #1). Meanwhile, because `extractApprovedPaths` (`src/evidence.ts:153`) strips only `REUSE_SECTION_HEADINGS`, rejecting a reviewer's suggestion to touch `` `src/foo.ts` `` inside `## Review Dispositions` silently adds `src/foo.ts` to `approvedPaths`.
   - **Smallest correction**: Trigger `R3.plan-revise` + `R3.plan-verify` whenever any active `R3.review` exists or any `requiredChanges` is non-empty, and strip `## Review Dispositions` alongside `REUSE_SECTION_HEADINGS` in `extractApprovedPaths`.

5. **Tests (`test/workflows.test.ts`) — wrong existing test suite named for end-to-end planning tests, plus unadjusted `RESPONSE_MAX_BYTES`.**
   - **Rule**: New tests must join the matching existing test suite, and `RESPONSE_MAX_BYTES` (`src/ballotResponse.ts:27`, currently `8192`) must accommodate schema-valid ballot responses carrying `requiredChanges`.
   - **Concrete failure**: `test/workflows.test.ts` exclusively parses and validates GitHub Actions YAML files under `.github/workflows/` (`version-bump-on-merge.yml`), not coordinator state-machine workflows. Additionally, keeping `RESPONSE_MAX_BYTES = 8192` while allowing `rationaleSchema`-sized `requiredChanges` entries causes `readAgentResponse` to reject schema-valid ballots as `"oversized"`.
   - **Smallest correction**: Put planning-side end-to-end tests in `test/runLoop.test.ts` and `test/integration.test.ts` (not `test/workflows.test.ts`), and raise `RESPONSE_MAX_BYTES` to cover the schema maximum.

---

### Claude (`7b6c939449da53ae6b09ac9a8b1f3edb04fde354`)

1. **Exact File List (`src/runLoop.ts`, `src/state.ts`) & Alternatives Rejected — `approvedPlanSubmissions` dynamically infers approval without checking `publishedBallotBatch` or persisting `approvedPlanSha`, and promotes an unapproved/rejected revision when degrading to 1 active agent.**
   - **Rule**: An approved revised plan must only take effect after unanimous active `approve` responses AND successful publication of the matching `plan-verify-ballot-batch` on the evidence branch, recorded durably in `derived.planSelection` (matching Issue #287 Section 3 and the `derived.*` single-authority audit model), and a rejected or unverified plan revision must never silently become the approved plan on an agent drop.
   - **Concrete failure**: Suppose a 2-agent run (`claude`, `codex`) reaches `R3.plan-revise` round 1 where `codex` submits `sha_bad`, `R3.plan-verify` round 1 rejects `sha_bad` (`codex: approve`, `claude: revise`), and the workflow loops to `R3.plan-revise` round 2. If the owner now drops `claude`, `activeRoster` becomes `["codex"]` (`length === 1`); in `src/ownerControls.ts:165`, because `priorPlan.selectedAgents[0] === next.activeRoster[0]`, `resetTo` does not fire and `sha_bad` stays in `cursors.accepted`. Claude's `approvedPlanSubmissions` rule (*"with one active agent, the newest accepted revision"*) then selects `sha_bad` — an explicitly **rejected** revision — and binds it into `R4.implement`! Separately, checking only `acceptedResponses` (*"whose round has an approve response from every active agent"*) without checking `publishedBallotBatch` treats a revision as approved even if evidence-branch publication failed or is still pending.
   - **Smallest correction**: Persist `approvedPlanSha` and `approvedPlanRound` durably on `derived.planSelection` (only after `plan-verify-ballot-batch` is published and unanimously approved, with a crash-idempotent `decision-derived` journal event), and on 1-agent degradation preserve `approvedPlanSha` only if that surviving agent's plan was already unanimously approved (otherwise fall back to its `R2.plan`).

2. **Exact File List (`src/machine.ts`, `src/ownerControls.ts`, `src/state.ts`) — reuses `ownerQuestion.kind` (`"ballot-escalation"` / `"revision-limit"`) for `R3.plan-verify` without a plan-vs-code discriminator.**
   - **Rule**: Persisted owner questions in `cursors.json`, `journal.jsonl`, `applyOwnerAnswer`, and interactive prompts (`src/interactive.ts:96`) must unambiguously distinguish plan-verification escalations/exhaustion from code-consensus escalations/exhaustion so `applyOwnerAnswer` cannot misroute answers or misapply `R6.ballot` round-3 closeout guards.
   - **Concrete failure**: Reusing `"ballot-escalation"` and `"revision-limit"` makes `cursors.ownerQuestion`, journal `owner-question` events, and interactive prompts (`Owner question: revision-limit, round 3`) indistinguishable between `R3.plan-verify` and `R6.ballot`, forcing `applyOwnerAnswer` to couple implicitly to `current.issueCursor.stepId` instead of the question record itself.
   - **Smallest correction**: Add explicit `"plan-ballot-escalation"` and `"plan-revision-limit"` values to `ownerQuestion.kind` (or an optional `stepId` field on `ownerQuestion`).

3. **Exact File List (`README.md`) — unrequested edit to `README.md`.**
   - **Rule**: Keep changes strictly within the issue scope and avoid touching files not required by the issue or acceptance criteria.
   - **Concrete failure**: Editing `README.md` adds unnecessary file-map scope not asked for in issue #287 (which specifies `templates/product/AGENTS.protocol.md` and `docs/coord-driver.md`).
   - **Smallest correction**: Drop `README.md` from the file list (minor scope cleanup; zero functional impact).

---

### Codex (`194ffa14ffe64dc8914c5cc4deff73c802c12199`)

1. **Reuse and Scope (`Ballots and publication`) — keeps `RESPONSE_MAX_BYTES = 8192` while allowing up to 8 `requiredChanges` items of 1,000 non-whitespace UTF-16 units each.**
   - **Rule**: `RESPONSE_MAX_BYTES` (`src/ballotResponse.ts:27`) must be large enough to read any schema-valid ballot response (`rationale` + `requiredChanges` + whitespace/JSON/UTF-8 overhead).
   - **Concrete failure**: Eight `requiredChanges` entries of 1,000 non-whitespace characters plus a 1,000-character `rationale` already exceed 9,000 bytes in pure ASCII (and 27,000+ bytes in multi-byte UTF-8). `readAgentResponse` rejects schema-valid ballots with `status: "oversized"` before `parseBallotResponse` ever runs.
   - **Smallest correction**: Raise `RESPONSE_MAX_BYTES` in `src/ballotResponse.ts` (e.g., to `65536`) or cap item length/count so the worst-case schema-valid JSON always fits under `RESPONSE_MAX_BYTES`.

2. **Exact File List (`AGENTS.md`) — includes tracked `AGENTS.md` in the Exact File List despite `skip-worktree` and owner guidance.**
   - **Rule**: Automated agent clones keep `skip-worktree` on `AGENTS.md` and must not clear index flags or commit the managed overlay (`src/agentsProtocol.ts`, `src/prepareAgentBranch.ts`), and owner `/steer` guidance explicitly instructs not to edit `AGENTS.md` for issue 287.
   - **Concrete failure**: Listing `AGENTS.md` in the file map adds `AGENTS.md` to `approvedPaths` and directs implementers to seek an "overlay-free checkout" or escalate during implementation instead of keeping clone protocol updates cleanly in `templates/product/AGENTS.protocol.md`.
   - **Smallest correction**: Remove `AGENTS.md` from the Exact File List.

3. **Exact File List — omits `src/analytics.ts` (and `test/analytics.test.ts`).**
   - **Rule**: Repeating round-scoped steps must preserve their round numbers in `derivePhases` (`src/analytics.ts:271,280,289`), which currently checks only `name.startsWith("R6.")`.
   - **Concrete failure**: `coord analytics` reports `round: null` for every `R3.plan-revise` and `R3.plan-verify` phase across rounds 1–3, collapsing distinct plan revision rounds in phase reports.
   - **Smallest correction**: Add `src/analytics.ts` and a focused case in `test/analytics.test.ts` to preserve round numbers for `R3.plan-revise` and `R3.plan-verify`.

4. **Reuse and Scope (`Verification, recovery and scope`) — overloads `planSelectionDerivedSchema` with a second `plan-selection` decision including `round` in `computeDerivedInputSetHash` and new citation kinds.**
   - **Rule**: `planSelectionDecisionIdSchema` (`src/state.ts:588`) matches only `/^plan-selection:[a-f0-9]{64}$/`, `planSelectionDerivedSchema` (`src/state.ts:601`) fixes `algorithm: z.literal("plurality-active-roster-v1")`, `derivedInputKindSchema` (`src/state.ts:564`) allows only `["plan", "plan-ballot", "implementation", "comparison-ballot", "revision", "consensus-ballot"]`, and `deriveDecisionId` (`src/runLoop.ts:448`) appends `:r${round}` whenever `round != null`.
   - **Concrete failure**: Calling `deriveDecisionId("plan-selection", inputSetHash, round)` with a non-null round produces `plan-selection:<sha256>:r1`, which fails `planSelectionDecisionIdSchema` and crashes `cursorsStateSchema.parse`. Adding `review` / `plan-revision` / `plan-verify-ballot` citations without explicitly extending `derivedInputKindSchema` also fails schema parsing, and labeling unanimous plan verification as `algorithm: "plurality-active-roster-v1"` misstates the governance rule in durable audit records.
   - **Smallest correction**: Either keep `planSelection.decisionId` bound to the `R3.plan-ballot` plurality selection and record `approvedPlanSha` / `approvedPlanRound` alongside an idempotent `plan-approval` journal event (`decisionId: plan-approval:<hash>:r<round>`), or add a dedicated `plan-approval` algorithm/decision identity and explicitly extend `derivedInputKindSchema`.

5. **Reuse and Scope (`Selection and plan revision`) — brittle mechanical syntax requirements inside `## Review Dispositions` and unspecified `materializedInputs.ts` kind for revised plans.**
   - **Rule**: Mechanical checks in `src/evidence.ts` should enforce required structure without creating brittle syntax traps in Markdown prose, and every bound document kind emitted by `deriveBoundInputsBase` must be listed in `MATERIALIZED_MARKDOWN_KINDS` (`src/materializedInputs.ts:31`).
   - **Concrete failure**: Requiring the author to echo a synthetic 64-hex `computeInputSetHash`, every ballot's 40-hex evidence-branch commit SHA + 1-based item key, and exact `"incorporated"` / `"rejected/deferred"` labels inside free-form Markdown `plan.md` rejects substantively complete plans over minor formatting mismatches before peers even evaluate them in `R3.plan-verify`. Separately, the file list entry for `src/materializedInputs.ts` says only *"Export the two new ballot document kinds"*; if `R3.plan-verify` binds the revised plan under a new kind (rather than reusing `"selected-plan"`), it will be omitted from `## Bound input files`.
   - **Smallest correction**: Keep mechanical validation focused on the 7 plan headings, non-empty `## Review Dispositions`, new commit SHA, review citations / concise stable IDs (e.g., `[ballot:<agent>#<n>]`), and ensure whatever `kind` `R3.plan-verify` uses for the revised plan is in `MATERIALIZED_MARKDOWN_KINDS`.

6. **Reuse and Scope (`Verification, recovery and scope`) — `ownerQuestion` lacks a persisted plan-vs-code discriminator.**
   - **Rule**: `ownerQuestion` in `src/state.ts:861-870` has no `stepId` field, and `applyOwnerAnswer` (`src/ownerControls.ts:295`) currently rejects `retry` at `round === maxRevisionRounds`.
   - **Concrete failure**: Routing `applyOwnerAnswer` only by *"the persisted question's current ballot step"* references a field that does not exist on `ownerQuestion`, and reusing `"ballot-escalation"` / `"revision-limit"` leaves persisted questions and interactive menus ambiguous between `R3.plan-verify` and `R6.ballot`.
   - **Smallest correction**: Add `"plan-ballot-escalation"` and `"plan-revision-limit"` to `ownerQuestion.kind` (or persist `stepId` on `ownerQuestion`) and gate the round-3 `retry` prohibition strictly to `R6.ballot`.

---

### Antigravity (`32f48804eb337f71c09f55e6b3a63cca91bc4fa6`)

1. **Exact File List (`src/protocol.ts` and `src/ballotResponse.ts`) — `RESPONSE_MAX_BYTES = 16384` is smaller than the worst-case schema-valid ballot payload.**
   - **Rule**: `RESPONSE_MAX_BYTES` in `src/ballotResponse.ts:27` must accept every ballot response that passes `planComparisonBallotResponseSchema` / `consensusBallotResponseSchema` / `planVerificationBallotResponseSchema`, including normal prose whitespace and multi-byte UTF-8 characters.
   - **Concrete failure**: With `REQUIRED_CHANGES_MAX_ITEMS = 20`, `REQUIRED_CHANGE_MAX_NON_WHITESPACE_UTF16 = 500`, and `RATIONALE_MAX_NON_WHITESPACE_UTF16 = 1000`, a schema-valid ballot contains up to 11,000 non-whitespace UTF-16 units (~15,000+ ASCII bytes with prose whitespace and JSON syntax, and up to ~33,000+ bytes with multi-byte UTF-8), causing `readAgentResponse` to reject a schema-valid ballot as `"oversized"`.
   - **Smallest correction**: Raise `RESPONSE_MAX_BYTES` to `65536` (and/or cap `REQUIRED_CHANGES_MAX_ITEMS` at `16`).

2. **Exact File List (`src/ownerControls.ts` and `src/runLoop.ts`) — dropping to 1 active agent during `R4.implement` after an approved `R3.plan-revise` reverts `selectedPlanSubmissions` to raw `R2.plan`.**
   - **Rule**: When a 2-agent run completes `R3.plan-verify` (setting `derived.planSelection.approvedPlanSha`) and enters `R4.implement`, dropping the non-winner so 1 active agent remains must either preserve the already-verified `approvedPlanSha` for that surviving winner or explicitly reset `R4.implement` — never silently swap the bound plan back to the stale `R2.plan` mid-implementation.
   - **Concrete failure**: `dropAgent` (`src/state.ts:1596`) calls `invalidateDerivedForDrop` which sets `derived.planSelection = null`. In `rederiveAfterDrop` (`src/ownerControls.ts:164-169`), because `next.activeRoster.length === 1` and `priorPlan.selectedAgents[0] === next.activeRoster[0]`, `resetTo` does not run and `issueCursor` stays on `R4.implement`. `selectedPlanSubmissions` then sees `derived.planSelection === null` and falls back to `R2.plan`, invalidating the surviving implementer's in-flight `inputSetHash`, `scopeHash`, and revised `approvedPaths`.
   - **Smallest correction**: In `rederiveAfterDrop`, when `next.activeRoster.length === 1 && priorPlan.selectedAgents[0] === next.activeRoster[0]`: if `priorPlan.approvedPlanSha !== undefined`, preserve that verified plan authority (or retain `approvedPlanSha` on a 1-agent `planSelection` / reset `R4.implement` if the surviving agent has not yet accepted `R4.implement`); if `priorPlan.approvedPlanSha === undefined` (still in `R3.plan-revise`/`R3.plan-verify`), clear unverified `R3.plan-revise`/`R3.plan-verify` records and let solo fall back to `R2.plan`.

3. **Exact File List (`src/evidence.ts`) — `checkPlanRevision` validates only that `## Review Dispositions` is non-empty, allowing silently dropped reviews or `requiredChanges` items to reach `R3.plan-verify`.**
   - **Rule**: Mechanical validation on `R3.plan-revise` should catch obvious omissions (a review completely unmentioned or a ballot `requiredChanges` item completely omitted) before spending an all-agent `R3.plan-verify` ballot round.
   - **Concrete failure**: A revised plan whose `## Review Dispositions` body contains a single generic line such as `"Addressed all peer feedback."` passes `hasNonEmptyMarkdownSection`, forcing every active peer to reject it in `R3.plan-verify` and spend an unnecessary revision round.
   - **Smallest correction**: Adopt Claude's lightweight mechanical check inside `## Review Dispositions`: require each bound `R3.review` commit SHA and each stable `requiredChanges` item ID (e.g., `[ballot:<agent>#<n>]`, `[verification-<r>:<agent>#<n>]`) rendered by `buildOrder` to appear in the `## Review Dispositions` body.

4. **Exact File List (`src/steps.ts`, `test/cli.test.ts`) and backtick hygiene — misses `R6.revise` task mention of `requiredChanges`, omits `test/cli.test.ts`, and includes backticked dotted identifiers outside `## Reuse and Scope`.**
   - **Rule**: `R6.revise` should explicitly instruct the reviser to address `requiredChanges` from bound `R5.compare-ballot` / `R6.ballot` files; CLI `coord answer` / `coord drop` behavior should be verified in `test/cli.test.ts`; and backticked dotted identifiers outside `## Reuse and Scope` should be avoided so `extractApprovedPaths` stays clean.
   - **Concrete failure**: Without mentioning `requiredChanges` in `STEP_DEFINITIONS["R6.revise"].task`, code revisers may miss the new structured field in bound comparison/consensus ballots; without `test/cli.test.ts`, CLI dispatch of `plan-ballot-escalation`/`plan-revision-limit` answers and drop resets lacks end-to-end CLI test coverage; and backticked tokens like `R2.plan` or `cursors.json` pollute `approvedPaths` with 22 harmless but noisy non-file strings.
   - **Smallest correction**: Update `STEP_DEFINITIONS["R6.revise"].task` to reference bound `requiredChanges`, add `test/cli.test.ts` to the file list for CLI answer/drop tests, and keep non-file dotted tokens unbackticked outside `## Reuse and Scope`.

## Conclusion

- **Muse (`0c24592464b69a5f87c308cd9b2840936d3b3631`)** cannot be implemented without extensive file-map amendments and schema/routing redesign because it omits seven required files (`src/agentLanguage.ts`, `src/issueReport.ts`, `src/ownerControls.ts`, `src/materializedInputs.ts`, `src/analytics.ts`, `test/agentLanguage.test.ts`, `test/ballotResponse.test.ts`), has conflicting `R3.plan-verify` paths, breaks `R6.ballot` backward compatibility, leaves `## Review Dispositions` unstripped from `extractApprovedPaths`, and targets the wrong test file (`test/workflows.test.ts`).
- **Codex (`194ffa14ffe64dc8914c5cc4deff73c802c12199`)** has thorough lifecycle analysis (especially around 1-agent drops and replay), but has blocking defects as written: `RESPONSE_MAX_BYTES = 8192` rejects schema-valid ballots, `AGENTS.md` is included despite `skip-worktree` and owner guidance, `src/analytics.ts` is omitted, overloading `planSelectionDerivedSchema` with round-scoped `deriveDecisionId` breaks `planSelectionDecisionIdSchema`, `ownerQuestion` lacks a plan-vs-code discriminator, and its `## Review Dispositions` grammar (hash echo + 40-char evidence SHAs) is overly brittle.
- **Claude (`7b6c939449da53ae6b09ac9a8b1f3edb04fde354`)** and **Antigravity (`32f48804eb337f71c09f55e6b3a63cca91bc4fa6`)** are the two strongest bases:
  - **Claude** has the cleanest file-map hygiene, `RESPONSE_MAX_BYTES = 65536`, `test/cli.test.ts` coverage, `R6.revise` `requiredChanges` instruction, and lightweight `[ballot:<agent>#<n>]` + review-SHA disposition checks, but must fix its `approvedPlanSubmissions` bug (persisting `approvedPlanSha`/`approvedPlanRound` in `derived.planSelection` only after `plan-verify-ballot-batch` publication so a rejected revision can never be promoted on a drop to 1 agent) and add an explicit plan-vs-code `ownerQuestion.kind` discriminator (and drop `README.md`).
  - **Antigravity** has the cleanest durable state/machine design (explicit `plan-ballot-escalation`/`plan-revision-limit` kinds, durable `approvedPlanSha`/`approvedPlanRound` in `derived.planSelection` with crash-idempotent `plan-approval` journaling, and complete `src/` coverage without touching `AGENTS.md`), and needs four targeted refinements: raise `RESPONSE_MAX_BYTES` to `65536`, handle 2-to-1 drop during `R4.implement` without reverting an already-approved revised plan to `R2.plan`, add Claude's lightweight review-SHA + `[ballot:<agent>#<n>]` checks inside `## Review Dispositions`, and add `R6.revise` task text plus `test/cli.test.ts`.
