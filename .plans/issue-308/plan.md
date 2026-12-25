# Plan: issue 308, resolve tied votes independently of roster order

## Summary

Keep the vote tally. When two or more eligible candidates share the highest
count, pick the one with the lowest SHA-256 digest over stable election inputs.
Freeze the policy version when an issue starts, so issues already running keep
roster-order ties until they finish. Record the policy and the tied set in each
new decision.

## Exact File List to be changed or deleted

No files are deleted.

| File | Change |
| --- | --- |
| `src/state.ts` | Add the selection-policy enum, the frozen start field, the optional tied set on both selection records, and their consistency rule. |
| `src/runLoop.ts` | Resolve ties by policy in `deterministicWinner`. Pass the start state into both selection functions. Record and journal the policy and tied set. |
| `src/ownerControls.ts` | Pass the start state to both selection functions when a drop re-derives decisions. |
| `docs/coord-driver.md` | Replace the sentence that says ties use active-roster order. Document the draw, the recorded fields and in-flight behavior. |
| `test/runLoop.test.ts` | Replace the roster-order tie test and extend the replay test. Add the drop case and update call signatures. |
| `test/state.test.ts` | Cover the frozen policy field and the new record rules. |
| `test/orderScaffold.test.ts` | Update one call to the new signature. |

## Exact file list to be created

None. The change fits in existing modules and test files.

## Design

### 1. Policy versions, frozen at start (`src/state.ts`)

- Add a shared enum with two values: `plurality-active-roster-v1` (existing) and
  `plurality-keyed-tie-v2` (new).
- Add an optional `selectionPolicy` field to `startStateSchema`. Absent means v1.
  This follows the optional `verification` field, which is also frozen at start
  and treats absence as the older behavior.
- `initializeOperationalState` always writes v2. Remove the field from
  `StartStateInput`, as is already done for `formatVersion`, so callers cannot
  choose it. The CLI start path needs no change.
- Do not bump the runtime format version. That would make running issues
  unreadable.

### 2. Tie resolution (`src/runLoop.ts`)

`deterministicWinner` takes the start state's issue, origin and policy as a new
first argument. It returns the winner and the tied leaders, or null as today.
Counting and eligibility stay the same:

1. Count votes exactly as now and find the highest count among eligible active
   agents.
2. Collect every eligible active agent with that count.
3. With one leader, return it with no tied set. No digest is computed.
4. With several leaders under v1, return the first in active-roster order. This
   is the current behavior.
5. With several leaders under v2, sort them by agent ID and compute a digest for
   each. The lowest lowercase hexadecimal digest wins. If two digests are equal,
   the lower agent ID wins. Agent IDs are restricted to ASCII, so plain string
   comparison is locale-independent.

The digest is `sha256` over these fields, in this order, each encoded with the
existing `lengthPrefixed` helper and concatenated:

1. the literal `plurality-keyed-tie-v2`
2. the origin string frozen in the start state, verbatim
3. the issue number in decimal
4. the decision kind, `plan-selection` or `implementation-selection`
5. the candidate's agent ID

The decision kind gives each stage its own draw, so an agent that wins a plan tie
has no built-in advantage in the implementation tie.

The tied set is recorded but is not a digest input. Each candidate's digest is
therefore independent of who else tied. If a losing tied agent is dropped and the
others tie again, the earlier winner still wins. Hashing the whole set would
redraw among the survivors and could change the selection for no substantive
reason.

Roster order, vote order, timestamps, action IDs, ballot text, commit SHAs and
evidence hashes are never digest inputs.

### 3. Decision records

- `computePlanSelectionDerived` and `computeImplementationSelectionDerived` take
  the start state as their first argument. Their completeness and publication
  checks do not change.
- `algorithm` records the frozen policy. A v2 tie also records `tiedAgents`,
  sorted by agent ID. The field is omitted when there is a unique leader. v1
  records never contain it, so their shape is unchanged.
- One schema rule covers both record types. `tiedAgents` is allowed only under
  v2 and must hold at least two distinct, sorted agents from the recorded roster,
  including the winner.
- The v1 input hash is unchanged. The v2 input hash is
  `sha256` of the policy name, a colon and the existing evidence hash. Capped
  consensus decisions already use this form. The decision ID therefore binds the
  policy while the full evidence citations stay intact.
- `derivedDecisionJournalDetails` includes `tiedAgents` when present. The
  implementation pin and reviser still come from the single returned winner.

### 4. Restart, drops and running issues

- **Restart:** an existing decision is not re-derived unless the current rules
  already require it. If a crash falls between the journal append and the cursor
  write, the same frozen policy produces the same decision ID, and the existing
  journal deduplication applies.
- **Republication:** a new evidence commit changes the decision ID, as it does
  today, but not the winner.
- **Drops:** `dropOwnerAgent` reads the start state and passes it through
  `rederiveAfterDrop`. Eligibility still requires active membership, so a dropped
  agent cannot win a new decision. The authorized-reviser guard is unchanged.
- **Running issues:** an issue started before this change has no policy field. It
  uses v1 for every later selection, including after a restart or a drop.

### 5. Documentation

Update the selection paragraph in `docs/coord-driver.md`. State the encoding and
collision fallback, where to find the recorded policy and tied set, that running
issues keep v1, and that a tie-break picks a revision starting point and says
nothing about relative quality.

