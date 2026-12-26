# Issue 307 — Report plan and implementation votes

Extend the single-issue report with published election results. Add a second view that compares selected completed runs. A win identifies the starting point for revision and says nothing about final code quality.

## Exact File List to be changed or deleted

- `src/state.ts` — expose completion, profile and the limited cursor evidence needed by the read-only analytics reader.
- `src/analytics.ts` — add election results to the report and share the election text renderer between the two views.
- `src/cli.ts` — handle the issue list, runtime resolution, help and per-run coverage.
- `test/runLoop.decisions.test.ts` — exercise the evidence join against existing publication, drop and restart fixtures.
- `test/analytics.test.ts` — check classification, per-stage totals, denominators, matrix and rendering.
- `test/cli.test.ts` — check both invocations, incomplete runs, legacy coverage and read-only behavior.
- `docs/analytics.md` — document the commands, evidence rules, exclusions, calculations and an example report.

No deletions.

## Exact file list to be created

- `src/electionAnalytics.ts` — one pure module for validating a selection and aggregating validated elections. Both commands need the same publication boundary and calculations. Keeping them together lets the summary run without building phase metrics or reading transcripts.

## Reuse and Scope

Use `AnalyticsRuntimeState` and `readAnalyticsRuntime` for both views. Keep `readStartState`, `readCursorsState`, `readJournal` and the completed format 2/3 header and `readJournalForAnalytics` path intact. In format 4 project the already parsed cursor into the two derived selection slots, ballot batches and the identity, step, round, path and choice fields of accepted selection responses. Reuse `PlanSelectionDerived`, `ImplementationSelectionDerived`, `DerivedInputCitation`, `BallotBatch`, `AcceptedResponse` and `JournalEvent`. Keep this input internal. Only validated election data and coverage may reach `AnalyticsReport`.

Follow the bindings in `computePlanSelectionDerived`, `computeImplementationSelectionDerived` and `responseCitation` in `src/runLoop.ts`. The live `publishedBallotBatch` helper searches the current roster. Reporting instead needs the recorded decision's roster and exact commit. Reuse `ballotBatchKindForStep`, `canonicalBallotPath` and `stepsForProfile`. Leave selection, publication, owner controls, runtime schemas, status output and workflow lifecycles unchanged. No new dependencies, persistent files or fixture files.

Reuse the plurality tests' `election`, `publication`, `selectionTick`, `fixture`, `dropOwnerAgent` and `derivedDecisionJournalDetails`. Reuse `start`, `readJournalFixture` and the publication-latency test in the analytics suite. Use `setup`, `fakeLoop`, `issueRuntimePaths`, `writeCursorsState`, `installFormat4JournalFixture` and the existing format-2 and onboarded-product cases in the CLI suite.

## Implementation

### Choose the runs

- Keep `coord analytics --issue 255` and the existing environment fallback, timing, verification, usage, legacy provenance and missing-journal behavior. Pass the new election data through `BuildAnalyticsInput`, `buildAnalytics` and `renderAnalytics`. Make the input optional for existing callers. A live run can report an already published, decided stage while a later stage remains pending.
- Add `coord analytics --issues 255,256,257` to analytics help and `allowedFlags`. Require a nonempty comma-separated list of positive safe decimal integers, validate with `parseIssue` plus decimal and safe-integer checks, deduplicate numerically and sort. Reject empty tokens, mixed explicit selectors, conflicting location flags, unknown options and positionals with the usual usage exit 2. An explicit list overrides an ambient COORD_ISSUE.
- Resolve each requested number through `existingContext` with an explicit issue value, preserving `--product`, worktree and `--coord-runtime` lookup. Check the saved issue number and require a started journal as in `buildAnalytics`. Read each run once and retain only its election result and coverage. Require saved completion and no abandonment for the summary, even if a terminal gate was journaled before a crash. Report unfinished, missing or unreadable runs by issue with safe reasons and continue with the rest. Print requested and completed counts and a clear empty result if none qualify. Never scan other runs.

### Admit one complete election per issue and stage

