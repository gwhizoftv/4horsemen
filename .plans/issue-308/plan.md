# Issue 308 — Reproducible selection among tied leaders

## Exact File List to be changed or deleted

- `src/state.ts` — freeze the issue's selection policy at initialization and validate both generations of plan and implementation decisions.
- `src/runLoop.ts` — share the tally, individual candidate scores and collision redraw across both elections, bind the policy to the evidence hash and journal the result.
- `test/runLoop.test.ts` — extend the selection, evidence and restart regressions and exercise reopened votes after dropping a winner or a losing candidate.
- `test/state.test.ts` — extend the existing format and derived decision checks for compatibility and invalid records.
- `docs/coord-driver.md` — document the score encoding, collision rounds, tied set and outcome, upgrade boundary and replay after a drop in the ballot publication section.

No deletions.

## Exact file list to be created

None. The existing decision code, operational state and test suites cover both stages.

## Reuse and Scope

### Freeze the policy at issue start

In `src/state.ts`, add an optional strict `selectionPolicy` object to `cursorsStateSchema` alongside the `derived` slots so clearing decisions leaves the policy intact. Use a literal `algorithm` of `plurality-draw-v2`, `issueSchema` for `issue` and `digestSchema` for `repositoryHash`. Only `initialCursors(start)` on fresh initialization by `initializeOperationalState` supplies it. Take the issue number and origin from the frozen `StartState`. Use `githubRepositoryFromOrigin` from `src/githubIssue.ts` and `sha256` from `src/hash.ts`. Hash the UTF-8 string `github:` followed by the lowercase owner/repository for supported origins. For other origins hash `origin:` followed by the exact frozen origin. Store only the digest as the repository key.

An absent policy on a format-4 cursor means `plurality-active-roster-v1` for the whole run, even before its first election. Do not default the field on parse, backfill it on write, infer it from a prior decision or upgrade it on restart. Reject unknown versions. The existing cursor spreads in `dropAgent`, `rederiveAfterDrop` in `src/ownerControls.ts` and normal transitions retain this field. This gives both derivation paths the same policy through `CursorsState` without changing call signatures, doing I/O under a lock or consulting live config. Keep the runtime format and historical records unchanged.

### Select only among eligible leaders

Factor the tally behind `deterministicWinner` into one private helper returning the winner and tie metadata or null. Keep the exported string-or-null projection. Both `computePlanSelectionDerived` and `computeImplementationSelectionDerived` use the richer result once, after the existing `acceptedAt`, `acceptedResponsesAt`, `hasCompleteActiveDenominator` and `publishedBallotBatch` checks. Retain the active-only choice counts, ignoring absent or ineligible choices. No valid votes means null. Collect distinct active eligible IDs at the positive maximum in roster order. A sole leader wins directly. For v1 keep the first leader exactly as today.

For a v2 tie, copy the leaders' saved `agentIdSchema` IDs in ascending ASCII order into `tiedAgents`. Never sort the live roster or batch. Score each leader independently. Use the existing `lengthPrefixed` encoding for each string (decimal UTF-8 byte length, a colon, then its bytes). Each candidate's initial score is the lowercase hex SHA-256 of exactly five fields concatenated in order without separators.

1. The literal `plurality-draw-v2`.
2. The 64-character lowercase hexadecimal repository hash.
3. The decimal issue number without leading zeros.
4. The exact step ID `R3.plan-ballot` or `R5.compare-ballot`.
5. The candidate's own ID.

Choose the smallest digest by ordinal comparison. If several candidates share that minimum, keep only those candidates and recompute each digest over its original five fields with a sixth length-prefixed string, the decimal collision round starting at `1`. Increment the round and repeat on the remaining equal minima until one wins. Each redraw uses the original fields and just the current round. Record the full original vote tie even when a redraw narrows the field. Replay uses the same rule and needs no additional persisted state.

The tied list and its size stay out of the scores. Dropping a losing self-voter therefore preserves the order among surviving leaders when their votes stay the same. Roster position, name order, arrival order, evidence hash, pin, UUID, ballot text, time and randomness have no role in the draw.

### Preserve evidence and authority

