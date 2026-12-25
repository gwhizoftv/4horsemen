# Plan review: issue 308

Plans reviewed:

- Grok: `b7680281dc4e14c880df4921f15301cef252640d`
- Claude: `86da74d10edb8391a8cf2365e9b3a478bc4d9583` (my own plan)
- Codex: `6a50f5ecf7ea444618ddb445c02630c633305473`

I checked the plans against the baseline source and recomputed every fixed winner
in the two peer plans from its written encoding. I ran no product tests.

## Findings

### Grok

**G1. Running issues switch policy (blocking).**

- **Plan claim:** "In-flight retention" says a run that has not yet derived a
  selection uses the new policy after an upgrade, and that a reopened selection
  writes a v2 record. No policy is stored when the issue starts.
- **Rule:** An issue must keep the selection policy it started with. The issue
  asks for earlier decisions to be preserved under their original policy and for
  running issues to retain theirs.
- **Failure:** Take a running issue 1 with roster claude, codex, grok, where each
  agent voted for its own plan. The old policy selected claude. The coordinator is
  upgraded and grok is dropped. The claude and codex votes are retained and
  republished, and the new policy decides the tie. By the plan's own expected
  values, codex now wins. The old policy would have kept claude. An issue can also
  use one policy for its plan vote and another for its implementation vote.
- **Smallest correction:** Save the policy version once at initialization and treat
  a missing value as the old policy for the whole run.

**G2. The written encoding does not produce the plan's expected winners (blocking).**

- **Plan claim:** The digest covers six listed inputs "in that order", and "Tests"
  lists exact winners.
- **Rule:** The documented encoding must reproduce the recorded outcome. Otherwise
  nobody can replay a decision from the documentation.
- **Failure:** With the encoding as written, issue 1's two-agent plan vote selects
  claude, but the plan expects codex. All six of the distinct two-way and
  three-way self-vote expectations fail this way. An implementer must therefore
  change either the encoding or the tests. All six match if a length-prefixed
  count of tied IDs is inserted before the IDs, so the count was probably left out
  of the text.
- **Smallest correction:** Document the count field, or recompute the winners.

**G3. Two policies share one decision ID.**

- **Plan claim:** `computeDerivedInputSetHash` stays unchanged, and including the
  algorithm in the decision ID is rejected because it would rewrite historical
  records.
- **Rule:** A content-derived decision ID must identify one outcome. The journal
  deduplicates decisions by that ID alone.
- **Failure:** The same evidence gives the same ID under both policies, even when
  the winners differ. The plan then needs new logic to restore the algorithm,
  winner and tied set from loosely typed journal details after a crash.
- **Smallest correction:** Wrap the evidence hash with the policy name for new
  records only, as capped consensus decisions already do. Old records keep their
  IDs. With G1 fixed, the restore logic is no longer needed.

### Codex

**X1. Dropping a losing agent can change the winner.**

- **Plan claim:** Each candidate's score includes the number of tied IDs and every
  tied ID.
- **Rule:** Removing a losing candidate should not reverse the choice between the
  remaining candidates when their votes have not changed. The current roster-order
  rule already has this property.
- **Failure:** The plan's own table shows it. For issue 1, the three-way plan vote
  selects claude, and the claude and codex vote selects codex. If cursor is dropped
  after selection, the two remaining self-votes are retained and republished, and
  the selected plan changes from claude to codex. A drop already reopens the plan
  stage, so the extra harm is a changed selection, not the reset itself. Over
  issues 1 to 1,000, about half of the losing-agent drops from a three-way plan tie
  changed the winner.
- **Smallest correction:** Record the tied set, but remove it and its count from the
  score. The issue offers tied IDs as an example input, not a requirement.
- **Also applies to Grok:** Its expected values show the same change for issue 1,
  from claude in the three-way vote to codex in the two-way vote.

There are no blocking findings against this plan. All eight winners in its table
reproduce, as do its local-origin and reduced-roster expectations. Saving the
policy in the cursor state works because drops and normal transitions keep the
field. It also avoids changing function signatures, so the plan touches five files
instead of seven.

### Claude

**C1. The 2–2–1 test does not name the exact winner.**

- **Plan claim:** Test 2 says a 2–2–1 vote "selects one of the two leaders".
- **Rule:** The acceptance criteria require tests to reproduce exact outcomes.
- **Failure:** An implementation that falls back to roster order for this vote shape
  would still pass, because either leader is accepted.
- **Smallest correction:** Expect the same winner as the matching two-way case.

**C2. The repository identity depends on how the origin is written.**

- **Plan claim:** The digest uses the frozen origin string verbatim.
- **Rule:** The draw should depend on which repository it is, not on the transport
  or a username in the URL.
- **Failure:** If an issue is wiped and restarted after its configured origin changes
  from SSH to HTTPS, the same votes can select a different agent. Replay within one
  run is unaffected, so this is minor.
- **Smallest correction:** Use Codex's approach: normalize GitHub origins with the
  existing `githubRepositoryFromOrigin` helper and use the exact string otherwise.
  Grok's plan has the same limitation.

**C3. Two existing failure paths are not tested.**

- **Plan claim:** Tests 2 and 5 cover incomplete evidence and dropped agents.
- **Rule:** The shared tally must keep ignoring ineligible choices, and a winning
  implementation without a pin must still produce no decision.
- **Failure:** A rewrite of the tally could count an ineligible choice or record a
  winner without a pin, and the listed tests would not catch it.
- **Smallest correction:** Add those two cases to the existing table, as Codex does.

### Scope, reuse and tests

- **Scope:** All three plans stay within the issue. None changes ballot privacy,
  publication, amendments, approval gates or scheduling, and none adds a file or
  dependency.
- **Reuse:** All three extend the current tally, hashing, journal and test fixtures.
  Codex needs the fewest call-site changes.
- **File maps:** The coordinator's path extractor returns the intended files for all
  three plans: seven for Grok, seven for Claude and five for Codex.
- **Tests:** All three extend existing test files. Codex has the broadest coverage.
  Its record-validation cases are numerous but cheap, and they fit existing tables.

## Conclusion

Codex's plan is the strongest starting point. It freezes the policy, binds it to new
decision IDs, gives reproducible expected winners and changes the fewest files. I
recommend one revision: take the tied set out of the score (X1) and recompute the
table.

Claude's plan is also sound on policy retention, and it already avoids X1. It needs
the small corrections in C1 to C3.

Grok's plan should not proceed unchanged. G1 breaks a stated requirement, and G2
makes its encoding and tests contradict each other.
