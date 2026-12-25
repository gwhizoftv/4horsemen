## Comparison

All three implement the same approved design in the same eight files, add no files or dependencies, and
leave the ballot schema, tally, tie handling and approvals alone. They differ mainly in how strictly
they parse a reviewer's report. I used the rubric this issue introduces, applied equally to my own work.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | 9b7c0fb2b1c37c172744829f16b2a321f1f49584 | 3 | 4 | 4 | 3 | 3 | 4 | 85 | 0 | 85 | none |
| antigravity | 4cfd7dcd863c72863f1d8cfcf204bb971d868e54 | 2 | 4 | 4 | 3 | 2 | 4 | 73.75 | 0 | 73.75 | none |
| codex | 2e7693d5358a8d04c2b0a76f20dee70f38f119f0 | 2 | 4 | 4 | 2 | 4 | 4 | 75 | 0 | 75 | none |

No candidate has a critical failure. Every defect below is a bounded repair in one function or its tests.

### Evidence

Claude

- claude / Correctness / observed: src/evidence.ts:290
  Finding: A file source must name a file and a line. The pattern accepts any token before the colon, so `looks:12` passes as evidence. Codex has the same gap; antigravity rejects it.
- claude / Correctness / observed: src/evidence.ts:261
  Finding: A complete note should not fail over spacing. A blank line between Finding and Repair ends the note, so the report is rejected for a missing repair. All three do this; the approved plan asks for adjacent lines, so it is minor.
- claude / Test quality / observed: repro delete the check for an unknown note on a numeric rating, then run test/evidence.test.ts
  Finding: Each validation rule needs a test that fails without it. The suite still passes with this rule removed. Removing the detached-row and critical-at-full-credit rules was caught.
- claude / Simplicity / observed: src/evidence.ts:261
  Finding: The change should stay small. The validator adds about 250 lines, against 180 for codex, partly for continuation lines and header look-alike detection.

Antigravity

- antigravity / Correctness / observed: src/evidence.ts:394
  Finding: The approved plan says to reject stray candidate rows. Parsing stops at the blank line and never looks for later rows, so a duplicate or unbound candidate row placed after the table is accepted. A reader then sees two assessments of one candidate.
- antigravity / Correctness / observed: src/evidence.ts:276
  Finding: The approved plan says an unrelated findings table does not count as a second rubric. Any table with Agent and Pin columns does here, so a valid report with an Agent, Pin, Finding table is rejected.
- antigravity / Correctness / observed: src/evidence.ts:535
  Finding: Additional prose must be allowed. An ordinary bullet such as `- src / test / docs: all in scope` is parsed as a note and rejected.
- antigravity / Correctness / observed: src/evidence.ts:304
  Finding: A truthful file source must be accepted. A root file without a dot, such as `Makefile:12`, is rejected.
- antigravity / Test quality / observed: test/evidence.test.ts:784
  Finding: Tests should cover each planned rejection. No case places a candidate row outside the table, so the first defect above went unnoticed. The other mutations check the specific message, and both rules I removed were caught.
- antigravity / Simplicity / observed: src/evidence.ts:276
  Finding: The change should avoid needless complexity. The validator adds about 560 lines, including a hand-written decimal parser and formatter, three separately tracked note fields and an extra line-reference syntax. Codex enforces nearly the same rules in 180.

Codex

- codex / Correctness / observed: src/evidence.ts:254
  Finding: Text wrapping must not invalidate a complete note. Labels are read at fixed line offsets, so a Finding wrapped onto a second line makes the Repair below it count as missing. The one-line rule is only in the operator guide, not stated in the action, so reviewers will meet it as a rejection.
- codex / Correctness / observed: src/evidence.ts:238
  Finding: Additional prose must be allowed. Any bullet with a spaced slash after its first word, such as `- lint / typecheck pass at both pins`, is treated as a malformed note and rejects the report.
- codex / Correctness / observed: src/evidence.ts:227
  Finding: A truthful source must be accepted. A backticked `src/a.ts:12` and a range such as src/a.ts:12-20 are rejected. Line 338 likewise rejects a correct pin in backticks, which is how the action's own input list shows pins.
- codex / Test quality / observed: repro delete the check for an unknown note on a numeric rating, then separately the check for a critical note at full credit, and run test/evidence.test.ts
  Finding: Each validation rule needs a test that fails without it. The suite passes with either rule removed. Its mutation loop at test/evidence.test.ts:861 asserts only that the report was rejected, so a case can pass because a different rule fired.
- codex / Simplicity / observed: src/evidence.ts:238
  Finding: This is a strength. It has the smallest validator, with clear helpers for sources, notes and rows, and shares fence detection with plan parsing.

### Repairs worth carrying into the revision

Whichever candidate is revised, the result should:

1. accept wrapped note fields, backticked pins and sources, line ranges and ordinary bullets with slashes;
2. reject candidate rows outside the table, while allowing findings tables with Agent and Pin columns;
3. require a file-like path before the line number, without rejecting root files such as `Makefile`;
4. assert the specific message for every rejection case, and cover an unknown note on a numeric rating,
   a critical note at full credit and a detached row.

### Shared strengths

Each binds the approved plan and amendments to the comparison only, separates missing-document errors
from missing-pin errors, handles pipes in evidence, cross-checks recorded results by agent, pin and
name, and keeps a shared-pin case working. Each end-to-end canary covers a higher-scoring blocked
candidate, an incomplete one, a partial vote that publishes nothing, and feedback reaching the reviser.
All three document the weights, worked examples, exceptions and pilot assessment.

### Checks run

- For all three: compiled scratch copies, sent the same 24 reports (13 truthful, 11 broken) through each
  validator, and removed individual rules to see whether the evidence suite noticed.
- For codex and antigravity: the evidence, scaffold and agent-language suites and the end-to-end canary
  pass. The language suite first failed only because my scratch copies had no Git history.
- For claude: typecheck, lint and the end-to-end canary passed during implementation. In the full fast
  and system run seven tests timed out under load, and all seven passed when rerun.
- I did not run the full fast or system suites for codex or antigravity. No coordinator check results
  were supplied for any pin, so none are claimed.
