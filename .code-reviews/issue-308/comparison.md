# Issue 308 implementation comparison

Bound implementation pins:

- Grok `ab398402d3b240a8e4da9ae28c45dc0acbae4693`
- Claude `436b647305c8e2d2e3a9d8ddc81b7ada6fea9d44`
- Codex `0363f525502d4831a2a23bed7700c12aefeb1dae`

Judged against selected Codex plan `6417769636c0ad6e98959aeeb04a62f36890a1f4`. Coordinator verification results for these pins were not supplied. Missing results are not a pass. No product suite was run for this comparison. The independent draw recomputation below used only the published five-field encoding.

## Comparison

All three pins stay inside the approved five-file map: `src/state.ts`, `src/runLoop.ts`, `test/runLoop.test.ts`, `test/state.test.ts`, and `docs/coord-driver.md`. None creates a new product file, changes `src/ownerControls.ts`, `src/machine.ts`, scheduling, locks, or consensus hashing. Each reuses `deterministicWinner`, `lengthPrefixed`, `sha256`, `githubRepositoryFromOrigin`, `computeDerivedInputSetHash`, `deriveDecisionId`, `persistDerivedDecision`, `appendJournal`, and the existing run-loop and state fixtures.

Each pin freezes `selectionPolicy` only in `initialCursors`, with algorithm `plurality-draw-v2`, the frozen issue number, and a repository hash of `github:` plus the lowercase owner/repository or `origin:` plus the exact origin. An absent policy stays `plurality-active-roster-v1` for the whole run. Unknown algorithms are rejected. `dropAgent` spreads the existing cursors, so the frozen policy survives a drop.

Each pin keeps the plurality tally, ignores ineligible choices, returns null when there are no valid votes, and lets a unique leader win directly. A v1 tie still takes the first leader in persisted active-roster order. A v2 tie copies the leaders into ascending `tiedAgents` without sorting the live roster or batch, scores each leader with the five length-prefixed fields, and redraws equal minima with a sixth round field starting at `1`. The original tied set is recorded even after a redraw. For v2, `inputSetHash` wraps the algorithm, repository hash, issue, and the unchanged evidence hash. Journal details copy `tiedAgents` only for v2 records. A winning implementation still needs a pin, and the reviser is the winner.

The published GitHub `example/project` table reproduces from that encoding: issue 1 plan/implementation pair and trio select codex/claude; issue 4 pair selects codex/claude and trio selects cursor/cursor; issue 7 pair and trio select claude/codex. Local `/origin.git` issue 1 plan self-votes select claude. After the issue 1 three-way plan draw, dropping codex leaves claude over cursor, and dropping cursor keeps codex.

Schema checks keep v1 records free of `tiedAgents`. V2 records require `tiedAgents`, use an empty array for a unique leader, and require a tied set of at least two strictly ascending distinct active cited IDs that include the winner. V2 plan records name one selected author. V2 implementation records require matching winner, reviser, and cited pin. Baseline v1 schemas did not already require those v2 winner, reviser, or pin checks, so leaving them off v1 preserves historical records.

Each pin adds the planned election, evidence, collision, identity, crash, legacy, and drop coverage, plus state checks for policy freeze, missing-policy compatibility, GitHub identity, unknown policy rejection, unchanged v1 records, and invalid v2 tie metadata. Docs record the score encoding, collision rounds, tied set and outcome, upgrade boundary, and replay after a drop.

The remaining differences are not rule breaks. Claude `436b647305c8e2d2e3a9d8ddc81b7ada6fea9d44` and Codex `0363f525502d4831a2a23bed7700c12aefeb1dae` also require a unique v2 winner to be active and cited; Grok `ab398402d3b240a8e4da9ae28c45dc0acbae4693` checks a unique plan winner against plan citations and a unique implementation winner against the cited pin and reviser, which is the unique-record rule in the selected plan. Claude and Codex permute every roster, submission, and ballot order; Grok independently reverses each of those orders. Claude and Codex put the operator text in a dedicated subsection; Grok adds the same encoding, collision, upgrade, and drop-replay rules to the existing ballot-publication paragraph. Codex sorts a local leaders copy in place; Claude and Grok sort a copied array. Those choices do not change the winner, the recorded tied set, or the v1 upgrade boundary.

No implementation finding follows from the bound pins. Each pin solves the issue with the selected frozen-policy draw, reuses the existing tally and decision path, and stays within the approved files.
