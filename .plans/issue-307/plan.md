# Issue 307 — Report plan and implementation votes

Show how each published selection was decided and how agents voted across specified completed runs. A selection identifies the starting point for revision. It says nothing about final code quality.

## Exact File List to be changed or deleted

- `src/state.ts` — expose completion, abandonment, profile and limited election evidence through the read-only analytics reader.
- `src/analytics.ts` — add election results to single-run analytics and share election and coverage rendering with the summary.
- `src/cli.ts` — handle selectors, runtime lookup, error boundaries, help and summary orchestration.
- `test/runLoop.decisions.test.ts` — exercise publication, restart, drop, replacement and retention with real decisions.
- `test/analytics.test.ts` — check classifications, aggregation, denominators and rendering.
- `test/cli.test.ts` — check both commands, workspace resolution, historical records, privacy and read-only behavior.
- `docs/analytics.md` — document both invocations with worked output, evidence requirements, exclusions and formulas.
- `docs/repo-map.md` — name the election module in Analytics and Reporting on a finished run.

No deletions.

## Exact file list to be created

- `src/electionAnalytics.ts` — one pure module to admit complete elections and aggregate them. Both views need identical publication and counting rules. Keeping these independent of single-run phase metrics lets the summary skip transcript reads.

## Reuse and Scope

Extend `AnalyticsRuntimeState` and `readAnalyticsRuntime`. Keep `readStartState`, `readCursorsState` and `readJournal` strict for format 4. Project just the two selection slots, batch bindings and required accepted response fields using `PlanSelectionDerived`, `ImplementationSelectionDerived`, `DerivedInputCitation`, `BallotBatch` and `AcceptedResponse`. Use `JournalEvent` for provenance, profile and replacement history. Keep the projection internal. Only validated elections and coverage enter `AnalyticsReport`.

Follow `computePlanSelectionDerived`, `computeImplementationSelectionDerived`, `responseCitation` and `publishedBallotBatch` in `src/runLoop.ts`. The live batch lookup uses the current roster. Historical lookup needs the decision's own roster and exact commit. Reuse `ballotBatchKindForStep`, `canonicalBallotPath` and `stepsForProfile`. Leave selection, publication, owner controls, storage formats, operational readers, scheduling and workflow lifecycles unchanged. No dependencies, persistent files or external fixtures are needed.

Reuse `fixture`, `election`, `publication`, `selectionTick`, `dropOwnerAgent` and `derivedDecisionJournalDetails` from the plurality tests. Extend the analytics suite's `start`, `readJournalFixture` and publication-latency case. Use `setup`, `fakeLoop`, `issueRuntimePaths`, `writeCursorsState`, `installFormat4JournalFixture` and the CLI's existing format-2 and onboarded-product cases.

## Implementation

### Choose the runs

Keep `coord analytics --issue 255`, the COORD_ISSUE fallback, `existingContext` lookup, timing, verification, publication latency, usage and legacy provenance. Add optional election input to `BuildAnalyticsInput` and pass results through `buildAnalytics` and `renderAnalytics`. A live run can show a decided plan while comparison is pending.

Add `coord analytics --issues 255,285 --coord-runtime /first --coord-runtime /second` to help and allow `--issues` in analytics. An explicit list overrides COORD_ISSUE. Trim comma-separated tokens, require decimal digits, use `parseIssue`, check for positive safe integers, deduplicate numerically and sort. Reject empty tokens, mixed issue selectors, product plus runtime, unknown flags and positionals with exit 2. In `parseArgs` collect repeated runtime values only for analytics and permit repetition only with the list selector. Preserve other duplicate checks. Each value is a whole filesystem path, including any commas.

