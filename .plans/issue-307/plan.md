# Implementation Plan — Issue 307: Report How Agents Win Plan and Implementation Votes

## Exact File List to be changed or deleted

- `src/state.ts` — Extend `AnalyticsRuntimeState`, `startStateHeaderSchema`, and `readAnalyticsRuntime` with read-only selection-state projection (workflow profile, completion/abandonment flags, rosters, derived plan/implementation selection decisions, ballot batches, accepted responses, legacy accepted submissions, and a safe archived-response byte reader) for format 4 and completed legacy formats 2 and 3, without weakening any operational state parser.
- `src/analytics.ts` — Add optional `selectionSource` input to `BuildAnalyticsInput`, add `selections` to `AnalyticsReport`, invoke per-issue selection analytics in `buildAnalytics`, and render the selection-vote breakdown in `renderAnalytics`.
- `src/cli.ts` — Extend the `analytics` command to accept `--issues` (mutually exclusive with `--issue`), resolve workspace/runtime roots once for multi-issue summaries, enforce completed-run filtering and unpublished-ballot privacy, render the multi-issue summary, and update CLI help and command description text (retaining `coord analytics --issue` verbatim).
- `docs/analytics.md` — Document selection-vote reporting for both plan selection (step R3.plan-ballot) and implementation selection (step R5.compare-ballot), exact classification boundaries, margin and winning vote share, every denominator, endorsement matrix semantics, dropped-election accounting, reproduction commands for both single-issue and multi-issue views, and a complete example report.
- `test/analytics.test.ts` — Extend existing analytics unit tests to cover election classification, tie-break reporting across historical and draw policies, self-vote and peer-endorsement denominators, win rate by eligibility, margin and winning share, endorsement matrices, roster drops + reopened voting + restarts + unpublished privacy, legacy/incomplete historical evidence, solo/reviewed exclusions, and multi-run cross-roster aggregation.
- `test/cli.test.ts` — Extend existing CLI analytics tests to cover single-issue selection breakdown output, multi-issue `--issues` summaries via both `--coord-runtime` and `--product`, flag validation (`--issue` with `--issues`, invalid/duplicate lists, unknown flags still rejected), incomplete/abandoned/missing/solo run handling, and unpublished-choice privacy.

No files will be deleted.

## Exact file list to be created

- `src/selectionAnalytics.ts` — Read-only selection election extractor, publication-binding verifier, outcome classifier, per-stage/per-agent metrics aggregator, endorsement-matrix builder, dropped-election tracker, multi-run summary builder, and text renderers for single-issue and multi-issue views.

## Reuse and Scope

This change is strictly read-only reporting inside the analytics subsystem. No workflow state machine, tie-breaking policy, ballot publication, or operational state-parsing behavior changes (`src/machine.ts`, `src/runLoop.ts`, `src/ownerControls.ts`, `src/ballotPublication.ts`, and `src/evidence.ts` remain untouched). Historical winners and their recorded rules (`plurality-active-roster-v1` and `plurality-draw-v2`) are preserved verbatim.

Existing functions, types, schemas, helpers, and fixtures reused directly:
- `src/state.ts`: `readAnalyticsRuntime`, `readStartState`, `readStartStateHeader`, `readCursorsState`, `readJournal`, `readJournalForAnalytics`, `isLegacyRuntimeFormat`, `startStateHeaderSchema`, `workflowProfileSchema`, `agentIdSchema`, `JournalEvent`, `StartState`, `CursorsState`, `BallotBatch`, `AcceptedResponse`, `AcceptedSubmission`, `PlanSelectionDerived`, `ImplementationSelectionDerived`, `DerivedInputCitation`.
- `src/paths.ts`: `acceptedResponseArchivePath`, `issueRuntimePaths`, `PathSafetyError`, `IssueRuntimePaths`.
- `src/ballotResponse.ts`: `readAgentResponse` (reused to safely read archived response bytes under `issueRoot` with symlink rejection and `RESPONSE_MAX_BYTES` bounds) and `responseDigest` (reused to verify archived response SHA-256 against the bound citation digest).
- `src/protocol.ts`: `planComparisonBallotResponseSchema`, `gitShaSchema`, `digestSchema`, `actionIdSchema`.
- `src/cli.ts`: `allowedFlags`, `requireFlag`, `parseIssue`, `existingContext`, `existingIssueRuntime`, `withStoredMailbox`, `resolveStart`, `resolveWorkspaceFromWorktree`, `runCli`.
- `src/analytics.ts`: `buildAnalytics`, `renderAnalytics`, `BuildAnalyticsInput`, `AnalyticsReport`.
- `test/analytics.test.ts` and `test/cli.test.ts`: existing test fixtures (`start`, `setup()`, `makeProduct()`, `analytics-journal.jsonl`, `analytics-journal-format2.jsonl`) are extended in place rather than creating new test files or fixture files.

