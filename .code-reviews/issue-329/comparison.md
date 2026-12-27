# Comparison of issue 329 implementations

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `6d929f28c071cdbc7ed174b9b603bce32dd8a2e4` | 4 | 4 | 4 | 2 | 4 | 4 | 92.5 | 0 | 92.5 | none |
| antigravity | `d6e48a1b72c678c9085ecf66b70959b121ec5135` | 4 | 4 | 4 | 3 | 3 | 4 | 93.75 | 0 | 93.75 | none |
| codex | `cef07e843dd1797774e3bc13042a828aa8c5b5c4` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |

- selected-plan from claude: `13a7ffeb900830f4eb527f71979f3be78c137499`

No implementation has a check proposal.

### How I compared them

The coordinator lists no check results for any of the three pins. That is missing
evidence, not a pass. I did not run any implementation's test files. I read the code
and tests, and applied the same checks of my own to a copy of each pin:

| Check | claude | antigravity | codex |
| --- | --- | --- | --- |
| Render all 14 actions in local and coordinator mode | Baseline for comparison | Byte-identical to claude | Byte-identical to claude |
| Compare the five Markdown files, ignoring line wrapping | Baseline for comparison | Identical | Identical |
| Search the actions, protocol template and `AGENTS.md` for banned internal terms | None | None | None |
| Typecheck and lint, source and tests | Passed | Passed | Passed |

So agents read the same text whichever implementation is used. Compared with the issue
baseline, the eight actions the plan leaves alone change only in the two shared edits:
"any configured final checks" and the shorter build note.

The real differences are the structure of the code and what the tests would notice. For
the tests, I changed one phrase at a time in the rendered text and checked whether any
phrase that the implementation's test asserts would then be missing. Two control changes
were noticed in all three.

| Wording regression | claude | antigravity | codex |
| --- | --- | --- | --- |
| Implementation action lets any approved plan widen the run | Missed | Noticed | Noticed |
| Review action loses the narrow exception | Missed | Noticed | Noticed |
| Review action loses "Judge them by reading the code and tests" | Missed | Noticed | Noticed |
| Template loses the finalization rule | Missed | Noticed | Missed |
| Template says coord owns "the candidate and final suites" again | Missed | Noticed | Missed |

This check looks at asserted phrases only. It is not a run of those tests.

### Evidence notes

- claude / Correctness / observed: repro render all 14 actions in both modes from this pin | implementation and revision carry only the run rule, the three review actions only the review rule, finalization only its own rule, and the other eight the current reviewer sentence
  Finding: Each action must carry exactly the rule the plan assigns to it. It does, and the run rule appears once in each verification mode.
- claude / Test quality / observed: test/action.test.ts:64
  Finding: The tests must protect the issue's limit that only an issue about the tests themselves can widen a run. This case never asserts that sentence in a rendered action, so an action allowing "any wider run named in the approved plan" would still pass. The template and AGENTS.md copies are covered, but the action is the text agents follow first. It also misses the other four regressions in the table above.
- claude / Test quality / observed: test/action.test.ts:76
  Finding: Each action should be rendered with its real task text. This case keeps the fixture's fixed task, so it would not notice the run rule being added back to the shared build note, where planning agents would read it.
- claude / Simplicity / observed: src/action.ts:192
  Finding: Strength. The rules are four constants and two small step predicates beside the existing function, and the test uses one compact expected-rule map. A minor blemish is that the review constant carries its own trailing space.
- antigravity / Correctness / observed: repro render all 14 actions in both modes from this pin | output byte-identical to the claude pin
  Finding: Each action must carry exactly the rule the plan assigns to it. It does.
- antigravity / Test quality / observed: test/verify-config.test.ts:385
  Finding: Strength. This is the only test that protects the template's finalization rule and its coordinator-mode wording, and the only one that rejects the old "hook owns its mandatory check" text.
- antigravity / Test quality / observed: test/action.test.ts:74
  Finding: Each action should be rendered with its real task text. This case keeps the fixture's fixed task, so it would not notice the run rule being added back to the shared build note, where planning agents would read it.
- antigravity / Simplicity / observed: test/action.test.ts:65
  Finding: The plan asks for the fewest focused assertions. This case repeats the same positive and negative assertions across four branches, about 56 lines compared with 23 and 34 in the other two. Changing one rule means updating several branches, and the finalization and hook wording is asserted in the case above it as well.
- codex / Correctness / observed: repro render all 14 actions in both modes from this pin | output byte-identical to the claude pin
  Finding: Each action must carry exactly the rule the plan assigns to it. It does.
- codex / Test quality / observed: test/action.test.ts:79
  Finding: Strength. This case renders each action with its real task and requires each rule to appear exactly once or not at all. It is the only one that would notice the run rule being duplicated or put back in the shared build note.
- codex / Test quality / observed: test/verify-config.test.ts:360
  Finding: The published protocol should be protected as well as the actions. This case does not assert the template's finalization rule or its "any configured candidate and final checks" wording, so either could be lost or reverted unnoticed.
- codex / Simplicity / observed: src/action.ts:195
  Finding: The function is rewritten from one expression to a branch per kind of action. That is a larger change than the plan needed, but it reads clearly, avoids testing the same condition twice and changes no output, so I made no deduction.

### Scope and reuse

All three change exactly the 11 approved files, add no files or dependencies, reuse the
existing renderer and fixtures, and leave hooks, configuration and coordinator checks
alone. Antigravity and Codex also rewrap or split some neighboring paragraphs in
`AGENTS.md` and the template. The plan allows line breaks to move, and the words are the
same, so I made no deduction.

### Limits of this comparison

- With no recorded results, whether each pin passes the configured final check is still
  open. The typecheck, lint and rendering results above do not replace it.
- The test-quality ratings rest on reading the tests and on the phrase check, not on
  running mutated code through those tests.
- One of the three implementations is my own. The same questions and checks were applied
  to all of them.
