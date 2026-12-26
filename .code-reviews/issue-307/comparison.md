## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `fd6d52ca40b053a38e4370e39ef6e17a1576a46d` | 2 | 4 | 4 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| codex | `ebdb5be58920efb4fa477686b082c5081b0b0394` | 3 | 4 | 3 | 3 | 4 | 4 | 83.75 | 0 | 83.75 | none |
| antigravity | `03f2241eac2a8b27151a8473f48326126e925484` | 2 | 4 | 3 | 4 | 3 | 4 | 76.25 | 0 | 76.25 | none |

- selected-plan from codex: `321452a88ea3c75c7505d3adaabf04d2d5c52ba9`

### Evidence

I invoked each bound worktree's `runCli` directly with the same arguments and temporary fixtures. In the reproductions, `$SAMPLE` was `255,256,257,261,267,269,272,274,275,279,280,283,285,286,287,290,295,298,299,301`. `$FIRST` and `$SECOND` were the two reference runtime directories. The action supplied no recorded check results or check proposals. The ratings use the code, tests and focused reproductions below. They make no claim about a full suite.

- claude / Coverage / observed: repro coord analytics --issues "$SAMPLE" --coord-runtime "$FIRST" --coord-runtime "$SECOND" returned 20 completed runs
  Finding: The supplied sample matched the expected 57 implementation ballots, 31 self-votes and six ties. The plan stage also reported two superseded decisions.
- codex / Coverage / observed: repro coord analytics --issues "$SAMPLE" --coord-runtime "$FIRST" --coord-runtime "$SECOND" returned 20 completed runs
  Finding: Implementation had 57 ballots, 31 self-votes and six ties. Plan had 57 ballots with 25 self-votes, three ties and two supersessions.
- antigravity / Coverage / observed: repro coord analytics --issues "$SAMPLE" --coord-runtime "$FIRST" --coord-runtime "$SECOND" returned 20 completed runs
  Finding: The implementation split was six unanimous wins, eight majorities and six ties across 57 ballots with 31 self-votes. Both stages counted 20 elections.

### Claude

- claude / Correctness / observed: src/cli.ts:847
  Finding: An unreadable individual run must leave valid runs reportable. With a valid issue 1 and a regular file at issue-8, `--issues 1,8` exited 2 with ENOTDIR and printed no summary. The path check throws before the state reader and the catch at line 884 only recovers IssueStateReadError. Keep unsafe paths and workspace conflicts fatal while isolating individual I/O failures.
- claude / Correctness / observed: src/electionAnalytics.ts:194
  Finding: Solo work must never enter election rates. A completed format 3 fixture with profile solo and a stale, otherwise consistent two-voter plan slot produced a tie-break win and two ballots. The profile check at line 201 ran only for an empty slot.
- claude / Correctness / observed: src/cli.ts:2101
  Finding: A single-issue report must belong to the requested issue. With issue 1's saved run copied under issue-2, `--issue 2` exited 0 and showed issue 1's election. The summary already rejects that mismatch at line 895.
- claude / Test quality / risk: test/runLoop.decisions.test.ts:350
  Finding: The restarted report should count the new batch even with the invalidated one on disk. The temporary spread adds that batch only to the cleared state. Line 361 writes the original reduced state plus the new batch, so a reader that rejects a valid replacement whenever an invalidated batch remains could pass this test. Retain both through the final read.
- claude / Test quality / observed: test/analytics.test.ts:182
  Finding: The mixed-stage test checks a mean share of 7/12, the opportunity count for a voter who could never choose some candidates, and a separate plan win. The damage cases at test/runLoop.decisions.test.ts:391 also exercise both policies.
- claude / Simplicity / observed: src/electionAnalytics.ts:251
  Finding: The summary derives peer counts from off-diagonal matrix cells, keeping eligibility and peer denominators consistent. Both views reuse the election and tally renderers.

### Codex

- codex / Correctness / observed: src/cli.ts:830
  Finding: Ambiguity requires two distinct matches. With one valid issue 1, passing the same root as `$R` and `$R/.` to `--issues 1` returned exit 2 for multiple roots. Both resolved to the same directory. Deduplicate resolved directories before probing.