Justification for the single new file `src/selectionAnalytics.ts`:
- `src/analytics.ts` is already ~1,000 lines and delegates specialized read-only analytics concerns to focused sibling modules (`src/transcriptRead.ts` and `src/cursorHookUsage.ts`). Placing election-binding verification, stage aggregation, endorsement-matrix construction, dropped-election tracking, and multi-issue summary rendering in `src/selectionAnalytics.ts` matches that module boundary, keeps `src/analytics.ts` focused on timing/verification/usage orchestration, and allows `src/cli.ts` to call multi-issue summary builders directly without pulling transcript-reading logic into multi-run selection reporting.

### Mechanical Design Details

#### 1. Read-only selection state projection in `src/state.ts`

Add read-only types (`AnalyticsDerivedSelection`, `AnalyticsBallotBatch`, `AnalyticsAcceptedResponse`, `AnalyticsAcceptedSubmission`, `AnalyticsSelectionState`) and attach `selectionSource: AnalyticsSelectionState` to `AnalyticsRuntimeState`:

- `startStateHeaderSchema` gains optional `profile` (using the existing workflow profile enum) so legacy completed runs expose their profile when present without breaking legacy files that omit it.
- Format 4 path in `readAnalyticsRuntime`: populates `selectionSource` from the already-parsed `start` and `cursors`, plus a `readArchivedResponse(agent, actionId)` callback backed by `acceptedResponseArchivePath` and `readAgentResponse`.
- Legacy format 2 and 3 path in `readAnalyticsRuntime`: operational parsers remain strictly fail-closed; the analytics-only cursor header parser keeps required `formatVersion`, `activeRoster`, and `completed` checks, and parses optional `abandoned`, `droppedAgents`, `derived`, `ballotBatches`, `acceptedResponses`, and `accepted` through lenient read-only normalizers so unexpected or incomplete historical shapes degrade to missing evidence instead of throwing.

#### 2. Published election extraction, binding verification, and privacy in `src/selectionAnalytics.ts`

Define two strictly separate stages:
- `plan`: step R3.plan-ballot, decision kind `plan-selection`, batch kind `plan-ballot-batch`, candidate input kind `plan`, ballot input kind `plan-ballot`.
- `implementation`: step R5.compare-ballot, decision kind `implementation-selection`, batch kind `comparison-ballot-batch`, candidate input kind `implementation`, ballot input kind `comparison-ballot`.

For each stage of an issue, `extractStageSelection` applies these exact steps:

1. **Superseded decisions**: Collect every unique `decisionId` from journal `decision-derived` events for that stage's decision kind, plus the effective decision's `supersedes` link if non-null. Every `decisionId` not equal to the effective decision's `decisionId` emits a dropped entry with category `superseded`. None of their votes or winners enter election rates or matrices.
2. **Solo exclusions**:
   - Exclude as category `solo` when workflow profile is `solo`, when workflow profile is `reviewed` and stage is `implementation`, when no effective decision exists and `activeRoster` (or `originalRoster`) has fewer than 2 agents, or when an effective decision has fewer than 2 voters in its `activeRoster`.
