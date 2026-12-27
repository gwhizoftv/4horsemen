# Plan: limit agent test runs (issue 329)

Wording only. Hooks, workspace config and coord's own checks do not change.

- **Implementation and revision** actions say: run each test file this issue adds
  or changes, in full, and not the full suite, even if the hooks run no checks.
- **Comparison, comparison ballot and consensus ballot** actions say: do not run
  the implementations' test files or suites, even if no results are recorded.
  Small checks written by the reviewer stay allowed.
- Every other action keeps its current verification text.

Two things the issue does not mention:

- A second test pins the old wording. The "aligns tracked and refreshed
  verification instructions" case in `test/verify-config.test.ts` requires "hook
  owns its mandatory check" and "investigate a finding" in both `AGENTS.md` and
  the protocol template, so it must change too.
- Three docs repeat the old rules. One of them, `docs/repo-map.md`, is given to
  agents as repo context in the example config, and says the fast check is
  "Required before every commit".

## Exact File List to be changed or deleted

No file is deleted.

| File | Change |
| --- | --- |
| `src/action.ts` | Choose the test-run rule by action, and use one definition in both verification modes |
| `src/orderScaffold.ts` | Say that a repro source is a check the reviewer wrote |
| `src/steps.ts` | Drop "and still run every required check" from the build note |
| `templates/product/AGENTS.protocol.md` | Same build-note edit, plus both test-run rules |
| `AGENTS.md` | Stop promising a hook command, and add both rules for automated actions only |
| `docs/repo-map.md` | Stop saying the fast check is required before every commit |
| `docs/setup-workspace.md` | Update the paragraph on what agents run |
| `docs/coord-driver.md` | Update the repro sentence and one example note |
| `test/action.test.ts` | Update the pinned wording and add one case covering every action |
| `test/orderScaffold.test.ts` | Two assertions in existing cases |
| `test/verify-config.test.ts` | Replace the old-wording assertions in the existing case |

### Action text in `src/action.ts`

Add these strings as constants above the verification section:

```text
WIDER_RUN_NOTE
Only when this issue is about the tests themselves may its approved plan ask for
a wider run.

ISSUE_TESTS_RULE
Run each test file this issue adds or changes, in full, in your own clone. Do not
run the full suite yourself, even if the hooks run no checks. <WIDER_RUN_NOTE>
Installed hooks still run whatever the workspace configures, and the coordinator
runs any configured final checks before finalizing.

REVIEW_TESTS_RULE
Do not run the implementations' test files or suites, even if no results are
recorded. Judge them by reading the code and tests. You may write and run small
checks of your own, with the test runner if useful, including the same check
against every implementation. Report missing results as missing, not as a pass.
<WIDER_RUN_NOTE>
```

Then select by step:

| Step | Responsibility line | Reviewer sentence |
| --- | --- | --- |
| R4.implement, R6.revise | ISSUE_TESTS_RULE | Omitted, because these agents are not reviewing |
| R5.compare | Unchanged | REVIEW_TESTS_RULE |
| R5.compare-ballot, R6.ballot | Unchanged | REVIEW_TESTS_RULE |
| R7.finalize | Unchanged | Unchanged |
| All others | Unchanged | Unchanged |

Plan ballots, plan verification and file-map amendment ballots count as "all
others": they bind no implementation, so there are no implementation tests to
rule out.

In the coordinator-mode note for implementers, delete "Run focused tests while
developing; do not run the full suite yourself." The rule above it in the same
section already covers this, so both modes share one definition.

"Any configured final checks" stays true for a product with none configured. None
of this text names a package manager command.

### Scaffold and build note

- `src/orderScaffold.ts`: replace "and repro for your own focused run" with "and
  repro for a small check you wrote and ran yourself, not for a run of an
  implementation's own tests".
- `src/steps.ts`: the sentence becomes "Add the fewest focused tests needed and
  prefer extending an existing test file." The clause is dropped, not reworded,
  because planning actions also carry this note and run no tests. The test-run
  rule appears once, in the verification section.

