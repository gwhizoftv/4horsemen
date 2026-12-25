# Issue 308 — Resolve tied plan and implementation votes independently of roster order

Keep the current plurality tally and eligibility checks. When two or more eligible candidates share the highest vote count, choose among that tied set with a reproducible digest draw. Apply the same rule to plan selection and implementation selection. A tie-break picks a revision starting point and does not rank quality.

## Exact File List to be changed or deleted

- `src/runLoop.ts`
  - Keep `deterministicWinner` tallying accepted active ballots and ignoring choices that are not eligible.
  - Replace the active-roster scan that keeps the first highest count with: unique highest count wins unchanged; otherwise draw among the tied eligible IDs.
  - Pass frozen start identity (`origin`, `issue`) into plan and implementation derivation.
  - Write new selection records with algorithm `plurality-digest-tiebreak-v1` and the canonical `tiedAgents` set.
  - Include `tiedAgents` in `derivedDecisionJournalDetails` when present.
  - On restart, if the last `decision-derived` journal event already has the same `decisionId`, restore that event's algorithm, winner fields, and `tiedAgents` instead of rewriting the outcome from a fresh derive.
- `src/state.ts`
  - Accept both `plurality-active-roster-v1` and `plurality-digest-tiebreak-v1` on plan and implementation selection records.
  - Add optional `tiedAgents` and require it, sorted and unique, on every v2 record; keep v1 records valid without it.
- `src/ownerControls.ts`
  - Pass the frozen start identity into the post-drop recompute of plan and implementation selection.
- `docs/coord-driver.md`
  - Replace the roster-order tie sentence with the digest policy, encoding, collision fallback, recorded fields, and in-flight retention rule.
- `test/runLoop.test.ts`
  - Replace the roster-order tie-break case and update the self-vote plan-selection expectation that currently assumes the first roster seat wins.
  - Add the focused permutation, tally, restart, drop, and pin/reviser cases listed under Tests.
- `test/state.test.ts`
  - Keep the existing v1 selection fixtures readable and add v2 parse cases.
- `test/orderScaffold.test.ts`
  - Pass the frozen start identity into `computeImplementationSelectionDerived`.

No files are deleted.

## Exact file list to be created

None. This issue changes existing modules only.

## Reuse and Scope

- Reuse `deterministicWinner`, `computePlanSelectionDerived`, `computeImplementationSelectionDerived`, `acceptedResponsesAt`, `acceptedAt`, `hasCompleteActiveDenominator`, `publishedBallotBatch`, `computeDerivedInputSetHash`, `deriveDecisionId`, `derivedDecisionJournalDetails`, `lengthPrefixed`, and `sha256` in `src/runLoop.ts`.
- Reuse `planSelectionDerivedSchema`, `implementationSelectionDerivedSchema`, `derivedDecisionBaseSchema`, and journal `details` in `src/state.ts`.
- Reuse `rederiveAfterDrop` and `readStartState` in `src/ownerControls.ts`. Start already freezes `origin` and `issue`.
- Reuse `needsPlanSelectionDerive` and `needsImplementationSelectionDerive` in `src/machine.ts` unchanged: a stored selection whose roster still matches is not re-derived on restart.
- Reuse fixtures already in `test/runLoop.test.ts`: `fixture`, `acceptedResponseFixture`, `publishedBallotBatchFixture`, `dropAgent`, and `dropOwnerAgent`.
- Reuse the existing derived-decision schema cases in `test/state.test.ts` and the implementation-selection setup in `test/orderScaffold.test.ts`.
- Do not change ballot privacy, evidence publication, amendment unanimity, consensus algorithms, revision limits, or `computeDerivedInputSetHash`. The decision hash stays the evidence binding, including roster order; it is not a tie-break input.
- Do not add a source file, helper module, or dependency. The draw lives next to the current tally.
- Ranked voting and extra reviewers stay out of scope.

Draw inputs, all stable and order-independent:

1. Policy version string `plurality-digest-tiebreak-v1`.
2. Frozen `start.origin` as the repository identity, including non-GitHub origins.
3. Decimal `start.issue`.
4. Stage `plan-selection` or `implementation-selection`.
5. Canonical tied IDs: eligible agents whose count equals the maximum, sorted by JavaScript string order.
6. The candidate ID.

Encoding: SHA-256 hex of the concatenation of `lengthPrefixed` UTF-8 fields in that order. The winner is the tied candidate with the lowest digest, compared as lowercase hex. If two or more candidates share that lowest digest, repeat the draw among only those candidates and append one extra length-prefixed decimal collision round starting at `1`, incrementing until one digest is unique. Do not fall back to roster position, agent name, or submission order.

Unique highest vote-getters skip the draw. `tiedAgents` is still recorded as the singleton winner so the outcome can be replayed. Votes for dropped or otherwise ineligible agents stay ignored. Missing ballots or an unpublished batch still return `null`.

