## Findings

Plans reviewed (bound pins): muse `0c24592464b69a5f87c308cd9b2840936d3b3631`,
claude `7b6c939449da53ae6b09ac9a8b1f3edb04fde354`, codex
`194ffa14ffe64dc8914c5cc4deff73c802c12199`, antigravity
`32f48804eb337f71c09f55e6b3a63cca91bc4fa6`.

Scope note: all four plans stay within the issue, reuse existing modules and
fixtures, create no new files, and extend existing test files only. Per owner
guidance, the tracked `AGENTS.md` item is handled separately by the owner, so
codex's `AGENTS.md` alignment row is not flagged below.

### 1. Muse plan — `consensusBallotResponseSchema` revise rule breaks the R6 code-review loop

- Plan claim (`## Exact File List to be changed or deleted`, `src/protocol.ts`
  bullet): extend `consensusBallotResponseSchema` with `requiredChanges`
  that is "required non-empty when `disposition === "revise"`".
- Rule that must hold: a planning-side change must not alter acceptance of
  the existing code-review-side `R6.ballot`. The issue only requires
  forbidding non-empty `requiredChanges` on consensus `approve`; it never
  requires non-empty on consensus `revise`, and in-flight responses predate
  the field entirely.
- Concrete failure if followed as written: every current `R6.ballot` revise
  response states its required fix in prose `rationale` with the field
  omitted (defaulting to `[]`), so the new refine rejects all of them.
  Code-review consensus can never close on any issue — including issues that
  never touch the planning loop — stalling every run at `R6.ballot`.
- Correction: apply revise-requires-non-empty only to a new
  plan-verification schema and keep consensus `revise` compatible
  (optional, default `[]`), as the claude and antigravity plans do.

### 2. Muse plan — ballot-batch design is ambiguous between two alternatives

- Plan claim (`## Exact File List to be changed or deleted`,
  `src/ballotPublication.ts` bullet): "add a `plan-verify-ballot-batch` kind
  (or reuse the consensus batch shape with a `plan-verify` step tag)".
- Rule that must hold: a mechanically complete plan names exactly one design.
  The batch kind drives `canonicalBallotPath`, the round suffix in
  `evidenceCommitMessage`, `ballotBatchKindForStep` dispatch, and
  pending/published batch matching.
- Concrete failure if followed as written: an implementer choosing the
  parenthesized reuse variant shares the consensus kind and paths between
  plan-verify and code-review batches, so round-1 plan-verify evidence
  collides with `R6.ballot` matching (or contradicts the plan's own Tests
  section, which asserts a `plan-verify` batch builds canonical per-agent
  files at new paths) — implementation and tests cannot agree.
- Correction: name the distinct `plan-verification-ballot-batch` kind, as all
  three peer plans do.

### 3. Muse plan — published ballot bindings name no kinds and register none for materialization

- Plan claim (`## Exact File List to be changed or deleted`, `src/runLoop.ts`
  bullet): `R3.plan-revise` "binds ... all published `R3.plan-ballot`
  artifacts" and "prior-round `R3.plan-verify` ballots", with no
  projection helper or bound-input kind named and no `src/materializedInputs.ts`
  change listed anywhere in the plan.
- Rule that must hold: every bound markdown kind consumed under the shell
  guard must be projected by a named helper (precedent:
  `consensusBallotInputs` in `src/runLoop.ts` assigns kind
  `"consensus-ballot"`) and registered in `MATERIALIZED_MARKDOWN_KINDS`
  (`src/materializedInputs.ts`), which currently contains only `plan`,
  `review`, `selected-plan`, `amendment-request`, `approved-amendment-request`,
  `amendment-approval`, `consensus-ballot`, and `check-proposal` — unlisted
  kinds are filtered out of the export packet.
- Concrete failure if followed as written: the bound plan-ballot and
  plan-verify artifacts are silently dropped from `## Bound input files`, so
  under `git show` denial the revise/verify agents cannot read the very
  stipulations and ballots the loop exists to enforce — reproducing the
  issue §4 failure mode (implementers blind to peer ballots/reviews) that
  the plan claims to fix.
- Correction: name the projection helper and kinds and register the new
  kinds (`plan-ballot`, `plan-verification-ballot`, revised-plan), as the
  codex and antigravity plans do.

### 4. Muse plan — no drop invalidation or owner-answer routing for the new steps

- Plan claim: no `src/ownerControls.ts` change appears in either file-list
  section; the `src/machine.ts` bullet mentions "owner escalation" but routes
  no question kind and clears no state.
- Rule that must hold: every new owner-question kind needs an
  `applyOwnerAnswer` route, and every new accepted artifact needs
  `rederiveAfterDrop` invalidation (precedent: implementations are cleared on
  plan reselection in `src/ownerControls.ts`, verified above to exist).
- Concrete failure if followed as written: a roster drop during
  `R3.plan-revise`/`R3.plan-verify` leaves stale revisions and verify
  responses in `cursors`, so reselection reuses evidence from a dead roster
  and can approve the wrong plan; a plan-verify escalate or round-exhaustion
  question has no answer route, so the owner cannot resolve it and the issue
  parks at `owner-action-required` permanently.
- Correction: extend `rederiveAfterDrop` and `applyOwnerAnswer` with
  plan-specific handling, as the codex and antigravity plans do.

### 5. Codex plan — 8,192-byte cap rejects schema-valid ballots

- Plan claim (`## Reuse and Scope`, Ballots table and paragraph): "Keep the
  8,192-byte response limit" while allowing "up to eight ordered strings"
  each bounded by "the existing `rationaleSchema` limit of 1,000
  non-whitespace UTF-16 units per item".
- Rule that must hold: intake must accept every schema-valid response. The
  per-item limit counts only non-whitespace units, so ordinary word spaces
  add ~15–20% on top, plus the `rationale`, `actionId`, and JSON envelope —
  all before `parseBallotResponse` ever runs (`readAgentResponse` refuses
  oversize files first; `RESPONSE_MAX_BYTES = 8192` verified in
  `src/ballotResponse.ts`).
- Concrete failure if followed as written: a ballot carrying six to eight
  full stipulations plus a rationale is roughly 10–11KB — valid under every
  schema rule, yet refused as `oversized`. The stipulation can never be
  recorded no matter how the agent trims wording, so the ballot gate never
  closes and the issue stalls at `R3.plan-ballot`.
- Correction: raise `RESPONSE_MAX_BYTES` (16384 as in antigravity, or 65536
  as in claude) or shrink the item budget to fit 8192.

No further findings: the claude and antigravity plans state one batch-kind
design each, keep `R6.ballot` revise compatible, register materialization
kinds, route owner answers and drops, and map every test to an existing file
(`test/ballotResponse.test.ts` and `test/evidence.test.ts` were verified to
exist). Claude's always-run loop is compliant with the issue's fast-path rule
("only skip when …" permits never skipping, and the issue offers the
always-run variant for free-text reviews); its `[ballot:codex#1]` id scheme is
additional machinery but justified by the disposition-keying requirement.

## Conclusion

Two plans are sound as written: antigravity (most complete — distinct
schemas, materialization, owner controls, drop handling, no tracked-`AGENTS.md`
edit) and claude (sound; always-run loop and generous size cap are compliant
choices). Codex is sound except for Finding 5 (raise the response cap). The
muse plan needs the four corrections in Findings 1–4 before it could be
implemented. Recommended basis for implementation: the antigravity plan,
with codex's prose reconciled to it and the muse plan's fast-path condition
dropped in favor of the issue's review-exists trigger.
