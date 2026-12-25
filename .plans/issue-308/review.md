# Issue 308 plan review

Bound plans:

- grok `b7680281dc4e14c880df4921f15301cef252640d`
- claude `86da74d10edb8391a8cf2365e9b3a478bc4d9583`
- codex `6a50f5ecf7ea444618ddb445c02630c633305473`

Each plan keeps the plurality tally, applies one tie rule at both selection stages, reuses the existing derivation and test files, and creates no new product file. The findings below are the corrections required before implementation.

## Findings

### Grok `b7680281dc4e14c880df4921f15301cef252640d`

1. The In-flight retention paragraph says a run that has published ballots but has not yet derived selection uses v2 after upgrade, and a roster change writes a new v2 record. The issue requires earlier decisions to keep their original policy, including on restart, and requires the plan to document how in-flight runs retain their selection policy. Followed as written, an issue started under `plurality-active-roster-v1` can take its first selection, or a drop recompute, under `plurality-digest-tiebreak-v1` after a coordinator upgrade, so the winner can change solely because the binary changed. Freeze the selection policy for the issue session, treat a missing freeze on an already-started issue as v1, and use that frozen policy for every later derive, restart, and drop recompute.

2. The Tests section covers restart, drop, and pin/reviser agreement, and omits republication. Acceptance requires verifying restart, republication, and a roster change that reopens selection. Followed as written, a draw that accidentally hashed the published batch commit SHA could still pass the listed tests, and republication could change the winner. Add a case that republishes the same ballots under a new evidence commit and asserts the winner is unchanged.

3. The Tests section requires a plan 2–2–1 case with leaders `claude` and `codex`, and Reuse keeps the existing two-agent `fixture`. Acceptance requires that a 2–2–1 result can select only one of the two leaders. Followed as written, two active voters cannot produce counts 2, 2, and 1, so the planned case cannot be built. Use five active voters, or otherwise state the roster that casts five ballots.

The grok plan stays inside the issue, reuses `deterministicWinner` and the current selection tests, creates no new file, and otherwise proposes focused cases. The collision-round fallback avoids name order. Those strengths do not remove the three failures above.

### Claude `86da74d10edb8391a8cf2365e9b3a478bc4d9583`

1. Design section 2 says that if two v2 digests are equal, the lower agent ID wins, and the Conclusion repeats that name-order fallback. The issue requires a tie-break without permanent priority based on roster position, name, or submission order, and it requires the collision fallback to be specified. Followed as written, a digest collision selects the lexicographically smaller agent ID, which is permanent name priority. Replace that fallback with a collision-round redraw, or another specified rule that does not rank agent IDs.

The Claude plan freezes policy at start, keeps absent policy as v1 for running issues, records the tied set, tests five-agent 2–2–1, republication, restart, and drop, and stays within the issue with no new file. The collision fallback is the remaining rule break.

### Codex `6a50f5ecf7ea444618ddb445c02630c633305473`

1. Reuse and Scope says that scanning the sorted IDs and replacing only on a strictly smaller digest resolves an exact collision to the smaller ID. The issue requires a tie-break without permanent priority based on name, and it requires the collision fallback to be specified. Followed as written, a digest collision selects the smaller agent ID, which is permanent name priority. Replace that fallback with a collision-round redraw, or another specified rule that does not rank agent IDs.

2. Tests item 1 requires a 2–2–1 split, and the winner table only lists two-agent and three-agent elections. Acceptance requires that a 2–2–1 result can select only one of the two leaders. Followed as written, two or three voters cannot produce counts 2, 2, and 1, so the planned assertion cannot be built from the stated cases. Add a five-voter roster for that split.

The Codex plan freezes policy on the cursor, keeps a missing policy as v1, records tied IDs, tests republication and drop, and creates no new file. The two failures above still block implementation as written.

## Conclusion

None of the three plans is ready to implement unchanged. Claude is the closest: it freezes in-flight policy, covers republication, and builds a real 2–2–1 election, and it needs a collision fallback that does not use agent-name order. Codex needs that same collision correction and a five-voter 2–2–1 case. Grok specifies a name-independent collision redraw, and it still needs a frozen in-flight policy, a republication test, and a five-voter 2–2–1 case.