1. Resolve location once before handling individual runs. For explicit roots, resolve relative to the caller, check every root exists and is a directory and apply `resolveSafeCoordRoot` without creation. Otherwise use `resolveStart` for the product or calling worktree and retain the workspace and nested legacy lookup rules. Invalid roots and workspace lookup failures exit 2.
2. For each distinct issue probe only its named directory via `issueRuntimePaths` in each explicit root. Enforce `assertNoSymlink` on runtime paths. Reject multiple matches before reading state, even if one copy is corrupt. Use `withStoredMailbox` for a unique match. In workspace mode use `existingIssueRuntime` and treat null as missing. Keep dual matches, wrong-workspace conflicts and all `PathSafetyError` failures fatal with exit 2. Separate these from file errors at lookup time, including start header reads in `matchesConfig` and `withStoredMailbox`. Give the two workspace conflicts a distinct error type in the CLI so recovery can propagate them without matching message text. Preserve existing diagnostics for other commands.
3. Read each matched run once for analytics. Require the saved issue to match, a started journal, saved completion and no abandonment. Abandonment takes precedence even when completed is true. Report missing, mismatched, abandoned, unfinished or unreadable runs individually and keep valid runs. Render after lookup succeeds, with distinct requested and included counts and an explicit empty sample if none qualify. Run exclusions never add stage drops.
4. In both views isolate state and journal read errors, including during lookup. Use fixed issue-specific diagnostics without parser messages, snippets, paths from damaged data or private values. Keep safe single-run errors such as “No journal exists for issue N” and the existing unfinished legacy refusal. Never read ballot files, archives, mailboxes or Git objects, or emit rationales. Summary mode retains only election results and coverage.

### Read historical evidence

Keep the unchanged shared start header and analytics cursor header checks, matching format versions and `readJournalForAnalytics` with its skipped-record count. For formats 2 and 3, read raw records with `readJsonFile` and validate the same headers. Parse optional metadata separately inside analytics. Try `workflowProfileSchema` on the saved profile, then on the started event's profile. Unknown optional fields must leave legacy timing available. Read abandonment when recorded. Distinguish an unfinished legacy header with a typed analytics error before loading its journal so the summary can count it as unfinished while the single-run refusal remains intact.

For completed format 3, use `safeParse` on each derived slot independently with `planSelectionDerivedSchema` and `implementationSelectionDerivedSchema`. Project the relevant fields from accepted Git submissions with `acceptedSubmissionSchema` field validators. Require one ballot citation per voter and exactly one accepted entry per citation matching step, null round, agent, 40-hex Git submission SHA and path, with a recorded eligible choice. Use the common decision checks below. A missing, duplicated or inconsistent match makes only that stage unavailable. Format 2 lacks this proof. Never use the Git fallback for format 4.

### Admit one election per issue and stage

1. Read only the effective derived slots. For R3.plan-ballot use planSelection, plan and plan-ballot citations and the single selectedAgents entry. For R5.compare-ballot use implementationSelection, implementation and comparison-ballot citations and the saved winner. Require the recorded rule. Ignore verification, consensus and amendment votes. Never reconstruct a cleared slot from a journal entry, batch, reviser or final pin.
2. Use the decision's distinct ordered electorate. Eligible candidates are the agents with corresponding candidate citations within that electorate. Reject duplicates and include zero-vote candidates. Voters need not all be candidates. A retained multi-agent election keeps its full denominator even after a late drop. Exclude single-voter decisions. Where no multi-agent election applies, identify known solo work (including reduction to one) and a reviewed profile's unscheduled comparison separately before assessing missing evidence. Label expected absent decisions pending on live runs and missing on completion.
3. For format 4 require one ballot citation per voter, all with the same evidence commit. Find exactly one published batch at that commit with the matching stage kind, null round and identical ordered roster. Require exact response and path counts. At each roster index match voter, action ID and response SHA-256 to the citation's agent, action ID and submission SHA. Require the canonical publication path in the batch, citation and accepted response. Join exactly one entry in `acceptedResponses` by that identity, step, null round and path regardless of acceptance order. Only these cursor responses supply choices. Batch and decision input hashes cover different data, so comparing them would drop valid elections.
4. Validate the entire set before counting. Require eligible choices, a recorded winner among the leaders and, under both policies, an implementation reviser equal to the winner and implementation pin equal to that winner's cited product pin. For v2 require the saved tied agents to match the sorted leaders, empty for a sole leader. Missing or conflicting proof yields only a coverage reason. Pending, failed, invalidated, discarded and unrelated responses or batches give no choices, interim tallies or aggregate contributions.
5. Count superseded IDs once per issue and stage. Follow same-kind supersedes links from the effective decision through decision-derived history with a visited set. Also count a prior ID when a subsequent recorded agent drop invalidates its electorate and the saved roster confirms removal, even while the slot is cleared. Exclude any retained effective ID. A journal append alone can precede cursor replacement and proves neither a win nor supersession. Report current stage coverage by issue and separate stage totals for missing or unavailable evidence, solo, outside profile and historical supersessions.