### Protocol template

In `templates/product/AGENTS.protocol.md`, make the same build-note edit. Under
"Checks that actually run", replace the text from "For product commits the hook
owns" through "missing results are not a pass." and keep the sentence about
response-mode ballots. Add:

```text
When implementing or revising, run each test file this issue adds or changes, in
full, in your own clone. Do not run the full suite yourself, even if the hooks
run no checks. Installed hooks still run whatever the workspace configures, and
the coordinator runs any configured final checks before finalizing.

When comparing implementations or voting on them, do not run the
implementations' test files or suites, even if no results are recorded. Judge
them by reading the code and tests. You may write and run small checks of your
own, with the test runner if useful, including the same check against every
implementation. Report missing results as missing, not as a pass.

Only when an issue is about the tests themselves may its approved plan ask for a
wider run.
```

### Repository instructions

In `AGENTS.md`, replace the text from "In this repository, product" through "only
to investigate findings." with the block below. Format the two config keys as
code in the file. The rest of the paragraph stays, starting at "Allowlisted
documentation".

```text
The workspace config decides which checks the commit and push hooks run
(verify.precommit and verify.prepush). Either list may be empty, so do not
assume a hook ran any tests.

In automated implementation and revision actions, run each test file this issue
adds or changes, in full, in your own clone. Do not run the full suite yourself,
even if the hooks run no checks. In automated comparison and ballot actions, do
not run the implementations' test files or suites, even if no results are
recorded. Judge them by reading the code and tests. You may write and run small
checks of your own, including the same check against every implementation.
Report missing results as missing, not as a pass. Only when an issue is about
the tests themselves may its approved plan ask for a wider run. These limits do
not apply to owner-driven manual work, which has no final coordinator check.

Publishing only coordination evidence (plans, reviews, signals, amendments,
escalations) needs artifact/format/evidence validation, not a manual product
suite.
```

### Docs

- `docs/repo-map.md`: describe the fast check and the e2e suite by what they run.
  Say that hooks run them only if the workspace config declares them, that the
  lists may be empty, and that an automated action limits what an agent runs
  itself. Keep the full check described as the coordinator's.
- `docs/setup-workspace.md`: in the paragraph starting "Agents validate evidence
  format", replace the sentences from "Hooks own mandatory local checks" through
  "only to investigate findings" with the two rules in one sentence each, and say
  that hooks run whatever the workspace declares, possibly nothing.
- `docs/coord-driver.md`: replace "Cite an independent focused run as repro" with
  the scaffold's new meaning. Its example note says "Resolve: Run that suite at
  this pin.", which the new rule forbids for reviewers. Change it to "Resolve: A
  coordinator result for that suite at this pin."

## Exact file list to be created

None.

## Reuse and Scope

- `verificationSection` and `coordinatorVerificationNote` in `src/action.ts`
  already choose text by `order.stepId` and `order.submissionMode`. The change
  adds three string constants and two small step predicates beside them. The
  existing `["R4.implement", "R6.revise"]` check becomes one of those predicates.
- `BUILD_DISCIPLINE_NOTE` in `src/steps.ts` and `comparisonRubric` in
  `src/orderScaffold.ts` are edited in place.
- `renderAgentsProtocolBlock` publishes the template as each action's
  `protocol.md`, so the template edit needs no code change.
- Tests reuse the `order()` fixture in `test/action.test.ts`, `STEP_DEFINITIONS`,
  and the file reads already in `test/verify-config.test.ts`. No Git repository,
  remote or clone fixture is needed.
- No new file, dependency or exported symbol.

Left alone on purpose:

- `CONTRIBUTING.md` and `README.md` address human contributors, who have no final
  coordinator check. The root `plan.md` is an old issue's plan.
- `templates/product/AGENTS.md` already says hooks run what the project declares.
- `githooks/`, `config.example.json`, `package.json` and all check selection code.

