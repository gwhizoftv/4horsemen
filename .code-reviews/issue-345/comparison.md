# Issue 345 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `6b21bf4fc2248e9624f02c0f525c03be605343e2` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| antigravity | `40aa5260175a279f9a247e036787795e8169fee1` | 3 | 4 | 4 | 3 | 2 | 4 | 82.5 | 0 | 82.5 | none |
| codex | `cd817f9e7707f4f84c8e169f378694d4fb292a6f` | 3 | 4 | 4 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |

- selected-plan from claude: `306eb2bf700ac17e30efbdc093dbda6ca2ecb51e`

**How this was checked.** I read each pin's source and tests against the issue and the plan. I also ran
one set of my own checks against the comparison function of all three pins: 37 failing tests on real
Vitest 4.1.12 output, each run twice with changed values, and 7 hand-written reports. The first 29 of
those tests are the cases I used while planning, and all three pins get all 29 right. The differences
below come from the other 8 tests and the 7 reports. I did not run any pin's own test files. The
coordinator lists no check results for any pin, so those are missing, not passed.

**What all three do.** They compare the failed tests instead of all error-like output, pause when the
starting commit fails the same way, and send any other failure back once with the unmatched tests named.
They save the sent-back commit in the same step as the correction, and pause on a repeat with this run's
log, the previous log and the baseline log. After resume they switch only to a valid final commit that
descends from the paused submission. None proposes a new check, so there is no check proposal to review.

In every wrong "same" below, the effect is a pause with both logs, never a passed check. In every wrong
"different", the effect is one unneeded correction before the pause.

### claude

- claude / Correctness / observed: src/verificationRunner.ts:88
  Finding: Only a complete Vitest summary line may end a failure's text; the plan says an error line that merely starts with "Tests" is kept. The patterns for the test totals and for the duration are not anchored at the end of the line. In my Vitest check, an error with the lines "Tests 2 failed for x" and "reason x" compared the same as one ending in "y", because everything from that line on was dropped. "Duration 12ms allowed" did the same. A row with those two errors, expected to differ, would show it.
- claude / Correctness / observed: src/verificationRunner.ts:225
  Finding: Every line before the stack must be compared. Blank lines are dropped before the report is read, so thrown errors "one", blank line, "two" and "one", "two" compared the same in my check.
- claude / Correctness / observed: src/verificationRunner.ts:202
  Finding: Strength: durations are kept whenever the failure prints an expected or received value, not only when the message starts with "AssertionError". This was the only pin that told apart two inline snapshot failures, "took 12ms" and "took 19ms". It was also the only one that matched a temporary folder in a file URL.
- claude / Test quality / observed: test/runLoop.verification.test.ts:138
  Finding: The tests must protect the plan's explicit rules. The only summary row uses real totals. No row has an error line that looks like a total, so the suite accepts the unanchored pattern above. There is also no row for a UUID outside a log name or an unlabelled 64-character digest. Strength: the resume steps at line 230 check both that the paused commit was checked again and why the other marker was refused.
- claude / Simplicity / observed: src/runLoop.ts:3635
  Finding: Strength: the resume decision is one short method that returns a commit or nothing, and the existing path then handles it. The cost is that a new submission's evidence is evaluated twice.

### antigravity

- antigravity / Correctness / observed: src/verificationRunner.ts:380
  Finding: Changing only an asserted value must count as a different failure. Durations are removed from every failure whose message does not start with "AssertionError", but Vitest reports a snapshot mismatch as "Error: Snapshot ... mismatched" with Expected and Received values. Two real inline snapshot failures, "took 12ms" and "took 19ms", compared the same. A row with that output, expected to differ, would show it.
- antigravity / Correctness / observed: src/verificationRunner.ts:203
  Finding: A random temporary folder ending must not make two failures differ. The ending is recognized only before a slash, quote, bracket, comma, colon, semicolon, space, ellipsis or line end. "Cannot open /tmp/loop-ygkNg7." and the same error with another ending compared as different because of the full stop. A folder in a file URL also did, because of the start rule at line 202.
- antigravity / Correctness / observed: src/verificationRunner.ts:332
  Finding: Every line before the stack must be compared. As in the claude pin, blank lines are dropped first, so two errors that differ only by a blank line compared the same.
- antigravity / Correctness / risk: src/runLoop.ts:3673
  Finding: The added line must describe the unmatched tests correctly. It always calls them "Approved-only failing tests", but the list also includes a test that fails on both commits with a different assertion, and every test when the baseline stopped at an earlier check. The agent is then told that the starting commit does not fail a test that it does fail.
- antigravity / Test quality / risk: test/runLoop.verification.test.ts:295
  Finding: The tests must protect the plan's explicit rules. The summary row uses only real totals, and no row covers an error line that looks like one or a UUID outside a log name. The code handles both correctly now, but loosening either pattern would pass this suite. Strength: both full-tick tests use real commits, and the first uses the two test names from #325 and confirms that the action file is untouched.
- antigravity / Simplicity / observed: src/runLoop.ts:4187
  Finding: The change should reuse what exists and stay easy to maintain. It adds about 400 source lines, against about 200 in each other pin, for the same behavior. The resume decision is about 45 nested lines inside the already long tick. The same four-field type is written out at lines 3033, 3567 and 3608. The new state helper at src/state.ts:1711 repeats the conditions of the one above it. A 45-line value parser at src/verificationRunner.ts:256 serves only the cut-off text rule.

### codex

- codex / Correctness / observed: src/verificationRunner.ts:254
  Finding: Changing only an asserted value must count as a different failure. Durations are removed from any "...Error:" message other than AssertionError, which includes Vitest's snapshot mismatches. The same two inline snapshot failures, "took 12ms" and "took 19ms", compared the same. A row with that output, expected to differ, would show it.
- codex / Correctness / observed: src/verificationRunner.ts:228
  Finding: A random temporary folder ending must not make two failures differ. The ending is not recognized before a full stop, a backtick or an ellipsis, and the folder is not recognized in a file URL. All four forms compared as different in my checks.
- codex / Correctness / observed: src/verificationRunner.ts:83
  Finding: Strength: summary lines are matched whole and blank lines are kept (line 99), so this was the only pin that got both later-line checks right.
- codex / Test quality / observed: test/runLoop.verification.test.ts:108
  Finding: Strength: the table covers the plan's explicit rules, including an error line that looks like a total, blank lines (line 106), an unlabelled digest (line 113) and a UUID outside a log name (line 116). The resume test at line 334 asserts exactly which commits were checked. The snapshot and punctuation cases above are not covered; they are counted under Correctness.
- codex / Simplicity / observed: src/runLoop.ts:3566
  Finding: Strength: the resume decision is one method, its evaluated evidence is reused instead of being fetched twice, and the state conditions are shared by both records.

### Coverage, regression and scope

- claude / Coverage / observed: requirement the same submission failing again with no new commit pauses with both logs
  Finding: Delivered, along with the other four requested behaviors. The unmatched-test line is added only when both commits ran the same check.
- antigravity / Coverage / observed: requirement the same submission failing again with no new commit pauses with both logs
  Finding: Delivered, along with the other four requested behaviors.
- codex / Coverage / observed: requirement the same submission failing again with no new commit pauses with both logs
  Finding: Delivered, along with the other four requested behaviors.

I found no regression in any pin. All three keep the shared-failure pause and its replay, leave the
ordinary correction message as it was, and add only optional state fields, so saved state from before
the change still loads. Each changes exactly the six approved product files and adds no dependency.
