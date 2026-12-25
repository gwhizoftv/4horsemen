# Issue 308 — Reproducible selection among tied leaders

## Exact File List to be changed or deleted

- `src/state.ts` — freeze the issue's selection policy at initialization and validate both generations of plan and implementation decisions.
- `src/runLoop.ts` — share the tally and draw across both elections, bind the policy to the evidence hash and record the result in the journal.
- `test/runLoop.test.ts` — extend the selection, evidence and restart regressions and exercise a reopened vote.
- `test/state.test.ts` — extend the existing format and derived decision checks for compatibility and invalid records.
- `docs/coord-driver.md` — replace the roster tie rule in the ballot publication section with the replay procedure, decision fields and upgrade behavior.

No deletions.

## Exact file list to be created

None. The existing decision code, operational state and test suites cover both stages.

## Reuse and Scope

### Freeze one choice of policy per issue

In `src/state.ts`, add an optional strict `selectionPolicy` object to `cursorsStateSchema`, outside the invalidatable `derived` slots. Use a literal `algorithm` of `plurality-draw-v2`, `issueSchema` for `issue` and `digestSchema` for `repositoryHash`. Only `initialCursors(start)` on fresh initialization by `initializeOperationalState` supplies it. Take the issue number and origin from the frozen `StartState`. Use `githubRepositoryFromOrigin` from `src/githubIssue.ts` and `sha256` from `src/hash.ts`. Hash the UTF-8 string `github:` followed by the lowercase owner/repository for supported origins. For other origins hash `origin:` followed by the exact frozen origin. Store only the digest as the repository key.

An absent policy on a format-4 cursor means `plurality-active-roster-v1` for the whole run, even before its first election. Do not default the field on parse, backfill it on write, infer it from a prior decision or upgrade it on restart. Reject unknown versions. The existing cursor spreads in `dropAgent`, `rederiveAfterDrop` in `src/ownerControls.ts` and normal transitions retain this field. This gives both derivation paths the same policy through `CursorsState` without changing call signatures, doing I/O under a lock or consulting live config. Keep the runtime format and historical records unchanged.

### Select only among eligible leaders

Factor the tally behind `deterministicWinner` into one private helper returning the winner and tie metadata or null. Keep the exported string-or-null projection. Both `computePlanSelectionDerived` and `computeImplementationSelectionDerived` use the richer result once, after the existing `acceptedAt`, `acceptedResponsesAt`, `hasCompleteActiveDenominator` and `publishedBallotBatch` checks. Retain the active-only choice counts, ignoring absent or ineligible choices. No valid votes means null. Collect distinct active eligible IDs at the positive maximum in roster order. A sole leader wins directly. For v1 keep the first leader exactly as today.

For a v2 tie, sort a copy of just those leaders in ascending ASCII order using the saved `agentIdSchema` IDs. Use the existing `lengthPrefixed` encoding for each string (decimal UTF-8 byte length, a colon, then its bytes). Each candidate's score is the lowercase hex SHA-256 of the following fields concatenated in order without separators.

1. The literal `plurality-draw-v2`, the 64-character repository hash and the decimal issue number.
2. The exact step ID `R3.plan-ballot` or `R5.compare-ballot`, the decimal number of tied IDs and each sorted tied ID as a separate field.
3. That candidate's ID once more.

Choose the smallest digest by ordinal comparison. Scanning the sorted IDs and replacing only on a strictly smaller digest resolves an exact collision to the smaller ID. No roster position, nonleader, arrival order, evidence hash, pin, UUID, ballot text, time or randomness enters the score. Never sort the live roster or batch.

### Preserve evidence and authority

Keep `computeDerivedInputSetHash` intact, including kind, ordered roster and sorted full `DerivedInputCitation` values from `submissionCitation` and `responseCitation`. Use its output unchanged for v1. For v2 selections only, set `inputSetHash` to SHA-256 of the length-prefixed algorithm, repository hash, decimal issue and that full evidence hash, in that order. Share this small calculation across both selectors. Continue using `deriveDecisionId`, `persistDerivedDecision`, `appendJournal` and the existing supersession and timestamp rules. This separates policies even for identical evidence. Consensus hashing stays untouched.