### Calculate and display both views

Show each election's issue, stage, selected agent, voter count, votes per eligible candidate, recorded algorithm and one category. Multiple leaders mean a tie-break. Show every leader and the recorded policy, first eligible leader in roster order for plurality-active-roster-v1 or deterministic draw for plurality-draw-v2. Recover v1 leaders from counts and preserve the recorded winner without replaying the draw. A sole leader with all votes is unanimous, one with strictly more than half is a non-unanimous majority, and any other sole leader is a plurality.

Winning share is winner votes divided by counted ballots. Margin is winner votes minus the highest other count, zero for a tie, with a missing runner-up worth zero votes. Show both per election. In the summary show each stage's arithmetic mean margin and mean winning share, giving each election equal weight and rounding only for display.

Keep stages separate and order saved agent IDs consistently. Show stage totals for elections, ballots, self-votes and win categories. Per agent show elections participated in, ballots cast, eligible elections, wins by category and win rate (total wins over eligible elections). Each election gives one win.

For every voter row and candidate column show votes over opportunities. Add one opportunity whenever that voter cast a counted ballot while that candidate was eligible, including on the diagonal. Show zero votes over a positive denominator explicitly and use n/a for zero opportunities or any undefined rate or mean. Self-vote rate divides diagonal votes by all ballots cast by that voter, including voter-only appearances. Peer endorsements received and eligible peer ballots are the off-diagonal column sums of votes and opportunities. Pool counts before dividing.

Document both commands and concrete single-run and multi-run output, including a two-root invocation for the issue's split sample. Work through a two-agent tie and a different roster. Show stage totals and means, per-election share and margin, win rates, self and peer fractions, the matrix with denominators, run exclusions and separate missing, superseded, solo and outside-profile counts. Explain saved identities, list handling, evidence limits and why wins measure selection only.

## Tests

- In `test/runLoop.decisions.test.ts` use canonical accepted response paths in `election` before derivation for report cases. Extend the durable-append test to expect no win before cursor replacement, one after restart and no supersession on either side. Extend “reopens a tied selection after dropping %s” through a cleared slot, discarded vote and invalidated unpublished batch, republication and reload. Expect no interim tally, then one effective result and one superseded ID despite repeated events. Check a retained election with a smaller final roster. Reuse the fixture for both policies' recorded winners and a compact rejection table covering unpublished states, wrong round, roster order, membership, commit, step, action, digest, path, choice, tied leaders and mismatched reviser or product pin under both policies.
- In `test/analytics.test.ts` classify 3–0, 2–1, 2–1–1 and 2–2–1 with one winner each. Check leaders, zeros, shares and margins. Combine an A/B self-vote tie with A→A, B→A, C→B in the same stage. Each self-voter starts at 1/1 self and 0/1 peer. In the second election A and B each receive 1/2 peer support. Pooled B has 1/2 self and 1/3 peer, C is eligible once, mean margin is 0.5 and mean share is 7/12. Verify eligibility-based win rates, matrix direction, zero votes versus no opportunity across disjoint pairs, voter-only participation, separate stages and empty denominators. Extend the latency test to prove publication alone gives no tally.
- In `test/cli.test.ts` extend analytics cases with synthetic runs in two temporary roots, one containing a comma. Check both selectors, environment precedence, sorted deduplication, a valid run alongside missing, unreadable, mismatched, unfinished and completed-but-abandoned runs, and empty coverage. Check exit 2 for malformed flags, one bad root alongside a good one, ambiguous matches, unsafe paths, unknown product and workspace collisions. Exercise completed and unfinished formats 2 and 3, unknown profile, legacy solo and reviewed exclusions, and complete format-3 Git evidence versus a missing citation. Preserve single-run sections, provenance and read-only bytes. Put a private choice in a malformed response-accepted journal line and assert neither stream leaks it in either view.