3. **Missing / unpublished effective decision**:
   - When the stage is non-solo and no effective decision exists, emit category `missing`. If an unpublished (`pending`, `failed`, or `invalidated`) ballot batch or unbound accepted responses exist for that stage, record the reason as unpublished ballot batch with choices withheld — never reading or exposing any choice or interim count.
4. **Publication binding verification (no unpublished choices)**:
   - Derive `eligibleCandidates` as the effective decision's `activeRoster` intersected with bound candidate citations (`plan` or `implementation` inputs), sorted alphabetically.
   - Require `eligibleCandidates` to be non-empty and require exactly one bound ballot citation per agent in the effective decision's `activeRoster` (no duplicates, no extra voters).
   - **Format 4 (64-hex response digest citations)**: Every ballot citation must carry an `actionId` and share one 40-hex `evidenceCommitSha`. Require a matching batch in `ballotBatches` with matching `kind`, `status === "published"`, `commitSha === evidenceCommitSha`, identical `activeRoster` order, and exact `(agent, actionId, responseSha256)` tuple match for every voter. If no published batch matches (including `pending`, `failed`, or `invalidated` batches), fail closed as category `missing` (unpublished choices withheld).
   - **Legacy format 3 (40-hex Git commit SHA citations, legacy source only)**: Require each ballot citation to match an entry in `acceptedSubmissions` for `(stepId, agent, submissionSha)` with a recorded `choice`.
5. **Bound choice resolution**:
   - For Format 4, resolve `choice` strictly for each verified `(agent, actionId, responseSha256)` tuple by checking: (a) immutable archive via `readArchivedResponse(agent, actionId)` after verifying its SHA-256 via `responseDigest` equals `responseSha256` and parsing via `planComparisonBallotResponseSchema` with matching `actionId`; (b) `acceptedResponses` matching `(stepId, agent, actionId, responseSha256)`; and (c) journal `response-accepted` events matching `(agent, actionId, responseSha256)`.
   - Never scan agent private response directories or unbound archive files.
   - If present sources disagree on `choice`, if an archived file fails digest/schema verification, or if no source supplies `choice` for any bound voter, fail closed as category `missing` with an explicit reason naming the gap.
6. **Tally, consistency check, classification, margin, and winning vote share**:
   - Verify every resolved `choice` is in `eligibleCandidates`.
   - Count votes for every eligible candidate, initializing `0` for eligible candidates receiving zero votes.
   - Compute `voterCount`, `maxVotes`, and sorted `leaders` (all eligible candidates with `votes === maxVotes`).
   - Preserve the exact recorded winner (`selectedAgents[0]` for plan, `winner` for implementation) and recorded rule (`algorithm`). Verify `leaders` includes the recorded winner, and when `algorithm === "plurality-draw-v2"` with `tiedAgents` present, verify `tiedAgents` matches `leaders.length > 1 ? leaders : []`; fail closed as category `missing` on mismatch.
   - Classify each counted election into **exactly one** category:
     - `tie-break` when `leaders.length > 1` (sets `tiedCandidates = leaders` for **both** `plurality-active-roster-v1` and `plurality-draw-v2`, so historical roster-order ties display all tied leaders and the `plurality-active-roster-v1` policy that resolved them);
     - `unanimous` when `leaders.length === 1` and `maxVotes === voterCount`;
     - `majority` when `leaders.length === 1` and `maxVotes < voterCount` and `maxVotes * 2 > voterCount`;
     - `plurality` when `leaders.length === 1` and `maxVotes * 2 <= voterCount`.
   - Compute `margin = maxVotes - runnerUpVotes` (where `runnerUpVotes` is the maximum vote count among eligible candidates other than the winner, or `0` if only one eligible candidate; always `0` on ties) and `winningVoteShare = { numerator: maxVotes, denominator: voterCount }`.

#### 3. Per-agent metrics, endorsement matrix, and cross-run aggregation in `src/selectionAnalytics.ts`

