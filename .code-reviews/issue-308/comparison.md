# Implementation comparison for issue 308

Implementations compared:

- Grok: `ab398402d3b240a8e4da9ae28c45dc0acbae4693`
- Claude: `436b647305c8e2d2e3a9d8ddc81b7ada6fea9d44` (my own implementation)
- Codex: `0363f525502d4831a2a23bed7700c12aefeb1dae`

## Comparison

### Result

All three implement the selected plan, and they agree on every election the workflow
can produce. I recommend Codex as the revision base. It has the smallest change, the
best reuse of test fixtures and no defect that I found. Claude is close behind. Grok
has a validation gap and duplicates test setup.

### How I checked

I compiled the three pins and ran the same 20,000 generated elections through each.
They covered both stages, two to six agents, partial submissions, shuffled orders,
GitHub and local origins, and issues with and without the saved policy. The saved
policy, decision record and journal details were identical in every case, including
2,879 recorded ties and 2,090 elections with no decision. Every record also passed
its own schema.

I did not run the peers' test suites, and no coordinator check results were included
in this action. That is not evidence that they pass.

### Grok findings

**G1. The schema accepts a winner who is not in the roster.**

- **Location:** `src/state.ts:641`, in `validTiedAgents`, and its callers.
- **Rule:** A v2 decision must name an active candidate. The issue says a dropped or
  ineligible agent cannot win a new decision.
- **Failure:** When `tiedAgents` is empty, the function returns true before any roster
  check. I took a valid unique-winner record for codex and changed its roster to
  claude only. Grok accepts it for both plans and implementations. Claude and Codex
  reject it. The current derivation code does not write such a record, so this is a
  gap in stored-state validation, not a wrong selection today.
- **Test:** Parse a v2 record with `selectedAgents: ["codex"]`, `tiedAgents: []` and
  `activeRoster: ["claude"]`, and expect failure. Repeat for an implementation.

**G2. `deterministicWinner` can return an agent with no votes.**

- **Location:** `src/runLoop.ts:452-466`, in `tallySelection`.
- **Rule:** The selected plan says that no valid votes means null, and that leaders
  must have a positive count.
- **Failure:** With active agents claude and codex, eligible IDs claude, codex and
  gone, and both votes for gone, it returns claude with zero votes. Claude and Codex
  return null. The baseline tally had the same flaw. Both selection functions pass
  only active authors, so the workflow does not reach it.
- **Test:** Call the exported function with those inputs and expect null.

**G3. The drop test does not prove that surviving votes are kept.**

- **Location:** `test/runLoop.test.ts:2291-2326`.
- **Rule:** A losing agent's drop must leave the other votes unchanged, and the
  original winner must then be selected from those votes.
- **Failure:** After the drop, the test replaces the accepted submissions and ballots
  with newly built ones. If `dropOwnerAgent` wrongly deleted the survivors' votes,
  this test would still pass.
- **Fix:** Keep the state returned by the drop and add only the reduced publication,
  as Claude and Codex do.

**G4. Test setup is duplicated.**

- **Location:** `test/runLoop.test.ts:228-388`.
- **Rule:** The action asks for existing fixtures to be reused before new ones are
  created.
- **Failure:** `selectionFixture` copies most of the existing `fixture`, and the plan
  and implementation seed helpers largely repeat each other. A later change to the
  required start state must be made in both fixtures.
- **Fix:** Add a roster option to `fixture`, as Codex does, and use one election
  helper for both stages.

**G5. The documentation leaves out what a tie-break means.**

- **Location:** `docs/coord-driver.md:732`.
- **Rule:** The plan requires the guide to say that the draw chooses a starting point
  and does not judge quality.
- **Failure:** The guide never says this, so an owner could read a tie-break win as a
  quality result. The full algorithm is also packed into one long paragraph, which
  makes it hard to replay by hand.

### Claude findings

**C1. The guide does not explain the new decision ID.**

- **Location:** `docs/coord-driver.md:766`.
- **Rule:** The recorded outcome should be explainable from the guide.
- **Failure:** The guide says republishing gives a new decision ID, but not that new
  IDs wrap the evidence hash with the policy, repository hash and issue number.
  Someone who recomputes the old evidence hash will get a mismatch with no
  explanation. Codex documents this.

**C2. The tally returns a tied set that is then discarded for older issues.**

- **Location:** `src/runLoop.ts:441`.
- **Rule:** Records for older issues have no tied set, and helpers should make that
  clear.
- **Failure:** There is no wrong output, because `selectionPolicyFields` drops the
  value. A future caller could still mistake it for recorded data. This is minor.

### Codex findings

I found no defect in Codex's source.

**X1. Its tests do not combine a drop with an issue that has no saved policy.**

- **Location:** `test/runLoop.test.ts:2052` and `test/state.test.ts:313`.
- **Rule:** An older issue must keep its original policy after a drop.
- **Failure:** Both drop cases start with the new policy. If a later change to the
  drop path filled in a missing policy, these tests would still pass. The current code
  behaves correctly.
- **Test:** Drop an agent from a cursor without `selectionPolicy` and expect the field
  to stay absent. Claude's state test already does this.

### Side by side

| Area | Grok | Claude | Codex |
| --- | --- | --- | --- |
| Selection results | Same | Same | Same |
| Schema checks on the winner | Gap (G1) | Complete | Complete |
| Order permutations tested | One order reversed at a time | All combinations | All combinations |
| Drop test uses the surviving votes | No (G3) | Yes | Yes |
| Older issue tested through a drop | No | Yes | No (X1) |
| Upgrade limit documented | No | Yes | No |
| Decision ID wrapper documented | Yes | No (C1) | Yes |
| Combined length of the four code and test files | 11,921 lines | 11,614 lines | 11,524 lines |

The upgrade limit is that older coordinator versions cannot read an issue started with
the new policy.

### Scope and reuse

Each implementation changes only the five approved product files. None adds a file or
dependency, and none changes scheduling, locks, ballot privacy, publication,
amendments, approval gates or consensus.

Codex reuses the most. It uses one digest helper for both the draw and the decision
ID, and it extends the existing test fixture. Claude uses a small local election
helper but builds its three-agent roster by hand in the drop test. Grok adds the most
new helper code.

### Recommendation

Start the revision from Codex and make two small additions from Claude:

1. Test that an older issue still has no saved policy after a drop (X1).
2. Document that older coordinator versions cannot read issues started with the new
   policy.