Keep `computeDerivedInputSetHash` intact, including kind, ordered roster and sorted full `DerivedInputCitation` values from `submissionCitation` and `responseCitation`. Use its output unchanged for v1. For v2 selections only, set `inputSetHash` to SHA-256 of the length-prefixed algorithm, repository hash, decimal issue and that full evidence hash, in that order. Share this small calculation across both selectors. Continue using `deriveDecisionId`, `persistDerivedDecision`, `appendJournal` and the existing supersession and timestamp rules. This separates policies even for identical evidence. Consensus hashing stays untouched.

Extend `planSelectionDerivedSchema` and `implementationSelectionDerivedSchema` with the two allowed algorithm literals and a shared check for `tiedAgents`. Preserve strict v1 shapes with the field absent. Require it for v2, using an empty array for a unique leader or at least two strictly ascending, distinct active candidate IDs including the winner for a tie. Check candidate membership against the decision's own plan or implementation citations. For v2 require one selected plan author or a matching winner, reviser and cited implementation product pin. Keep the existing decision-ID refinements. Persist the algorithm and tied IDs alongside `selectedAgents` or `winner`, `implementationPin` and `reviser` in the cursor and `derivedDecisionJournalDetails`. Copy the array only for v2 selections. Retain the null result for a winning implementation without a pin.

The existing `decide` in `src/machine.ts` and `deriveBoundInputs` consume that recorded authority. Keep ballot privacy, publication order, amendment processing, unanimous gates, solo handling, revision ancestry and the prohibition on dropping an authorized reviser unchanged. No changes to scheduling, locks, dependencies, configuration or agent artifacts.

## Tests

### Elections and evidence

In `test/runLoop.test.ts`, replace the roster-first expectation for new runs with a table over both real selectors. Reuse `fixture`, `initialCursors`, `acceptedResponseFixture`, `publishedBallotBatchFixture`, `actionIdFor` and `gitShaFixture`. Extend the fixture locally for the specified voters. Keep distinct pins and response identities stable per agent. Use one accepted ballot per active voter, matching its action ID and digest in the published batch in roster order. Independently permute the roster, accepted submissions and ballot arrival order for each two- and three-way self-vote case. Assert the sorted tied IDs and the following exact winners for GitHub repository example/project.

| Issue | Plan, claude and codex | Implementation, claude and codex | Plan, adding cursor | Implementation, adding cursor |
| --- | --- | --- | --- | --- |
| 1 | codex | claude | codex | claude |
| 4 | codex | claude | cursor | cursor |
| 7 | claude | codex | claude | codex |

Use the same table support for these issue 4 cases at both stages.

- **2–2–1**. The five active voters claude, codex, cursor, antigravity and opencode choose claude, codex, cursor, claude and codex respectively. Only claude and codex tie. Expect codex for plan and claude for implementation, even though cursor would win a three-way tie.
- **2–1–1**. The four active voters claude, codex, cursor and antigravity choose claude, codex, cursor and cursor respectively. Expect cursor at both stages with an empty tied set.

Check that an ineligible choice is ignored and that no valid votes, a missing active ballot, stale or unpublished evidence, or a missing winning implementation pin yields null. Check the winning implementation's pin and sole reviser against the decision and journal. Confirm the round-one product input and designated revision recipient through `deriveBoundInputs` and `decide`. For the exceptional redraw, use a scoped Vitest spy on `sha256` for candidate scoring only. Give two of three leaders equal minimum scores, then let the later ID win the first redraw. Check only the two minima were rescored with the extra round field and all three tied IDs remain recorded. Restore the spy.

### Decision identity, restart and drops

Extend the existing citation and replay tests in `test/runLoop.test.ts`.