Aggregate plan and implementation stages independently with `aggregateStageSelections(stage, elections, dropped)`:
- Preserve exact recorded agent IDs (never rewriting `cursor` to `grok`). Sort agent lists alphabetically and elections ascending by issue number.
- For each counted election with voters $V$ and eligible candidates $C$:
  - Each voter $v \in V$ increments `participated` (`ballotsCast`) by 1, and increments `selfVotes` numerator by 1 iff `choice(v) === v`.
  - Each candidate $c \in C$ increments `eligibleElections` by 1, and increments `wins.total` plus the matching category counter (`unanimous`, `majority`, `plurality`, or `tieBreak`) by 1 iff `c === selectedAgent`.
  - For every pair $(v, c) \in V \times C$: increment `endorsementMatrix[v][c].opportunities` by 1, and increment `endorsementMatrix[v][c].votes` by 1 iff `choice(v) === c`.
  - For every peer pair $(v, c) \in V \times C$ with $v \ne c$: increment `peerEndorsements.denominator` (`eligiblePeerBallots`) for $c$ by 1, and increment `peerEndorsements.numerator` for $c$ by 1 iff `choice(v) === c`. Self-votes ($v = c$) never enter peer endorsement counts or denominators.
- Exact denominators:
  - Win rate per candidate: `wins / eligibleElections`.
  - Self-vote rate: `selfVotes / ballotsCast`.
  - Peer endorsement rate: `peerEndorsementsReceived / eligiblePeerBallots`.
  - Endorsement matrix cell `[voter -> candidate]`: `votes / opportunities`.
  - Stage means (`averageMargin` and `averageWinningVoteShare`): unweighted mean across counted elections (`null` when 0 counted; zero denominators render `n/a` or `unavailable`, never `NaN`).
- Single-issue rendering (`renderIssueSelectionAnalytics`) appends a `Selection votes` section to `renderAnalytics` when `report.selections !== null`, showing the revision-starting-point disclaimer, both stages (selected agent, classification, voter count, margin, winning share, rule, tied candidates on ties, votes per eligible candidate, bound ballots, per-agent stats, stage endorsement matrix), and dropped/unavailable elections.
- Multi-issue summary rendering (`renderSelectionSummary`) outputs requested/completed/excluded runs, the disclaimer, and separate `Plan selection (R3.plan-ballot)` and `Implementation selection (R5.compare-ballot)` blocks each containing stage totals (counted elections by category, total ballots, total self-votes, mean margin, mean winning share), per-election table, per-agent summary table, endorsement matrix (`votes/opportunities`), and dropped elections grouped with explicit `missing`, `superseded`, and `solo` counts and reasons.

#### 4. CLI multi-issue support in `src/cli.ts`

- Update `analytics` allowed flags to `["issue", "issues", "coord-runtime", "product"]` (keeping unknown flags like `--json` rejected).
- Reject positional arguments, reject `--issue` combined with `--issues`, and reject `--product` combined with `--coord-runtime`.
- Single-issue mode (`--issue` or ambient `COORD_ISSUE` without `--issues`): unchanged context and error handling, passing `selectionSource` into `buildAnalytics`.
- Multi-issue mode (`--issues <n,n,...>`):
  - Parse comma-separated positive integers, trimming whitespace, rejecting empty entries, non-positive integers, and duplicate issue numbers, and sort ascending.
  - Note: explicit `--issues` takes precedence over ambient `COORD_ISSUE`.
  - Resolve workspace/runtime root once: fail closed if `--coord-runtime` does not exist or if workspace resolution fails.
  - For each requested issue: locate runtime paths via `existingIssueRuntime` (workspace mode) or `withStoredMailbox(issueRuntimePaths(...))` (explicit `--coord-runtime`). Let workspace-isolation errors and `PathSafetyError` fail closed.
  - If an issue runtime is missing, unreadable, uncompleted (`!completed`), or `abandoned`, record it in `excludedIssues` and emit dropped `missing` entries for both stages with the exact reason — never exposing choices from incomplete or abandoned runs.
  - For each completed non-abandoned run, call `buildIssueSelectionAnalytics`, aggregate via `buildSelectionSummary`, and print `renderSelectionSummary`.