## Tests

All cases join existing files.

1. `test/action.test.ts`
   - Update "states check ownership": only finalization still expects "hooks own
     mandatory commit/push checks".
   - Add "limits test runs by action", run in local and coordinator mode. It
     renders every entry in the step definitions and requires exactly one of
     three rules in each: the implementation rule for R4.implement and R6.revise,
     the review rule for R5.compare, R5.compare-ballot and R6.ballot, and the
     current reviewer sentence for all others. Review actions must also allow the
     reviewer's own checks and report missing results as missing. No action may
     contain "pnpm".
2. `test/orderScaffold.test.ts`
   - The R5.compare case expects the new repro wording.
   - The build-discipline case expects no "every required check".
3. `test/verify-config.test.ts`
   - The existing alignment case compares whitespace-normalized text. It requires
     both rules in `AGENTS.md` and the template, and rejects both "every required
     check" and the old hook promise. The template must not contain "pnpm".

The implementer runs these three files in full, and not the full suite:

`pnpm exec vitest run --config vitest.config.ts test/action.test.ts test/orderScaffold.test.ts test/verify-config.test.ts`

I tried the source, template, `AGENTS.md` and test edits in a scratch copy
outside this clone:

| Check | Result |
| --- | --- |
| The three files, new tests on the old wording | 5 failed, 120 passed |
| The three files, new tests on the new wording | 125 passed |
| Agent-language test file on the new wording | 16 passed |
| Source and test typecheck, and lint on the changed TypeScript files | Passed |

The docs edits were not part of that trial, and no test reads those passages. I
did not run the full suite.

### Acceptance examples

| Example in the issue | Covered by |
| --- | --- |
| Implementation and revision rule, including empty hooks | Test 1 |
| Comparison and ballot rule, including no recorded results | Test 1 |
| Reviewers' own checks stay allowed and citable | Tests 1 and 2 |
| No "run every required check" | Tests 2 and 3 |
| `AGENTS.md` no longer promises a hook command | Test 3 |
| Other evidence-only actions unchanged | Test 1 |

## Alternatives Rejected

- **Put the rule in the build note.** Planning actions carry that note too, so
  they would be told to run tests they do not have.
- **Replace the reviewer sentence in every action.** The issue asks that other
  evidence-only actions keep their instructions.
- **Give the review rule to every ballot.** Plan and amendment ballots bind no
  implementation.
- **Let any approved plan widen the run.** Plans often name full check commands,
  which would bring back the behavior this issue removes. The exception applies
  only when the issue is about the tests themselves.
- **Ask for related tests as well.** The issue's data does not support it: no
  existing test failed because of a bug in the agent's code.
- **Enforce the limit in hooks or the shell guard.** Out of scope; the issue asks
  for wording only.

## Risks and Mitigations

- **A regression in an untouched test file surfaces only at the final checks.**
  The issue accepts this. Coord still runs the configured final checks on the
  approved commit, and hooks still run what the workspace configures.
- **A product with no hooks and no final checks gets less testing.** The text says
  "any configured final checks", so it does not promise a run that will not
  happen. Changing that config is outside this issue.
- **The copies of the rule drift apart.** Tests 1 and 3 check the same key
  sentences in the rendered actions, the template and `AGENTS.md`.
- **Manual work is read as limited too.** `AGENTS.md` excludes it explicitly; the
  template and rendered actions are used only for automated actions.
- **The index flag on `AGENTS.md`.** It is an ordinary tracked file in this clone,
  with no skip-worktree bit. If another clone has the bit set, the implementer
  must escalate and not change index flags.

## Conclusion

Select one of two short rules by action in the existing verification section,
repeat them in the template and `AGENTS.md`, and remove the phrases that led
agents to run full suites. That is eleven edited files, no new files and no
behavior change outside the wording. The trial shows the updated tests fail on
the old text and pass on the new.
