## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `6d929f28c071cdbc7ed174b9b603bce32dd8a2e4` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `d6e48a1b72c678c9085ecf66b70959b121ec5135` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| codex | `cef07e843dd1797774e3bc13042a828aa8c5b5c4` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |

- selected-plan from claude: `13a7ffeb900830f4eb527f71979f3be78c137499`

### Evidence for issue #329

No coordinator check results were supplied for any pin. Their outcomes remain unknown. A coordinator result for each commit would establish them. I assessed the wording, behavior and test design directly and ran no implementation test files or suites.

I used the same small Node script on each exported worktree. It transpiled the source in memory, combined each step's task with its artifact scaffold and called `renderAction`. I checked all 14 actions in local and coordinator modes without results, then the three implementation review actions in both modes with a synthetic failing result. All 34 corresponding outputs were byte-identical across pins. Each contained its expected rule once, retained the applicable Git or private response instructions, and displayed the simulated failure only when supplied.

- claude / Correctness / observed: src/action.ts:192-205
  Finding: Implementation and revision must assign whole files even with empty hooks, while finalization must avoid that assignment. The two responsibilities rendered separately in both modes. Removing the development advice from the coordinator note also prevented a second test instruction.
- antigravity / Correctness / observed: src/action.ts:199-214
  Finding: Missing results must never lead a reviewer to rerun implementation tests. Both ballots judging product pins and the comparison retained the prohibition, the allowance for reviewer-written checks and the missing-result instruction with and without the synthetic result.
- codex / Correctness / observed: src/action.ts:195-214
  Finding: The eight remaining evidence actions must keep their original reviewer limits without receiving the product test assignment. The separate branch preserved those limits on all eight and kept the old investigation sentence out of the other six.

### Test quality

All three exercise the renderer in both modes and would catch the original generic guidance. Each has a small gap in what its assertions distinguish.

- claude / Test quality / risk: test/action.test.ts:65-83
  Finding: The rendered rule must preserve the narrow exception for an approved plan about tests themselves. Dropping the exception from the renderer alone would leave all four matched fragments intact. The alignment case checks the exception in Markdown only. Assert the exception on implementation, revision and the three product review actions.
- claude / Test quality / risk: test/action.test.ts:75-78
  Finding: Planning actions must stay free of implementation run instructions. The loop leaves the fixture's plan-review task in place. Putting the whole-file sentence back in the shared build note would therefore escape this check. Render the task from each definition.
- antigravity / Test quality / risk: test/action.test.ts:72-85
  Finding: The action check must see instructions contributed by the task itself. The loop changes the step identity and submission mode but retains the fixture task. A whole-file instruction added to the shared build note would reach planners undetected. The separate check at `test/orderScaffold.test.ts:297-299` rejects only “every required check”. Include the actual step task in the rendered order.
- codex / Test quality / observed: test/verify-config.test.ts:378
  Finding: The approved plan permits line wrapping. This assertion uses raw Markdown outside the normalization loop. In a separate in-memory string check, wrapping “Either list may be empty” after “may” removed the literal match despite identical normalized text. Use the normalized tracked text for this assertion.

The checks have complementary strengths. Claude's table makes the expected action groups explicit. Antigravity also checks manual work, both script descriptions and the finalization wording in the protocol. Codex passes the real task and required path to the renderer and counts occurrences, so duplicating the same rule fails its check.

### Coverage, regression, simplicity and scope

All three match the approved wording across the five Markdown files after whitespace normalization. They distinguish named commands from assigned work, preserve manual verification and describe empty hook lists and optional final checks accurately. The scaffold in each pin reserves `recorded-check` for a listed result and explains that `repro` identifies the reviewer's own check. The shared build note retains the fixture guidance and drops the blanket check demand.

Each uses the same 11 approved product paths, existing renderer and three existing test files. Claude and Antigravity select responsibility and reviewer text separately. Antigravity also names the unchanged evidence sentence. Codex selects both in one branch structure. All keep the changes local, with no new dependencies, repositories, check selection logic or changes to hook execution. I found no critical failure.
