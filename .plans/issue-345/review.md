# Plan review — issue 345

Reviewed plans:

- codex `6ca1e1faed5a247e2f6655a4fc5f6b5949591bca`
- claude `40e1348d201c4b0ad24ade2b9a693bc3750f7445` (my own; its defects are listed too)
- antigravity `56bc82791dcf813817247084a78b4add6f750ef7`

All three find the same cause, build the signature from the Vitest report, reuse the existing
owner pause, save the failed submission, and create no files. They differ in what counts as the
same failure and in how a repeat is handled.

**How I checked.** I wrote each plan's comparison rule as a small script outside the repository
and ran it on real output from the installed Vitest 4.1.12, on macOS. Each row compares two runs.
Bold marks a wrong answer. The scripts are my reading of the plans, not anyone's implementation.
I left out Antigravity's short commit ID rule that depends on a preceding word, which none of
these rows use. I ran no repository tests.

| What changed between the runs | Wanted | codex | claude | antigravity |
| --- | --- | --- | --- | --- |
| Two lines added above the failing test | same | same | same | **different** |
| Temporary folder inside an assertion message | same | **different** | same | same |
| Commit ID in an assertion, cut short by Vitest | same | **different** | same | **different** |
| Another assertion in the same test, same printed values | different | **same** | different | different |
| Asserted value `15000ms` to `30000ms` | different | different | different | **same** |
| Asserted timestamp | different | different | different | **same** |
| Asserted `/tmp/source/x` to `/tmp/target/x` | different | different | different | **same** |
| Asserted `/tmp/app-source` to `/tmp/app-target` | different | different | **same** | **same** |
| Asserted `abc1234` to `def5678` | different | different | **same** | different |

## Findings

### Codex

**X1 (blocking). "Compare the selected report": asserted values stay literal, "without scrubbing
arbitrary tokens from assertions".**
- Rule: the same tests and assertions are the same failure even if temporary paths, log names or
  commit IDs differ. The issue does not limit this to text outside the assertion.
- Failure: this repository often passes a command's error output as the assertion message, as in
  `expect(result.status, result.stderr).toBe(0)`. If that output names a temporary folder, the two
  runs never match, and a failure the agent cannot fix goes back to it. Planned test 1 uses
  "matching assertions" and changes only surrounding output, so it would not catch this.
- Correction: replace mkdtemp-style folder endings, UUIDs and full commit IDs inside the report
  too, and put a temporary path in one of test 1's assertions.

**X2 (blocking). "Stop at a real stack frame" and exclude everything after it.**
- Rule: a different assertion in the same test is a different failure.
- Failure: `expect(a).toBe(false)` and `expect(b).toBe(false)` print the same message and values.
  Only the marked source line, printed after the stack frame, tells them apart. If the approved
  commit fails the first and the baseline the second, coord calls it a shared failure and pauses,
  and the agent never sees a failure its change caused. Today's code keeps those lines, so this
  would be a regression.
- Correction: keep the source line marked with `^`, without its line number.

**X3 (blocking). "Route the failure once": the saved rejection matches only if every field does,
including the submission SHA.**
- Rule: an unchanged commit that failed is not sent back a second time.
- Failure: the reissued action asks for a committed and pushed signal. An agent that publishes a
  new signal commit for the same `finalSha` gets a new submission SHA, so the record does not match
  and the action is reissued. This can repeat without limit, although the checked commit never
  changed.
- Correction: match on the action and `finalSha`, and leave the submission SHA out of the match.

**X4 (blocking). "Bound submission replay" after a repeated failure.** See S1.

### Antigravity

**A1 (blocking). `failedTestGroups` collects "the body lines of each failure entry", with no
exclusion for stack or source lines.**
- Rule: the same tests and assertions are the same failure. Line numbers are not part of either.
- Failure: the body includes `❯ test/x.test.ts:11:19` and numbered source lines, so any edit above
  a failing test breaks the match. This would miss the incident in the issue: #325's implementation
  (`8dfe01d2`) moved the failing `test/tmux.test.ts` case from line 2781 to line 2808. The failure
  would still go back to the agent.
- Correction: drop stack lines and line numbers, keep only the marked source line's text, and shift
  the line numbers in the shared-failure test.

**A2 (blocking). `normalizeSignatureText` runs on assertion values and replaces durations, ISO
timestamps and whole temporary folder names.**
- Rule: changing only the assertion's values is a different failure.
- Failure: `expected '15000ms'` and `expected '30000ms'` become identical, as do two different
  timestamps, and `/tmp/source/x` and `/tmp/target/x`. A real regression then pauses as a shared
  failure. This repository asserts such values, for example `"Timed out after 50 ms."` in
  `test/runLoop.publication.test.ts:202`. The plan's own risk section says diff values stay intact.
- Correction: leave durations and timestamps in assertions alone, and replace only the random
  ending of a temporary folder.