1. For the default local origin `/origin.git`, issue 1 plan self-votes by claude and codex now select claude. Compare the original raw `computeDerivedInputSetHash` result separately against the reversed-roster and changed-kind raw hashes with the same citations. Assert the exact v2 wrapper over the original raw hash independently. Compare full v2 derivations after varying roster order, candidate pin or response identity (action ID, prose and digest), rebuilding matching batches. Also replace only the publication commit SHA in a separate matching fixture. Each change must alter the decision ID while preserving the tied IDs and winner.
2. Replay the crash between journal append and cursor replacement with GitHub example/project issue 1, claude first and two plan self-votes. Call `runTick` on a fresh `CoordinatorRunLoop` at a later time. Check one decision event, original time, ID, algorithm, tied set and codex as winner. Repeat on an older cursor missing the policy. Expect claude, the original raw hash, unchanged v1 journal shape and no new policy after restart. Check v1 implementation selection on the same legacy run too.
3. Parameterize one `dropOwnerAgent` test with the issue 1 three-way plan self-votes in roster order cursor, claude, codex. After codex wins, drop either codex or cursor during plan revision. Check selection reopens and the old publication cannot authorize a decision. Supply a matching reduced publication for the surviving self-votes and run a fresh tick. Removing codex selects claude over cursor. Removing cursor retains codex over claude. In both cases verify the new tied set excludes the dropped agent, the new record supersedes the prior ID, the policy survives and the original journal event and publication remain intact.

### State and verification

In `test/state.test.ts`, extend the `initialize` round trip and hash-bound decision table. Check fresh policy persistence, missing-policy compatibility, equivalent SSH/HTTPS GitHub identity, unknown policy rejection, unchanged v1 records, and v2 unique and tied records. Reject missing, singleton, unsorted, duplicate, inactive or winner-excluding v2 tie data, tie metadata on v1, and a mismatched v2 reviser or pin.

During implementation run `pnpm exec vitest run --config vitest.config.ts test/runLoop.test.ts test/state.test.ts`. Leave mandatory checks to the configured hooks and final verification to the coordinator. The full product command is `pnpm check`.

## Alternatives Rejected

Picking the first sorted name even on a digest collision gives one name priority. Including the tied list in every score can reverse the order of surviving candidates when a loser leaves. Drawing from the decision hash would let roster order or republication change the result. Fresh randomness would require an additional durable write before replay. Keeping the policy only on a completed decision would lose it on a drop or before the first vote.

## Risks and Mitigations

Reordering a batch independently of its roster would weaken publication checks. Test valid permutations with matching batch entries and reject stale evidence separately. A crash between journal append and cursor replacement must reproduce the same decision, so retain the frozen policy and existing identity-based deduplication. A roster change can reopen selection only through existing recovery rules. Historical validation uses each record's own roster, preserving earlier decisions after a drop.

## Conclusion

New runs draw reproducibly among tied leaders at both stages. Existing runs keep their original rule and unique leaders still win outright. Document the exact encoding, collision fallback, replay inputs and upgrade boundary. The draw chooses a starting point for revision and conveys no judgment about relative quality.

## Review Dispositions

Revised selected plan `6a50f5ecf7ea444618ddb445c02630c633305473` against the three ballots published at `c51a2857fb2458f3372cbab88ae68a38108d5e57`. The changes fit the original five files.

- **Claude review** `3e106172f4bf5d3798dc629036e0cc33114b0c70`. Incorporated X1, [ballot:claude#1] and [ballot:codex#1] in “Select only among eligible leaders” and the election table. The five fields exclude the other IDs and their count. Recomputed the local winner, both stages, the restart comparison and both drop outcomes. Incorporated [ballot:claude#2] in the losing-candidate branch of the drop test. The concerns about the other proposals in G1–G3 and C1–C3 are covered here by the frozen policy, exact encoding and policy-bound ID, fixed results, normalized origin and failure cases.
- **Grok review** `bb59196265a4b394a5790654af2b6e51cf3b5af4`. Incorporated the first finding on this plan, [ballot:grok#1] and [ballot:codex#2] in the collision rounds and scoped redraw test. The round field resolves equal scores without name priority. Incorporated the second finding, [ballot:grok#2], [ballot:claude#3] and [ballot:codex#3] in “Elections and evidence” with five and four named voters, exact choices and winners at both stages. The upgrade and republication concerns raised on the other proposal are covered by the initialization and replay cases.
- **Codex review** `9859d563885e2f68150979af363164f56836a1bf`. Incorporated the citation-test concern from finding 4, [ballot:codex#4], [ballot:claude#4] and [ballot:grok#3] in “Decision identity, restart and drops”. The raw comparisons, wrapper check and full republication comparison are independent. Findings 1–3 concerned another proposal. This design specifies each score field, preserves legacy sessions and exercises a changed evidence commit with unchanged ballots.
