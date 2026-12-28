## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `f15cc422c2bdcddf4c4083ec79ae7891d600d06e` | 3 | unknown | 4 | 3 | 4 | 4 | 67.5 | 20 | 87.5 | none |
| antigravity | `7a315b044d25f573b90c0b51fa751d9a323258aa` | 3 | unknown | 4 | 3 | 3 | 4 | 65 | 20 | 85 | none |
| codex | `7bd60daa30bae2575709e88df175e92337d6ef47` | 2 | unknown | 4 | 4 | 4 | 4 | 62.5 | 20 | 82.5 | none |

- selected-plan from claude: `aa62a5b2cf336fde8435cee3e53b8f124483dfc6`

### Evidence common to the three pins

I used `node --input-type=module` to run the same small checks against each worktree's diagnostic functions in memory. Replaying the captured stdout and stderr from #351 (`858c28dd-c772-4fb3-aeb4-0fff31afb4ef.log`) returned exactly the failing clone test and its 15,000 ms timeout on all three pins. All three signatures matched and still included the unrelated compiler diagnostic. The action lists no coordinator check results. I did not run any implementation's test files.

All three handled a simulated stdout report, four suite errors, a bare minus in an assertion diff, two titles sharing a timeout and a final incomplete report. They returned the timeout group first, followed by the first two suite groups. With nine 400-character titles, each retained seven titles and the message within 2,048 characters. Each used stdout when stderr had only an incomplete report, preserved generic path normalization and excluded a stray failure after a footer. With an unadorned `Failed Tests 1` line and nine decoys, only Codex recovered the timeout. I scored the decorated headings Vitest emits in the captured log.

At `src/runLoop.ts:3634` the three pins use the same conditional excerpt before the log path. The existing finalization summary at `src/runLoop.ts:3572` feeds both the owner log and the outstanding items. All three extend the existing gate fixture, including the candidate rejection check, and leave retry and baseline decisions intact.

In `test/prepareAgentBranch.test.ts` at lines 74, 264 and 285, all three copy a real seeded clone before modifying any worktree. The published-clone case pushes only its own branch. The refusal case retains separate clean, unpushed, dirty and ahead states and verifies the refs and file contents after refusal. Each removes 45 Git commands in that case and 15 in its neighbor, reuses workspace cleanup and keeps the 15-second timeout. Each stays within the four approved product paths. None changes scheduling, adds dependencies or introduces another test entry point.

The commit messages distinguish measurements under load from inferred overlap with longer suites. Claude condenses the historical table, omitting the per-period start estimates. Antigravity and Codex retain both tables in full. The plan leaves posting the diagnosis on #354 to the owner. The plan's measurements predate these pins, so the ranges above leave full-check timing open.

### Claude

- claude / Correctness / observed: src/verificationRunner.ts:100-110
  Finding: Once a group has a message, its assertion details must not create another failed test. I used Vitest's `diff` on two strings sharing the lines `FAIL  fixture/example.test.ts > from captured output` and `Error: Test timed out in 10ms.` above differing final lines. Placing that diff after an assertion error and before the next ruler put the quoted fixture and 10 ms timeout ahead of the real 15,000 ms timeout.
- claude / Coverage / unknown: No full-check durations for this product pin.
  Resolve: Record both clone-test durations and the log path from the coordinator's full check. The plan sets a 10-second ceiling for the refusal case.
- claude / Test quality / observed: test/runLoop.verification.test.ts:114-119
  Finding: The runner row should detect losing the suite section when the tests heading arrives. Returning only the two timed-out titles and their shared message satisfies every inclusion and exclusion here, even though two complete suite groups still fit. The candidate assertion at line 268 separately verifies the command, separator, stream tag and diagnostic together.
- claude / Regression / observed: src/verificationRunner.ts:155-171
  Finding: Excerpt selection must leave the comparison evidence intact. The bounded display uses the collected groups while the signature still uses every classified diagnostic. The #351 replay retained the compiler error in the signature only.

### Antigravity

- antigravity / Correctness / observed: src/verificationRunner.ts:94-100
  Finding: A tests heading directly after a complete suite group must continue that report. With a suite title and hook timeout immediately followed by the tests heading, a test title and an error, the parser returned only the test error group. It requires an intervening ruler to leave the body phase. This boundary concerns output missing that divider. The intact #351 report parsed correctly.
- antigravity / Coverage / unknown: No full-check durations for this product pin.
  Resolve: Record both clone-test durations and the log path from the coordinator's full check. The plan sets a 10-second ceiling for the refusal case.
- antigravity / Test quality / observed: test/runLoop.verification.test.ts:159-173
  Finding: The runner row should catch a parser that discards the four suite failures on encountering the tests heading. The two timed-out titles and message alone satisfy every summary assertion. The separate raw-log checks still pass with that shortened excerpt because they read the original streams.
- antigravity / Simplicity / observed: test/runLoop.verification.test.ts:106-119
  Finding: The four identical suite layouts need only vary the index. Repeating the colored titles and rulers requires four coordinated edits for a single change to the simulated format. The existing array fixture can generate these lines from the four indices.
- antigravity / Regression / observed: src/verificationRunner.ts:119-126
  Finding: Assertion details must remain part of the current error until the next group boundary. In the same Vitest diff probe, the body phase ignored the quoted fixture and reported only the actual timeout and assertion.

### Codex

- codex / Correctness / observed: src/verificationRunner.ts:83-103
  Finding: Report selection must distinguish runner titles from unrelated output. Appending a decorated `Failed Tests 1` heading, `ordinary output`, `FAIL unrelated command` and `exit 2` to #351 stderr replaced the real timeout with the unrelated command. The parser also accepted the quoted fixture in the Vitest diff probe as a new timeout. The mixed-output case lost the entire actionable report. The other two parsers retained it.
- codex / Coverage / unknown: No full-check durations for this product pin.
  Resolve: Record both clone-test durations and the log path from the coordinator's full check. The plan sets a 10-second ceiling for the refusal case.
- codex / Test quality / observed: test/runLoop.verification.test.ts:119-126
  Finding: The timeout must travel with both titles while retaining the adjacent suite section. The row checks their sequence, the first suite and message, and the passing baseline. Dropping all suite groups fails the assertion at line 123 on the owner summary, outstanding item and correction task.
- codex / Simplicity / observed: src/verificationRunner.ts:122-156
  Finding: The stream choice reuses the existing stdout-then-stderr traversal. Keeping only the current stream's cleaned lines and a bounded excerpt avoids retaining both cleaned arrays and leaves the generic diagnostic loop intact.
