# Issue 354 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `f15cc422c2bdcddf4c4083ec79ae7891d600d06e` | 3 | 3 | 4 | 4 | 3 | 4 | 83.75 | 0 | 83.75 | none |
| antigravity | `7a315b044d25f573b90c0b51fa751d9a323258aa` | 4 | 3 | 4 | 4 | 3 | 4 | 92.5 | 0 | 92.5 | none |
| codex | `7bd60daa30bae2575709e88df175e92337d6ef47` | 3 | 3 | 4 | 4 | 4 | 4 | 86.25 | 0 | 86.25 | none |

Selected plan, from claude: `aa62a5b2cf336fde8435cee3e53b8f124483dfc6`. No implementation includes a check proposal.

I wrote the plan and the claude implementation, so check my ratings of that row with extra care.

### Where they differ

`src/runLoop.ts` is byte-identical in all three. The clone copying in `test/prepareAgentBranch.test.ts` does the same thing in all three. The differences are the code that reads Vitest's failure report, and the new test row.

### How I checked

I did not run any implementation's test files. I took each pin's own `failureDiagnostics` code, unchanged, and gave all three the same inputs:

- **Known cases:** on seven saved Vitest outputs, some edited to add edge cases, and 24 preserved coord logs, all three gave identical excerpts and signatures. On the #351 log they name the failed test and its timeout.
- **Random mixes:** all three passed 20,000 mixes of simulated, incomplete and real reports.
- **Quoted reports:** I ran small throwaway tests through the real Vitest. In them, a failing assertion's diff quotes report-like text next to a test that really timed out. This is where the three differ.

| What the failing diffs quote | claude | antigravity | codex |
| --- | --- | --- | --- |
| One `FAIL` line and a timeout message | Real timeout kept, quoted test listed first | Correct | Real timeout kept, quoted test listed first |
| Two such pairs, in each of two failing tests | Real timeout lost | Correct | Real timeout lost |
| Only the plain line `Failed Tests 2` | Correct | Correct | Real timeout lost |
| A whole report, with its `⎯⎯⎯` heading | Real timeout lost | Real timeout lost | Real timeout lost |

The last row is a limit of the approved plan, which says any other heading starts a new report. I did not deduct for it. These cases need a failing test that compares Vitest-style text. That is rare in general, but this repository has such tests.

### Correctness

- claude / Correctness / observed: src/verificationRunner.ts:100
  Finding: Only a title Vitest printed as a failure may start a group. This branch also accepts a `FAIL` line inside a failure's body, after its message. With two failing tests whose diffs each quote two `FAIL` lines with timeouts, the quoted tests filled all eight lines and the test that really timed out was missing. Smallest test: add a quoted `FAIL` line and timeout to the row's assertion diff and expect it to be absent.
- antigravity / Correctness / observed: src/verificationRunner.ts:126
  Finding: Strength. After a group's message, the `in-body` phase ignores everything up to the ruler or a barred heading. It gave the right answer in the first three quoted cases above, where at least one other implementation did not.
- codex / Correctness / observed: src/verificationRunner.ts:83
  Finding: A report must start only at Vitest's barred heading. `⎯*` makes the bars optional, so the plain text `Failed Tests 2` in an assertion diff starts a new report. A real run with a timeout, that diff and a later failure showed only the later failure, so the timeout was lost. Requiring `⎯+` fixes this one.
- codex / Correctness / observed: src/verificationRunner.ts:92
  Finding: The same rule and failure as claude's line 100. A `FAIL` line inside a failure's body starts a group, and in the same two-test run the quoted tests filled all eight lines and hid the real timeout.

### Coverage

All three copy the clones, keep all four clone states and the 15-second limit, add the excerpt to candidate corrections, and record the cause in the commit message. Each has the same gap:

- claude / Coverage / risk: requirement the test finishes well below its timeout in a full `pnpm check`
  Finding: No full-check duration exists for this pin, so this criterion is not yet shown. The plan sets 10 seconds as the limit to report. The cause also still has to be posted on the issue by the owner.
- antigravity / Coverage / risk: requirement the test finishes well below its timeout in a full `pnpm check`
  Finding: No full-check duration exists for this pin, so this criterion is not yet shown. The plan sets 10 seconds as the limit to report. The cause also still has to be posted on the issue by the owner.
- codex / Coverage / risk: requirement the test finishes well below its timeout in a full `pnpm check`
  Finding: No full-check duration exists for this pin, so this criterion is not yet shown. The plan sets 10 seconds as the limit to report. The cause also still has to be posted on the issue by the owner.

### Regression

- claude / Regression / observed: repro old and new `failureDiagnostics` on 24 preserved logs and 6 non-Vitest outputs
  Finding: Strength. The signature was unchanged on 30 of 30, so retry and baseline decisions keep their inputs. The excerpt changed on one, the #351 log, as intended. Antigravity and Codex gave the same result.

### Test quality

I put each row's fixture through one reader carrying, in turn, the five faults raised in the plan reviews: an incomplete report hiding the real one, no timeout priority, a bare `-` taken as a ruler, stdout before stderr, and lost shared titles. Every fixture caught all five and fails on the old code. No fixture contains a quoted `FAIL` line, which is why the faults above went unnoticed. They are counted under Correctness only.

- claude / Test quality / observed: test/runLoop.verification.test.ts:113
  Finding: Strength. The row checks the owner's log, the first outstanding item and the rebuilt correction task for both timed-out names and the timeout, and rejects decoy, simulated and incomplete titles.
- antigravity / Test quality / observed: test/runLoop.verification.test.ts:158
  Finding: Strength. It makes the same checks, and its nine decoys are varied, realistic errors. It also confirms that the full log keeps the decoys and the timed-out name.
- codex / Test quality / observed: test/runLoop.verification.test.ts:121
  Finding: Strength. It has the strictest assertions: it selects the owner's `[ACTION]` message, and requires both titles and their shared timeout as consecutive lines, followed by room for another failure.

### Simplicity

- claude / Simplicity / observed: src/verificationRunner.ts:86
  Finding: State should be easy to follow. Three booleans, `lastKind` and `group` interact to decide when a report opens, closes or replaces another, so a reader has to work out which combinations can occur. That made the line 100 fault easy to miss.
- antigravity / Simplicity / observed: src/verificationRunner.ts:76
  Finding: The change should be as small as the behavior needs. The named phases are clear, but four module-level patterns, a nested ternary for the stream and separate selection code make the file 34 lines longer than codex's. The test file is 49 lines longer than codex's, mostly from a fixture written out line by line.
- codex / Simplicity / observed: src/verificationRunner.ts:75
  Finding: Strength. One function reads the report and builds the excerpt, and the existing stream loop calls it. It is the shortest source file of the three.

### Scope

- claude / Scope / observed: requirement only the four approved product files change
  Finding: Strength. This holds for all three, with no new files, dependencies or unrelated cleanup.

### Missing evidence

The coordinator lists no recorded check results for any pin, so nothing here should be read as a passing suite.