- codex / Correctness / observed: src/electionAnalytics.ts:143
  Finding: Pending describes votes that can still complete. A format 4 consensus run with abandoned true, completed false and empty slots reported both stages pending in the single-run view. Include abandonment in the terminal-state check.
- codex / Regression / observed: src/cli.ts:810
  Finding: Single-run diagnostics should preserve safe workspace recovery instructions. With `--issue 1 --product` pointing at an ordinary non-Git directory the CLI returned only “Cannot read analytics for issue 1.” The catch hides the existing direction to use an onboarded worktree or repository path. Keep fixed messages for damaged state and distinguish workspace resolution failures.
- codex / Test quality / risk: test/analytics.test.ts:91
  Finding: Aggregation needs a positive result for each stage in one sample. Every row here is a plan and the only implementation assertion expects an empty mean. A summary that silently discards all implementation rows could satisfy that assertion and the separate decision-reader tests. Add one implementation election and check both sets of totals.
- codex / Test quality / observed: test/runLoop.decisions.test.ts:388
  Finding: The drop case verifies actual invalidation, a cleared cursor, one replacement and the exact surviving ballots after a repeated journal entry. The interrupted-append test at line 358 also checks zero premature supersessions.
- codex / Simplicity / observed: src/electionAnalytics.ts:154
  Finding: One aggregation pass updates the voter matrix and peer opportunities from the same eligible candidates. The reader at src/state.ts:1398 projects selection bindings without response rationales. The summary skips transcript work.

### Antigravity

- antigravity / Correctness / observed: src/state.ts:1396
  Finding: The approved format 3 join requires an explicit null round. Removing the round fields from the two accepted Git ballots still yielded a tie-break win and two votes because the reader supplied null. Incomplete proof must withhold that election.
- antigravity / Correctness / observed: src/electionAnalytics.ts:321
  Finding: Known solo work must stay out of election rates. A completed format 3 solo fixture with a stale two-voter decision counted a tie-break win. With a malformed slot and one voter, the same profile was reported unavailable before the solo check.
- antigravity / Correctness / observed: src/cli.ts:2266
  Finding: Single-run analytics must verify the requested identity. With issue 1's state copied under issue-2, `--issue 2` returned exit 0 and displayed issue 1's election. The summary performs the required check at line 2166.
- antigravity / Correctness / observed: src/cli.ts:2051
  Finding: Each explicit root needs a nonempty value. With the working directory set to a runtime root, `--issues 1 --coord-runtime ""` exited 0 and counted the local election. An empty shell variable silently selects the caller's directory.
- antigravity / Regression / risk: src/cli.ts:729
  Finding: Reporting-only path checks should leave operational lookup unchanged. Adding symlink checks to shared matchesConfig also changes pause and resume through existingContext at line 2338. A linked legacy issue directory can now abort a workspace lookup before the command uses the current matching run. Keep the extra preflight local to analytics.
- antigravity / Simplicity / observed: src/cli.ts:2067
  Finding: Workspace lookup should have one owner. The summary and the single view at line 2237 each rebuild the worktree resolution already in existingContext at line 837. Changes to workspace configuration now require maintaining three copies. The two analytics paths can share resolution and handle state read failures at their boundary.
- antigravity / Test quality / observed: test/runLoop.decisions.test.ts:409
  Finding: The final reload includes the invalidated batch beside its replacement. The test checks that a repeated journal record contributes only one supersession. The two-root CLI assertions at test/cli.test.ts:1836 check separate plan and implementation totals alongside run exclusions.

### Scope and reuse

All three use the nine approved product paths, including one election module, the existing three test files and both documentation updates. Each documents the two-root invocation, matrix denominators, rates and exclusions. Each reuses the publication path helpers, the saved decisions and the run-loop fixtures. None adds dependencies, test entry points or a second voting mechanism. The findings above address behavior within those files. No change to the election policy, scheduling or publication lifecycle is needed.