**A3 (minor). Cut-off commit IDs are matched only at 7 to 12 characters before `…`.**
- Rule: a differing commit ID does not make a failure different.
- Failure: Vitest cuts long values at a fixed width, leaving for example 30 characters of a
  40-character ID. That matches neither pattern, so the runs differ.
- Correction: ignore any word cut by `…`. In the cases I ran, the full value follows below it.

**A4 (blocking). `runTick` saves `lastFinalFailure` in its own `mutate` "before `reissue` runs".**
- Rule: the first failure of a commit goes to the agent. Only a failure already sent back is a repeat.
- Failure: `reissue` first awaits `prepareInputs`, which can throw at finalization, and coord can
  also stop at that point. The record is then saved but no correction was sent. The next tick checks
  the same marker, finds the record, and tells the owner that an unchanged commit failed again. The
  agent was never asked to correct anything.
- Correction: save the record in the same `mutate` that rewrites the action.

**A5 (blocking). Repeated failures reuse `finalRetry` unchanged on resume.** See S1.

**A6 (minor). Test plan.**
- Rule: add the fewest focused tests.
- Failure: matching with changing values and changed assertion values are each tested twice, in
  `test/verificationRunner.test.ts` and again through the final check. `failureDiagnostics` is
  exported only for the first set. Both copies must be updated whenever the rule changes.
- Correction: keep the pure table for comparison rules and the final-check tests for routing.

### Shared by Codex and Antigravity

**S1. A repeated-failure pause keeps replaying the old submission.**
- Rule: only an unchanged commit is held. A new commit must be checked.
- Failure: while `finalRetry` is set, the tick uses `retry.submissionSha` and does not read the
  completion marker (`src/runLoop.ts:4096-4099`). Suppose a check fails because a coordination file
  was left behind, and the same commit is submitted twice, so coord pauses. The agent then pushes a
  new cleanup commit and the owner resumes. Coord checks the old commit again, fails and pauses
  again. The new commit is never read, however often the owner resumes.
- Correction: for a repeated-failure pause, use the marker when it names a different commit.

### Claude (my own plan)

**C1 (blocking). `stableText` replaces any ending of six or more letters or digits after a
separator in a temporary path.**
- Rule: changing only the assertion's values is a different failure.
- Failure: `/tmp/app-source` and `/tmp/app-target` become identical, because ordinary words also fit
  the pattern. The plan claims fixed names still differ, which is true only without a separator.
- Correction: require a digit or capital letter in the ending. About 1 in 200 random six-character
  endings has neither, and the cost of missing one is a single extra correction.

**C2 (blocking). `stableText` replaces any mixed hex value of 7 to 40 characters.**
- Rule: as C1.
- Failure: `expected 'abc1234'` and `expected 'def5678'` become identical. The plan lists this as an
  accepted risk, but it contradicts an acceptance criterion.
- Correction: replace only full 40-character IDs and words cut by `…`.

**C3 (minor). Collection ends only at a ruler or heading.**
- Rule: run totals and timings are not part of a failure.
- Failure: if the last ruler is missing, a footer such as `Duration 121ms` joins the last test's
  entry and breaks the match. Vitest 4.1.12 printed that ruler in my runs, so this is a precaution.
- Correction: also stop at Vitest's footer lines, as both other plans do.

### Scope, reuse and tests

- **Scope:** all three stay within the issue, limit the change to final checks and leave candidate
  checks alone. None replaces an existing mechanism or adds a file.
- **Reuse:** all three extend `failedTestGroups` and reuse `finalRetry`. Codex and Antigravity also
  change `src/steps.ts` and `src/machine.ts` to carry data to `reissue`. That works but is not
  needed, because the tick already calls `reissue` directly in several places.
- **Tests:** Codex's are the most focused, and its test for the same values swapped between two
  assertions is worth keeping in any plan. Mine covers the new commit after a pause. Neither peer's
  does.

## Conclusion

No plan is ready as written, including mine. The structure is agreed. What remains is mostly the
comparison rule, and the selected plan should meet all of these:

1. Compare each failed test's title, message, expected and received values, and marked source line.
   Leave out stack lines and line numbers. (X2, A1)
2. Inside the report, replace only random temporary folder endings, UUIDs, full commit IDs and words
   cut by `…`. Durations may also be replaced in thrown errors that are not assertions. Leave
   asserted durations, timestamps, short hex values and fixed names alone. (X1, A2, A3, C1, C2)
3. Recognize a repeat by action and `finalSha`, saved in the same step that reissues the action.
   (X3, A4)
4. After a repeated-failure pause, check a newly submitted commit. (S1)

My plan already meets 1, 3 and 4 and needs C1 and C2 corrected for 2. Codex needs changes for all
four; for 3, it already saves the record in the right step but matches too narrowly. Antigravity
also needs changes for all four; for 3, it already matches on `finalSha` but saves too early.