In-flight retention: a run that already stored a v1 selection keeps that record across restart while the active roster is unchanged. A run that has published ballots but has not yet derived selection uses v2 when the upgraded coordinator derives. A roster change that legitimately reopens selection writes a new v2 record; the prior journal event remains. Historical v1 records stay readable and are not rewritten.

## Tests

Add or rewrite the fewest cases that fail on the current roster-order winner and pass after the change. Prefer extending existing files.

- `test/runLoop.test.ts`, replacing `uses active roster order as a deterministic ballot tie-break`:
  - Fixture issue 1, origin `/origin.git`, plan self-votes from `claude` and `codex`: winner is `codex`. Reverse roster, reverse eligible list, and reverse ballot insertion; winner stays `codex`. After dropping `claude`, remaining eligible `codex` wins.
  - Same two-agent self-vote at plan stage with issue 2: winner is `claude`. Together with issue 1 this shows either tied candidate can win. Assert exact IDs, not a distribution.
  - Implementation self-votes: issue 1 winner `claude`; issue 3 winner `codex`. Permute roster, candidate/eligible order, and ballot arrival independently.
  - Three-agent self-votes at both stages with roster `claude`, `codex`, `grok`: plan issue 1 winner `claude`; implementation issue 1 winner `claude`. Permute the three orders independently.
  - Plan 2–2–1 with leaders `claude` and `codex`: winner is `codex`, never the third agent. Plan 2–1–1 always selects the unique leader.
  - Incomplete active ballots or a missing published batch still yield `null` from both compute functions.
  - Persist a historical v1 selection, restart the loop, and assert the stored winner, algorithm, and pin are unchanged. Journal a v1 `decision-derived` event, omit the cursor write, then derive again and assert the restored outcome matches the journal rather than a fresh v2 draw.
  - After a drop that reopens selection, a dropped or ineligible agent cannot win. The selected implementation pin and authorized reviser equal the recorded winner.
- `test/runLoop.test.ts`, existing hash case: keep the citation and hash assertions; expect `selectedAgents` `["codex"]` for the issue 1 self-vote fixture, and expect algorithm `plurality-digest-tiebreak-v1` plus `tiedAgents` `["claude", "codex"]`.
- `test/state.test.ts`: v1 records without `tiedAgents` still parse; v2 records require sorted unique `tiedAgents` containing the winner.
- `test/orderScaffold.test.ts`: unique-winner implementation selection still binds the same pin after the seed argument is added.

Focused development command: pnpm vitest run --config vitest.config.ts test/runLoop.test.ts test/state.test.ts test/orderScaffold.test.ts.

The clone pre-commit hook runs `pnpm check:fast`. The coordinator check named at issue start is `pnpm run check`. This plan does not claim those coordinator results.

## Alternatives Rejected

- Keep roster-order ties and only reverse the scan: still gives one seat permanent priority.
- Break ties by agent name or submission time: still a permanent or arrival-order advantage, and timestamps are not stable across replay.
- Draw with `inputSetHash`, action UUIDs, ballot prose, or commit SHAs: those values are order-sensitive or mutable, and the issue excludes them from the draw.
- Fresh randomness: not reproducible.
- Use `githubRepositoryFromOrigin` as the only repository identity: local origins such as the test fixture `/origin.git` would collapse to `null`.
- Change `decisionId` to include the algorithm: that would rewrite the existing hash-bound identity rule and historical records.
- Rewrite stored v1 selections to v2 on restart: that would change earlier decisions.
- Add a new tie-break module or ranked-choice ballots: larger than the issue.

## Risks and Mitigations

- A coordinator upgrade between journal append and cursor write could otherwise re-derive a different winner under the same `decisionId`. Restore the journaled outcome when that identity already exists.
- Optional `tiedAgents` on a strict schema could make old cursors unreadable if required. Require the field only for v2 records.
- `computePlanSelectionDerived` and `computeImplementationSelectionDerived` gain a start-identity argument. Update every current caller, including owner-drop recompute and the two test files that invoke them.
- Existing fixtures that assumed the first roster seat wins a self-vote will fail until their expected winner follows the digest. Update those exact assertions rather than weakening them.
- SHA-256 collision is negligible but specified: collision rounds continue until one digest is unique, without name or roster fallback.
- Documenting the policy in the operator guide must not change amendment serialization, which still uses active-roster order for a different purpose.

## Conclusion

Issue 308 is solved by keeping plurality tally and eligibility, replacing roster-order ties with a length-prefixed SHA-256 draw over frozen origin, issue number, stage, policy version, canonical tied IDs, and candidate ID, recording v2 algorithm plus `tiedAgents`, and leaving already stored v1 decisions intact. Plan and implementation selection share that rule. Tests pin exact winners across issue numbers, order permutations, restart, and drops.