Extend `planSelectionDerivedSchema` and `implementationSelectionDerivedSchema` with the two allowed algorithm literals and a shared check for `tiedAgents`. Preserve strict v1 shapes with the field absent. Require it for v2, using an empty array for a unique leader or at least two strictly ascending, distinct active candidate IDs including the winner for a tie. Check candidate membership against the decision's own plan or implementation citations. For v2 require one selected plan author or a matching winner, reviser and cited implementation product pin. Keep the existing decision-ID refinements. Persist the algorithm and tied IDs alongside `selectedAgents` or `winner`, `implementationPin` and `reviser` in the cursor and `derivedDecisionJournalDetails`. Copy the array only for v2 selections. Retain the null result for a winning implementation without a pin.

The existing `decide` in `src/machine.ts` and `deriveBoundInputs` consume that recorded authority. Keep ballot privacy, publication order, amendment processing, unanimous gates, solo handling, revision ancestry and the prohibition on dropping an authorized reviser unchanged. No changes to scheduling, locks, dependencies, configuration or agent artifacts.

## Tests

1. In `test/runLoop.test.ts`, replace the roster-first expectation for new runs with a table over both real selectors. Reuse `fixture`, `initialCursors`, `acceptedResponseFixture`, `publishedBallotBatchFixture`, `actionIdFor` and `gitShaFixture`. Build once per case, vary roster, accepted candidate order and accepted ballot order independently across all permutations, and build each matching publication in its roster's order. Keep each agent's pins fixed. For self-votes at GitHub repository example/project, assert these fixed winners (plan then implementation).

   | Issue | claude, codex | claude, codex, cursor |
   | --- | --- | --- |
   | 1 | codex, claude | claude, codex |
   | 9 | claude, codex | codex, claude |

   Assert canonical tied IDs and the same winners for a 2–2–1 split as for its two leaders alone. A 2–1–1 split always selects the sole leader with empty tie metadata. Cover an ineligible choice, no valid votes, missing active ballot, stale or unpublished batch and missing winning pin. With distinct implementation pins check the winner's exact pin, sole reviser, round-one implementation input and designated revision recipient through `deriveBoundInputs` and `decide`.
2. Extend the existing citation-hash and restart tests in `test/runLoop.test.ts`. Update the default local-origin issue 1 tied plan expectation to codex. Compare full v2 records after each change to roster order, publication SHA, candidate pins or response identity (action ID, prose and digest). Rebuild matching batch entries. The evidence ID must change while tied IDs and winner stay fixed. Simulate a crash after journal append but before cursor replacement. Call `runTick` on a fresh `CoordinatorRunLoop` at a later time. Assert one decision event, original time, ID, metadata and winner. Repeat with the policy omitted to verify the old first-in-roster outcome, original unwrapped hash and unmodified v1 journal shape. Check v1 implementation selection on the same legacy run as well.
3. In the same file, extend the fixture locally to three participants for one real `dropOwnerAgent` case. Use the issue 1 three-way plan split above with cursor first. After selection drop claude during plan revision. Assert the prior publication cannot authorize a new decision. Supply a matching reduced publication for the surviving self-votes, then run a fresh tick. Verify codex wins over cursor, the new record supersedes the prior ID, the policy survives and the original journal entry and publication remain intact.
4. In `test/state.test.ts`, extend the `initialize` round trip and hash-bound decision table. Check fresh policy persistence, missing-policy compatibility, equivalent SSH/HTTPS GitHub identity, unknown policy rejection, unchanged v1 records, and v2 unique and tied records. Reject missing, singleton, unsorted, duplicate, inactive or winner-excluding tie data and a mismatched reviser or pin.

During implementation run `pnpm exec vitest run --config vitest.config.ts test/runLoop.test.ts test/state.test.ts`. Leave mandatory checks to the configured hooks and final verification to the coordinator. The full product command is `pnpm check`.

## Alternatives Rejected

Picking the first sorted name would give one agent permanent priority. Drawing from the decision hash would let roster order or republication change the result. Fresh randomness would require an additional durable write before replay. Keeping the policy only on a completed decision would lose it on a drop or before the first vote.

## Risks and Mitigations

Reordering a batch independently of its roster would weaken publication checks. Test valid permutations with matching batch entries and reject stale evidence separately. A crash between journal append and cursor replacement must reproduce the same decision, so retain the frozen policy and existing identity-based deduplication. A roster change can reopen selection only through existing recovery rules. Historical validation uses each record's own roster, preserving earlier decisions after a drop.

## Conclusion

New runs draw reproducibly among tied leaders at both stages. Existing runs keep their original rule and unique leaders still win outright. Document the exact encoding, collision fallback, replay inputs and upgrade boundary. The draw chooses a starting point for revision and conveys no judgment about relative quality.