- Update `help` (keeping `coord analytics --issue <issue> [--product <path> | --coord-runtime <path>]` and adding `coord analytics --issues <n,n,...> [--product <path> | --coord-runtime <path>]`) and `commandDescriptions`.

#### 5. Documentation in `docs/analytics.md`

Add a section covering:
- Purpose and caveat (selection identifies a starting point for revision, not final code quality).
- Exact commands to reproduce both single-issue (`coord analytics --issue <n>`) and multi-issue (`coord analytics --issues <n,n,...>`) views with `--product` or `--coord-runtime`.
- Classification definitions, tie-break reporting, margin, winning vote share, and historical rule preservation.
- Explicit table/list of every denominator (`participated`, `eligibleElections`, `winRate`, `selfVotes`, `peerEndorsements` / `eligiblePeerBallots`, endorsement matrix `opportunities`).
- Dropped-election categories (`missing`, `superseded`, `solo`) and privacy guarantees for unpublished batches.
- A concrete example report demonstrating both views.

## Tests

Extend existing test suites with small synthetic fixtures (no external workspace access required):

1. `test/analytics.test.ts` (unit tests for `src/selectionAnalytics.ts` and `src/analytics.ts`):
   - **Outcome classifications & margin/share**: verify 3–0 is `unanimous` (margin 3, share 3/3), 2–1 is `majority` (margin 1, share 2/3), 2–1–1 is `plurality` (margin 1, share 2/4), and 2–2–1 is `tie-break` (margin 0, share 2/5, all tied leaders listed), each contributing exactly 1 win to the recorded winner.
   - **Self-votes vs peer endorsements (acceptance examples)**:
     - 2-agent self-vote tie (A picks A, B picks B, winner A): both have self-vote 1/1, peer endorsements 0/1, only A gets a `tie-break` win, both A and B listed as tied leaders, historical `plurality-active-roster-v1` and `plurality-draw-v2` rules preserved.
     - 3-agent majority (A and B pick A, C picks B): A gets self-vote 1/1 and peer endorsement 1/2, B gets self-vote 0/1 and peer endorsement 1/2, C gets self-vote 0/1 and peer endorsement 0/2; self-votes never inflate peer counts.
   - **Roster drop reopening voting + restart + unpublished privacy**:
     - Prior derived plan decision D1 on `[A, B, C]` superseded after drop of C, followed by an invalidated batch from restart and an unpublished pending batch -> unpublished batch exposes zero choices and no interim tally; once batch 3 publishes and D2 is derived on `[A, B]`, only D2 counts and D1 appears strictly under `superseded` dropped elections.
   - **Cross-roster, cross-stage, and incomplete historical aggregation**:
     - Aggregate multiple synthetic runs with varying rosters (e.g., 2-agent, 3-agent, 4-agent, plus a `reviewed` run with plan-only voting, a `solo` run, a legacy format-3 run with Git-mode ballots, a legacy format-2 run missing `derived`, and a run with a missing/mismatched ballot digest).
     - Verify plan and implementation metrics stay strictly separate, win rate uses `eligibleElections`, peer endorsements use `eligiblePeerBallots`, endorsement matrix tracks exact votes over opportunities across changing rosters, and `missing`, `superseded`, and `solo` elections appear separately in dropped accounting without distorting election rates.

2. `test/cli.test.ts` (end-to-end CLI tests for `coord analytics`):
   - **Single-issue view**: `coord analytics --issue <n> --coord-runtime <path>` renders the `Selection votes` section with published plan and implementation breakdowns, and withholds choices when a ballot batch is still pending/unpublished.
   - **Multi-issue summary view**: `coord analytics --issues <n,n,...>` via both `--coord-runtime` and `--product` summarizes completed runs across different rosters, excludes incomplete/abandoned/missing/solo runs into dropped sections without leaking unpublished choices, and keeps plan and implementation summaries separate.
   - **CLI flag validation**: rejects `--issue` combined with `--issues`, rejects empty/non-integer/duplicate `--issues` values, ignores ambient `COORD_ISSUE` when `--issues` is explicitly provided, preserves `--json` rejection, and preserves `coord analytics --issue` in `--help`.