## Reuse and Scope

- **Functions and helpers:** `deterministicWinner`, `lengthPrefixed`, `sha256`
  from `src/hash.ts`, `computeDerivedInputSetHash`, `deriveDecisionId`,
  `publishedBallotBatch`, `persistDerivedDecision`, `appendJournal` and
  `readStartState`. `applyDecisions` already has the start state to pass down.
- **Types:** `StartState`, `StartStateInput`, `PlanSelectionDerived` and
  `ImplementationSelectionDerived`.
- **Test fixtures:** `fixture`, `acceptedResponseFixture`,
  `publishedBallotBatchFixture` and `initialize`.
- **New files and dependencies:** none.
- **Out of scope:** ranked voting, additional reviewers, ballot formats and
  privacy, evidence publication, scope amendments, approval gates, revision rules
  and the consensus algorithm. The state machine in `src/machine.ts` needs no
  change because it reads only the selected agent and roster.

## Tests

Focused tests to add or change. The expected winners below were computed with the
exact encoding above, using the fixture origin `/origin.git`.

| Issue | Plan: claude and codex | Plan: with cursor | Implementation: claude and codex | Implementation: with cursor |
| --- | --- | --- | --- | --- |
| 1 | claude | cursor | claude | claude |
| 2 | claude | claude | codex | codex |
| 3 | codex | codex | codex | cursor |

In `test/runLoop.test.ts`:

1. **Tie table.** Replace "uses active roster order as a deterministic ballot
   tie-break" with cases built from the table, run through both selection
   functions. For each, independently permute the roster, submissions and ballots,
   and expect the same winner. At the implementation stage, also check that the
   pin and reviser belong to that winner. This fails today because reversing the
   roster changes the winner.
2. **Vote counts.** A five-agent 2–2–1 vote selects one of the two leaders and
   records only those two as tied, even though the third candidate is eligible. A
   2–1–1 vote selects the leader and records no tied set. An incomplete ballot set
   or an unpublished batch still returns null.
3. **Older policy.** With no policy field in the start state, a tie still follows
   roster order and produces a v1 record with the original hash.
4. **Restart and republication.** Extend "deduplicates a derived journal append
   left durable before cursor replacement" with a tied case. Expect one journal
   event containing the policy and tied set, and the same decision after a new run
   loop starts. A new batch commit then changes the decision ID but not the winner.
5. **Drop.** Drop the winner of a tied plan vote through `dropOwnerAgent`. Expect
   selection to reopen, then a new decision that selects a remaining agent. Drop a
   losing tied agent in a second case and expect the original winner again once the
   remaining agents have voted.

In `test/state.test.ts`:

6. A new issue stores v2, and a start file without the field still parses.
7. Existing v1 records still parse unchanged. Valid v2 records parse with and
   without a tied set. Reject a tied set that is on a v1 record, has one member, is
   unsorted, has duplicates, names an agent outside the roster or omits the winner.

In `test/orderScaffold.test.ts`, only the call signature changes.

While developing, run:

- `pnpm exec vitest run --config vitest.config.ts test/runLoop.test.ts test/state.test.ts test/orderScaffold.test.ts`
- `pnpm typecheck`

The commit hook owns `pnpm check:fast`. The coordinator owns the final
`pnpm check`, which adds the build and end-to-end tests. The existing end-to-end
flow uses unanimous selection votes, so its expected winners do not change.

## Alternatives Rejected

- **Hash the full tied set into each digest.** The issue allows this, but dropping
  a losing agent could then change the winner. Recording the set explains the
  result without that side effect.
- **Use the decision's input hash as the seed.** It includes roster order, action
  IDs and evidence commits, so republication could change the winner.
- **Sort by agent name, or rotate the roster by issue number.** Sorting favors one
  name permanently. Rotation still depends on roster position.
- **Draw randomly and store the result.** This needs a new durable step before the
  decision and cannot be recomputed from the election inputs.
- **Switch every issue to v2 on upgrade.** A restart or drop in a running issue
  could then replace a selection made under v1.
- **Store the policy in the cursor file.** That file changes throughout an issue.
  The start file already holds settings that must stay fixed.
- **Normalize the origin to an owner and repository name.** The stored string is
  already fixed for the issue, and non-GitHub origins would need a separate rule.

## Risks and Mitigations

- **A running issue changes policy.** Absence of the field always means v1, and
  test 3 covers it.
- **An older coordinator opens a new issue.** Its strict start schema rejects the
  unknown field, so it stops instead of applying the wrong policy. The
  documentation will tell owners to finish such issues with the newer version.
- **The encoding changes by accident.** The fixed winners in the tie table catch
  most changes. Any deliberate change needs a new policy version.
- **Agents can predict the draw.** The inputs are public and stable, as the issue
  requires, so an agent could work out who would win a tie. The draw removes
  permanent priority. It does not prevent strategic voting.
- **The same agent wins several ties in a row.** Each draw is independent, so
  streaks are possible. The tests show that every candidate can win but do not
  claim balance over a small sample.
- **Call sites miss the new argument.** It is a required first parameter, so the
  type checker reports any missed caller.

## Conclusion

Seven existing files change and none are added. Unique winners, evidence checks
and running issues behave as they do now. New issues resolve ties reproducibly at
both stages without using roster position, name order or submission order, apart
from the name-order fallback for a SHA-256 collision.