1. Use the durable derived slots as the authority. For R3.plan-ballot read the planSelection record, its plan and plan-ballot citations and its sole selectedAgents entry. For R5.compare-ballot read implementationSelection, its implementation and comparison-ballot citations and its winner. Ignore verification, amendment and consensus votes. A journal append can precede cursor replacement. Never resurrect a cleared slot from the last event, a batch, a reviser or a final pin.
2. Use the decision's distinct ordered electorate and eligible candidate citations within it, including zero-vote candidates. Keep the two sets separate. A late drop can preserve a completed multi-agent decision. Do not filter it through today's roster. Exclude single-voter decisions. Where the slot is empty, distinguish solo work (including a drop to one) and a reviewed profile's inapplicable implementation stage from expected elections. Label expected but absent decisions pending on an active run or missing on completion. Formats 2/3 lack the format-4 publication binding. Preserve their existing metrics and label election evidence unavailable, using the started event's profile when known to distinguish solo or inapplicable stages.
3. Require one ballot citation per voter, all naming the same evidence commit. Match one published batch by that commit, stage kind, null round and identical ordered electorate. Check exact cardinality and each roster-indexed response and canonical publication path. Join by voter, action ID and response SHA-256 (the citation's submission SHA), matching the accepted response's stage, null round and cited path. Match by identity even when acceptance order differs. Never open a cited path. Ignore unrelated and discarded responses. The batch and decision input hashes cover different inputs and must not be equated.
4. Only use a choice after the complete binding succeeds. Reject the whole stage on missing, ambiguous or inconsistent bindings, duplicate voters or candidates, missing or ineligible choices, a winner outside the leaders, an inconsistent implementation pin, or a v2 tie list that differs from the leaders (empty for a unique winner). A pending, failed or invalidated batch contributes no choices, partial counts, rates or matrix entries. Emit only a coverage reason on failure. Use fixed diagnostics for malformed ballot data in either view so parser errors cannot echo private values. Never print rationales or open mailboxes, archives or Git evidence.
5. Count superseded decisions separately by distinct issue, stage and decision ID. Follow same-kind supersedes links from the effective record through decision-derived history, deduplicating IDs. Include prior decisions invalidated by a roster reset even while the slot is cleared, using the recorded drop and old electorate. Exclude the retained effective ID. Repeated events, publication attempts and journal-only decisions awaiting cursor replacement earn no wins. Report coverage by issue and stage with exclusion totals by reason, keeping historical removals separate from the current stage's status.

### Calculate and display both views

Use the same election rows for the single-run report and the completed-run summary. Show issue, stage, selected agent, voter count, all candidate counts, recorded algorithm, result category, winning share (winner votes / ballots) and margin (winner votes minus the largest other count, taking an absent runner-up's count as zero).

Classify once in order. Multiple leaders mean a tie-break with zero margin. Print every leader and the recorded policy, either first eligible leader in roster order (plurality-active-roster-v1) or deterministic draw (plurality-draw-v2). Recover the leaders from counts for v1, which lacks a tie list. Preserve the recorded winner without replaying a draw. A sole leader with all votes is unanimous, one with strictly more than half is a non-unanimous majority, and any other sole leader is a plurality.

Group by stage and saved agent ID in stable order. Show elections participated in, ballots cast, eligible elections, wins by category and total wins / eligible elections. Credit exactly one win per included election. Accumulate a voter-row, candidate-column count matrix per stage. Divide each diagonal count by that voter's ballots cast for the self-vote rate. Each candidate's off-diagonal column sum gives peer endorsements received. The opportunity count includes every other voter's ballot in elections where that candidate was eligible, regardless of choice. Show both counts, use pooled fractions and label zero denominators unavailable. Include stage totals for elections, ballots, self-votes and win categories. Document these definitions, list handling and exclusions with both command lines and a worked two-agent tie.

## Tests

- In `test/runLoop.decisions.test.ts`, extend the existing reopened tie and durable-append cases. Check no result while cleared, then one effective result and one superseded ID after republication and restart, even with repeated journal rows. Check v1 and v2 retain their different recorded winners. Use the election helper for a small table of unpublished statuses and mismatched commit, voter, action, digest, path or choice. Assert no result or private contents escape. Include a retained decision with a smaller final roster.
- In `test/analytics.test.ts`, use small in-memory ballots for 3–0, 2–1, 2–1–1 and 2–2–1. Check one category and winner each, tied leaders, zeros, shares and margins. Combine the two self-voters and the three-voter A→A, B→A, C→B examples across issues. Verify each self-voter has 1/1 self and 0/1 peer support in the tie. In the second election A and B each receive 1/2 peer support. Pooled, B has 1/2 self-votes and 1/3 peer support, and C is eligible only once. Check matrix direction, a voter outside the candidate set, separate stage totals and no contribution from incomplete evidence. Extend the latency case to show that publication events alone yield no tally.
- In `test/cli.test.ts`, exercise both selectors with synthetic saved runs, including a duplicate issue, a completed election, solo, legacy, unfinished and missing state. Check deduplication, exclusions, malformed lists, conflicting flags, no interim choice in either output stream, unchanged runtime bytes and preservation of existing single-run sections. Keep fixtures independent of the reference workspaces.

For implementation run `pnpm test:fast test/analytics.test.ts test/runLoop.decisions.test.ts` and `pnpm test:system test/cli.test.ts -t analytics`. Leave mandatory `pnpm check:fast` to the product hook and full `pnpm check` to coordinator verification at the approved pin. This plan submission requires artifact validation only.

## Alternatives Rejected

Counting response-accepted events can expose a discarded private vote. Choosing the newest published batch can associate an earlier decision with the wrong roster. Recomputing the winner can rewrite history. Crawling workspaces or fetching ballot commits adds dependencies and loses the owner's explicit sample boundary.

## Risks and Mitigations

A missing ballot could turn a tie into a majority. Validate before updating any counters and isolate the failure to its stage. Keep run failures separate from stage exclusions so an unreadable issue cannot look like two lost elections. Use the stored agent spelling for attribution and document it. Show counts alongside rates so a small sample or a change in eligibility stays visible.

## Conclusion

The owner can trace each counted win to a published selection and compare support across completed issues. Reporting leaves every saved decision, rule and ballot unchanged.