For implementation run `pnpm test:fast test/analytics.test.ts test/runLoop.decisions.test.ts` and `pnpm test:system test/cli.test.ts -t analytics`. Keep analytics in CLI test names. The product hook owns `pnpm check:fast` and the coordinator owns final `pnpm check` at the approved pin. This plan requires only artifact validation.

## Alternatives Rejected

Scanning workspaces would change the requested sample. Splitting runtime paths on commas would break legal directory names. Reading the latest batch or journal choices could expose discarded ballots. Replaying elections could rewrite historical winners. Requiring private archives would lose provable elections after archive cleanup.

## Risks and Mitigations

A single lost ballot can turn a tie into a majority. Admit complete stages atomically and expose gaps separately from run exclusions. Changing rosters can distort comparisons. Show the denominators beside each rate and use the electorate saved at decision time. Keep tests synthetic and independent of the owner's workspaces.

## Conclusion

The owner can trace counted wins to published decisions and compare support across completed issues without changing workflow state or voting rules.

## Review Dispositions

Revised selected plan `fb9651c52c2863b925294852274db45f7595ead1` using the three ballots published at `ea7b84dfeff4cc97a4bf50718096c51d80d5b91f`. All required changes are incorporated. Related findings from the other proposals are covered below as well.

### Claude review `1776a12ee8be9b60a9cfd0cfc0d8b35ee02d5673`

- [ballot:claude#1] [ballot:claude#2] Incorporated finding 1 and the root validation request in Choose the runs and the two-root CLI cases. Repeated flags support the reported 17/3 split and preserve literal commas.
- [ballot:claude#3] Incorporated finding 2 in Calculate and display both views and the changing-roster matrix assertions.
- [ballot:claude#4] [ballot:claude#5] Incorporated finding 11 and unfinished legacy handling in Read historical evidence and the complete, incomplete and unfinished CLI fixtures.
- [ballot:claude#6] Incorporated finding 3 in the changed file list with both repository map entries.
- [ballot:claude#7] Incorporated the full reporting checklist in the display rules, worked examples and aggregation tests.
- Incorporated findings 4–10 in the profile exclusions, system test command, cursor-only choice source, real drop and restart tests, abandonment guard, supersession logic and retained-roster case, respectively.

### Codex review `29e5f4b2d66c812fabbd30c9a473dd7036097a02`

- [ballot:codex#1] [ballot:codex#2] Incorporated findings 3 and 10 in Choose the runs and CLI tests for two roots, saved identity, fatal lookup errors and recoverable exclusions.
- [ballot:codex#3] Incorporated pairwise opportunities in the matrix and mixed-roster tests.
- [ballot:codex#4] [ballot:codex#5] Incorporated findings 5, 7 and 8 in the separate Git join, tolerant analytics metadata, stage exclusions and legacy CLI tests.
- [ballot:codex#6] Incorporated finding 2 in the supersession rule and real crash, reset, discard and retention cases.
- [ballot:codex#7] Incorporated findings 1 and 4 in the fixed diagnostics, malformed-journal test, exact batch binding and two-policy winner, reviser and pin checks.
- Incorporated findings 6 and 9 by limiting the map to the listed files and using the system suite for CLI tests.

### Antigravity review `5763df2062afc112a29f72d57c14c626c6ca8cbd`

- [ballot:antigravity#1] Incorporated Codex finding 1 and Claude findings 1 and 5 in location validation, repeated root handling, abandonment checks and CLI errors.
- [ballot:antigravity#2] Incorporated Codex finding 2 in matrix fractions and zero-opportunity tests.
- [ballot:antigravity#3] Incorporated Codex finding 3 and Claude finding 4 in the historical reader, profile handling and legacy CLI fixtures.
- [ballot:antigravity#4] Incorporated per-stage means, their arithmetic tests and concrete output for both documented views in Calculate and display both views and Tests.
- [ballot:antigravity#5] Incorporated both map rows in the file list, with the narrow scope from Claude finding 2.
- Incorporated Claude findings 3 and 6 and Antigravity findings 1–3 in the publication checks, confirmed replacement history, cursor-only choices and real invalidation and restart fixtures.
