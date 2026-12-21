## Comparison

Bound implementation pins reviewed (full SHAs from the action inputs):

- claude `7b256b108be1b18b1977f6d78ce7482df69aad9c`
- antigravity `1280afebdec4fbe4fc97957faeec28feee992f5b`
- codex `d46b71dd83edab108818ca57c865b900a57f00dd`
- muse `4d468e38a281c920fc8b1421d5a3f4b4f20578ad`

Method: read the worktree sources for all four pins at the files each plan
changed (protocol, ballot response/publication, steps, state, machine, runLoop,
evidence, materialized inputs, owner controls, order scaffold, agent language,
issue report, analytics, template, docs, README, and the eleven shared test
files). Compared behavior on the acceptance criteria: structured
`requiredChanges`, the revise/verify loop, binding the approved plan into
`R4.implement`, scope extraction, drop/restart behavior, and R6 compatibility.

Verification basis, stated plainly: for the muse pin I ran the checks myself —
`typecheck` clean, `test:fast` 955 passed, `test:system` 295 passed, and the
`test:e2e` canary 2 passed, including the new loop (round 1 revise, round 1
reject, restart, round 2 approve, implement binds the round 2 commit). The
pre-push hook re-ran `test:e2e` live and the new loop executed end to end on
the real coordinator. For the claude, antigravity, and codex pins I ran no
tests (their worktrees carry no installed dependencies and I did not modify
them); I read their sources and their committed test files. Existing
verification results for those pins were not provided with this action, so
their suite outcomes are unconfirmed; the coordinator owns final checks at the
approved pin.

Scope: all four pins change only approved-map files (14 `src/` modules, the
protocol template, `docs/coord-driver.md`, `README.md` in codex/muse, and the
same 11 test files) plus expected coordination evidence
(`.plans/issue-287/plan.md`, `review.md`, participation-ready signals). No pin
creates a new product or test file. The changed-path sets are identical except
that claude/antigravity omit the one-sentence `README.md` item.

## Findings

### 1. codex `src/runLoop.ts:768` — an unapproved-but-present revision yields an empty plan set, stalling `R4.implement`

- Rule that must hold: `R4.implement` must always bind a usable plan set —
  the approved revision when one is sealed, else the winning R2 plan (codex's
  own plan states the R2 fallback for states without a revision). An empty
  `selected-plan` set is never valid: `evaluateEvidence` rejects it with "no
  selected plan file map is available" (`src/evidence.ts:394` in the codex
  pin).
- Concrete failure: `approvedPlanSubmissions` returns `[revision]` only when
  both the published batch matches and every vote approves, else `[]` — with
  no R2 fallback when a revision exists but is unsealed. Reach it by dropping
  one agent after a unanimous round-1 approval while three agents remain
  active: the published batch still names the 4-agent roster, so
  `publishedBallotBatch` no longer matches (`batch.activeRoster.length (4)
  !== closed.length (3)`), the revision is present but unmatchable, and the
  function returns `[]`. Every `R4.implement` order then carries zero inputs
  and an empty file map; each submission is rejected and reissued forever.
  The machine never re-derives (plan selection stays valid) and no owner
  question opens, so the issue stalls until the owner abandons it or drops
  further to solo (where `includeFormerVoters` finally matches).
- Smallest fix: fall back to the winning R2 plan when no revision is sealed,
  e.g. return `acceptedAt(cursors, "R2.plan")` filtered to the agent instead
  of `[]`. A matching test: seed an approved-then-roster-changed state and
  assert `selectedPlanInputs` is never empty.

### 2. muse `src/runLoop.ts:738-741`, `src/runLoop.ts:757-768` — a post-approval drop silently reverts binding to the raw R2 plan

- Rule that must hold: once a revision round is sealed by a published,
  unanimously-approve verify batch, `R4.implement` (and scope) must keep
  binding that approved commit across roster changes that do not reopen plan
  selection. This is the acceptance criterion ("binds the approved revised
  plan, never the raw R2 plan") and the point of the issue's §4 failure mode.
- Concrete failure: `verifyRoundApproved` requires both
  `hasCompleteActiveDenominator` over the *current* roster and a published
  batch whose `activeRoster` equals the current roster
  (`src/runLoop.ts:339-341`, shared `publishedBallotBatch`). Drop any agent
  after a unanimous approval with the winner unchanged (selection stays
  valid, no reselect, cursor stays at `R4.implement`): the batch still names
  the old roster, the check fails, and `approvedPlanSubmissions` falls back
  to the R2 plan. `scopeHash`/`inputSetHash` change mid-implementation, the
  implementers' prepared actions mismatch and are reissued, and the issue
  proceeds to implement the unrevised plan — the stipulations and review
  dispositions the loop just approved are silently discarded. The claude,
  antigravity, and codex pins do not share this defect: they match the
  published batch's own roster/approvals (or a durable `approvedPlanSha`)
  instead of the current roster.
- Smallest fix: judge the seal from the published batch itself — a round is
  sealed when a published `plan-verify-ballot-batch` exists whose entries all
  have a matching accepted `approve` response — without requiring the batch
  roster to equal the current roster. A matching test: approve round 1 with
  two agents, drop to one survivor, and assert `selectedPlanInputs` still
  cites the approved revision commit.

Non-findings (checked, no defect): all four pins keep R6 consensus `revise`
compatible (only `approve` forbids non-empty `requiredChanges`); all four
size response caps to fit the schema maximum (65536, claude 131072); all four
wire `R3.plan-ballot → R3.plan-revise → R3.plan-verify → R4.implement` with
bounded revise/escalate-to-owner routing; all four validate headings, a
non-empty `Review Dispositions`, per-id and per-review-SHA accounting, and a
fresh (claude/codex/antigravity: descendant) revision SHA; all four strip
dispositions from path extraction and register the new materialization kinds;
canonical verify paths agree exactly
(`.plans/issue-N/verify-ballot-AGENT-round-R.json`) across pins. Stricter
ancestry checks in claude/codex/antigravity cannot false-positive (revisions
are committed on the branch). Distinct owner-question kinds
(claude/antigravity) versus cursor-routed shared kinds (codex/muse) both
resolve correctly since the cursor cannot move while a question is open.

## Verdict

- claude `7b256b108be1b18b1977f6d78ce7482df69aad9c`: acceptable. Approval is
  derived from the published batch's own roster, so it survives drops; the
  remaining work is audit polish, not correctness.
- antigravity `1280afebdec4fbe4fc97957faeec28feee992f5b`: acceptable. Durable
  `approvedPlanSha`/`approvedPlanRound` with idempotent journaling binds the
  approved revision, including for a sole surviving winner.
- codex `d46b71dd83edab108818ca57c865b900a57f00dd`: not acceptable as
  written. Finding 1 strands `R4.implement` with an empty plan set after a
  multi-agent drop; needs the R2 fallback before it can be selected.
- muse `4d468e38a281c920fc8b1421d5a3f4b4f20578ad`: not acceptable as
  written. Finding 2 silently reverts to the raw R2 plan after any
  post-approval drop; needs batch-roster approval matching before it can be
  selected.