Verification commands during development and before commit:
- Focused runs while developing: `pnpm vitest run test/analytics.test.ts test/cli.test.ts`
- Mandatory pre-commit hook check: `pnpm check:fast` (lint, typecheck, fast tests, system tests)
- Documentation validation: `pnpm check:docs`
- Coordinator full gate: `pnpm check` (build, `check:fast`, e2e)

## Alternatives Rejected

- **Recomputing tie winners from ballots or aliasing `cursor` to `grok`**: Rejected because historical runs before issue 308 used active-roster order (`plurality-active-roster-v1`) and retained stored agent IDs; recomputing winners or rewriting agent names would falsify historical provenance and violate the reporting-only contract.
- **Reading ballot blobs from the bare mirror via git subprocesses or scanning private response directories**: Rejected because `coord analytics` is fast, read-only, and offline without requiring a bare mirror in unit tests or risking leakage of unaccepted/unpublished private responses; Format 4 already persists published batch metadata, verified immutable archives under `accepted-responses`, `acceptedResponses`, and `response-accepted` journal events locally.
- **Adding a `--json` output mode or a new top-level subcommand (`coord votes`)**: Rejected because the issue explicitly asks to extend `coord analytics` and an existing test in `test/cli.test.ts` asserts that `coord analytics --json` is rejected as an unknown flag.
- **Folding solo runs or incomplete historical runs into zero denominators or failing the whole `--issues` summary on one incomplete historical run**: Rejected because solo work is not an election and historical run lists may contain legacy/incomplete runs whose gaps must be reported explicitly without erasing valid runs or distorting denominators.

## Risks and Mitigations

- **Risk: Leaking unpublished or discarded ballot choices during in-progress runs or after restarts.**
  - *Mitigation*: Never read private response directories (`agents/<agent>/responses`). Only resolve choices for exact `(agent, actionId, responseSha256)` citations present in an effective derived decision whose `evidenceCommitSha` matches a `status === "published"` batch in `ballotBatches` (or legacy completed Git-mode citations), and exclude non-completed/abandoned runs from `--issues` summaries. Add explicit unit and CLI tests asserting unpublished choices do not appear in output.
- **Risk: Under-reporting ties on pre-draw (`plurality-active-roster-v1`) runs where `tiedAgents` is absent in stored state.**
  - *Mitigation*: Always detect ties and populate `tiedCandidates` directly from the bound vote tallies (`leaders.length > 1`), cross-checking against `tiedAgents` when `plurality-draw-v2` is recorded.
- **Risk: Miscounting denominators when rosters differ across issues or when an agent is dropped late (e.g., round 3).**
  - *Mitigation*: Derive each election's electorate and eligible candidates solely from that effective decision's own `activeRoster` and bound candidate inputs (not the final active roster), and verify the exact matrix identities (row vote sums = ballots cast, diagonal = self-votes, off-diagonal column vote/opportunity sums = peer endorsements / eligible peer ballots) in tests.
- **Risk: Breaking legacy format 2/3 read-only analytics or weakening operational format-4 strictness.**
  - *Mitigation*: Keep operational `readStartState`, `readCursorsState`, and `readJournal` unchanged and fail-closed; isolate lenient optional parsing strictly inside the read-only legacy analytics path in `src/state.ts` and cover legacy format-2 and format-3 cases in tests.

## Conclusion

This plan adds read-only, privacy-preserving plan and implementation selection-vote reporting to `coord analytics` for both single-issue (`--issue`) and multi-issue (`--issues`) views, implemented via a focused `src/selectionAnalytics.ts` module wired into `src/state.ts`, `src/analytics.ts`, and `src/cli.ts`, documented in `docs/analytics.md`, and verified with synthetic unit and CLI tests in `test/analytics.test.ts` and `test/cli.test.ts`.
