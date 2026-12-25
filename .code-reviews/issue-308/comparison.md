## Comparison

I recommend the Codex implementation. Claude also meets the election requirements on the paths I reviewed. The main difference is how closely the tests model published evidence. Grok has two reproducible edge cases in validation and the exported tally.

All three pins limit product changes to the five approved files. They reuse the origin parser, hash and citation helpers, publication checks and journal. Each separates the candidate score from the evidence hash, redraws only equal minima and keeps issues without a policy on v1. None changes private ballot handling, scheduling, consensus, amendment gates or revision ancestry. None adds a dependency or a product file.

### Codex `0363f525502d4831a2a23bed7700c12aefeb1dae`

`src/runLoop.ts:403–448,522–537` shares the encoding and decision fields across both elections. Seeding counts from active eligible IDs preserves legacy order, removes duplicates and excludes zero-vote outcomes. Both selectors pass their already checked ballots into the tally. `src/state.ts:662–682` checks even a sole winner against the record's own roster and citations.

`test/runLoop.test.ts:1853–1945,1988–2077` extends the existing fixtures, keeps distinct response identities fixed across all independent permutations and rebuilds publication entries in roster order. It checks the pin and reviser across permutations, isolates a changed publication commit, and exercises both drops through fresh ticks while preserving the original event and batch. The mirror stub limits these tests to coordinator behavior. `docs/coord-driver.md:745–781` specifies both the score and the decision hash.

### Claude `436b647305c8e2d2e3a9d8ddc81b7ada6fea9d44`

`src/runLoop.ts:402–441,497–505` has a clear score loop and shared policy wrapper. `src/state.ts:649–704` validates membership, citations and implementation authority for both unique and tied outcomes. The tests reuse the publication fixture, cover the full permutation matrix, check the sole revision recipient and isolate implementation republication. The collision spy checks the exact candidates and round. The replay guide also explains downgrade compatibility.

**Fixture limitation.** `test/runLoop.test.ts:126–129,177–181,1863–1865`. Each voter should retain a distinct action ID across permutations so the test can detect a misbound publication. Claude, Codex and Cursor all default to the same first-character code and index zero. Swapping just their action IDs leaves these test batches identical. The response digests still distinguish voters. An assertion that the set of action IDs has the roster's size would expose this gap. Grok uses the same defaults at `test/runLoop.test.ts:125–129,307–329,367–380`.

### Grok `ab398402d3b240a8e4da9ae28c45dc0acbae4693`

**Inactive sole winner.** `src/state.ts:640–646,657–661,673–678`. Every v2 winner must belong to the decision's own active roster, including when `tiedAgents` is empty. The empty-array return skips membership. Both schemas accepted a cited Codex winner with only Claude in the record's roster. The accepted implementation record also named Codex as reviser with its matching pin. Start with a valid unique decision for each stage, remove the winner only from the record's roster and expect parsing to fail.

**Zero-vote projection.** `src/runLoop.ts:447–468`. The exported `deterministicWinner` must return null when no active eligible candidate received a vote. With Claude and Codex active, both choosing Cursor and a caller's eligibility list still containing all three, the map is nonempty and the initial best count of −1 admits Claude with zero votes. I reproduced this at both stages. The normal derivations narrow eligibility through `acceptedAt`, so this failure is confined to the helper with a stale list.

**Order coverage.** `test/runLoop.test.ts:296–298,355–357,2016–2022`. Roster, candidate and ballot order must vary independently. Reversing the roster also reverses both default arrival orders, so the test misses a reversed roster with both original arrival orders. The separate runtime setup and two seed helpers duplicate much of the existing fixture while covering fewer combinations. The split-vote, redraw and restart cases are focused on the issue.

### Verification

I ran focused in-memory probes against the bound state schemas and exported tally functions. All three accepted the valid controls. Claude and Codex rejected the inactive winner and returned null for the stale eligibility case. No candidate check results were attached to these pins. During Codex implementation the two targeted files passed 301 tests, followed by an 11-test selection rerun after fixture changes. Final verification remains with the coordinator.
