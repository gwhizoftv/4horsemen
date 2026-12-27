# Plan: limit agent test runs (issue 329)

Wording only. Hooks, workspace config and coord's own checks do not change.

- **Implementation and revision** actions say: run each test file this issue adds
  or changes, in full, and not the full suite, even if the hooks run no checks.
- **Comparison, comparison ballot and consensus ballot** actions say: do not run
  the implementations' test files or suites, including your own, even if no
  results are recorded. Small checks written by the reviewer stay allowed.
- **Finalization** stops telling agents to run focused tests and stops promising
  hook checks.
- Every other action keeps its current reviewer sentence and evidence-only text.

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
| `src/action.ts` | Choose the test-run rule by action, with one definition for both verification modes |
| `src/orderScaffold.ts` | Say that a repro source is a check the reviewer wrote |
| `src/steps.ts` | Drop "and still run every required check" from the build note |
| `templates/product/AGENTS.protocol.md` | Same build-note edit, the test-run rules, named commands and optional final checks |
| `AGENTS.md` | Stop promising a hook command; add the rules for automated actions, named commands and optional final checks |
| `docs/repo-map.md` | Describe the check scripts without saying when an agent must run them |
| `docs/setup-workspace.md` | Update the paragraph on what agents run |
| `docs/coord-driver.md` | Update the repro sentence and one example note |
| `test/action.test.ts` | Update the pinned wording and add one case covering every action |
| `test/orderScaffold.test.ts` | Two assertions in existing cases |
| `test/verify-config.test.ts` | Replace the old-wording assertions in the existing case |

The text blocks below are the exact replacement text. Line breaks can move.

### Action text in `src/action.ts`

Add these strings as constants above the verification section:

```text
WIDER_RUN_NOTE
Only when this issue is about the tests themselves may its approved plan
explicitly ask for a wider run.

ISSUE_TESTS_RULE
Run each test file this issue adds or changes, in full, in your own clone. Do not
run the full suite yourself, even if the hooks run no checks. <WIDER_RUN_NOTE>
Installed hooks still run whatever the workspace configures, and the coordinator
runs any configured final checks before finalizing.

FINALIZE_TESTS_RULE
This action only removes current-issue coordination files and publishes
finalization evidence. Do not run the full suite yourself, even if the hooks run
no checks. Installed hooks run whatever the workspace configures, and the
coordinator runs any configured final checks.

REVIEW_TESTS_RULE
Do not run the implementations' test files or suites, including your own, even if
no results are recorded. Judge them by reading the code and tests. You may write,
run and cite small checks of your own, with the test runner if useful, including
the same check against every implementation. Report missing results as missing,
not as a pass. <WIDER_RUN_NOTE>
```

Then select by step:

| Step | Responsibility line | Reviewer sentence |
| --- | --- | --- |
| R4.implement, R6.revise | ISSUE_TESTS_RULE | Omitted, because these agents are not reviewing |
| R7.finalize | FINALIZE_TESTS_RULE | Omitted, for the same reason |
| R5.compare | Unchanged | REVIEW_TESTS_RULE |
| R5.compare-ballot, R6.ballot | Unchanged | REVIEW_TESTS_RULE |
| The other eight | Unchanged | Unchanged |

The other eight are join, plan, plan review, plan ballot, plan revision, plan
verification, file-map amendment ballot and follow-up filing. They are not asked to
judge an implementation's tests.

Two more edits in the same file:

- In the sentence rendered in every action, "owns final checks at the approved pin"
  becomes "owns any configured final checks at the approved pin".
- In the coordinator-mode note for implementers, delete "Run focused tests while
  developing; do not run the full suite yourself." The rule above it in the same
  section already covers this, so both modes share one definition.

None of this text names a package manager command.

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
"Checks that actually run":

1. Replace the text from "For product commits the hook owns" through "missing
   results are not a pass." Keep the sentence about response-mode ballots, then add:

   ```text
   When implementing or revising, run each test file this issue adds or changes, in
   full, in your own clone. Do not run the full suite yourself, even if the hooks
   run no checks. Installed hooks still run whatever the workspace configures, and
   the coordinator runs any configured final checks before finalizing.

   When comparing implementations or voting on them, do not run the
   implementations' test files or suites, including your own, even if no results
   are recorded. Judge them by reading the code and tests. You may write, run and
   cite small checks of your own, with the test runner if useful, including the
   same check against every implementation. Report missing results as missing, not
   as a pass.

   When finalizing, do not run the full suite yourself, even if the hooks run no
   checks.

   Only when an issue is about the tests themselves may its approved plan
   explicitly ask for a wider run.
   ```

2. "The coordinator owns final checks" becomes "The coordinator owns any configured
   final checks".
3. In the coordinator verification mode paragraph, "coord owns the candidate and
   final suites" becomes "coord owns any configured candidate and final checks".
4. Replace "Follow the named commands in the action or plan." with:

   ```text
   Run the commands the action or plan assigns to you, within the test-run limits in
   this section. Naming a hook or coordinator command in a plan does not assign it to
   you.
   ```

### Repository instructions

In `AGENTS.md`, under "Checks that actually run":

1. Replace "Follow the named commands in the action or plan." with the same text as
   in the template.
2. Replace the text from "In this repository, product" through "only to investigate
   findings." with the block below. Format the two config keys as code in the file.

   ```text
   The workspace config decides which checks the commit and push hooks run
   (verify.precommit and verify.prepush). Either list may be empty, so do not
   assume a hook ran any tests.

   In automated implementation and revision actions, run each test file this issue
   adds or changes, in full, in your own clone. Do not run the full suite yourself,
   even if the hooks run no checks. In automated comparison and ballot actions, do
   not run the implementations' test files or suites, including your own, even if
   no results are recorded. Judge them by reading the code and tests. You may write,
   run and cite small checks of your own, with the test runner if useful, including
   the same check against every implementation. Report missing results as missing,
   not as a pass. Only when an issue is about the tests themselves may its approved
   plan explicitly ask for a wider run. These limits do not apply to owner-driven
   manual work, which has no final coordinator check.

   Publishing only coordination evidence (plans, reviews, signals, amendments,
   escalations) needs artifact/format/evidence validation, not a manual product
   suite.
   ```

3. "The coordinator owns final checks" becomes "The coordinator owns any configured
   final checks".
4. Replace "Full product `pnpm check` includes build, check:fast, and e2e." with the
   text below, so that "Neither suite" further down still refers to two
   described scripts. The version guidance itself does not change.

   ```text
   The main check scripts here are `pnpm check:fast` (lint, typecheck, and the fast
   and system tests, with no build) and `pnpm check` (the build, `check:fast` and
   the e2e tests).
   ```

### Docs

- `docs/repo-map.md`: replace the entries for the fast check, the full check and the
  e2e suite with the text below. The version-bump entry stays.

  ```text
  The workspace config decides which checks the hooks and the coordinator run, and
  its lists may be empty. In an automated issue, the action says which tests an
  agent runs itself.

  - `pnpm check:fast` — lint, typecheck, and the fast and system tests. No build.
  - `pnpm check` — build plus `check:fast` plus e2e.
  - `pnpm test:e2e` — the e2e tests.
  ```

- `docs/setup-workspace.md`: in the paragraph starting "Agents validate evidence
  format", replace the text from "Hooks own mandatory local checks" through "only to
  investigate findings." with:

  ```text
  Hooks run whatever local checks the workspace declares, possibly none. In
  automated issues, implementers and revisers run each test file the issue adds or
  changes, in full, but not the full suite. Agents comparing or voting on
  implementations read the code and tests. They do not run the implementations' test
  files or suites, including their own, but may run small checks they write
  themselves. Only when an issue is about the tests themselves may its approved plan
  explicitly ask for a wider run.
  ```

- `docs/coord-driver.md`: "Cite an independent focused run as repro" becomes "Cite a
  small check you wrote and ran yourself as repro, not a run of an implementation's
  own tests." Its example note says "Resolve: Run that suite at this pin.", which the
  new rule forbids for reviewers. It becomes "Resolve: A coordinator result for that
  suite at this pin."

## Exact file list to be created

None.

## Reuse and Scope

- `verificationSection` and `coordinatorVerificationNote` in `src/action.ts`
  already choose text by `order.stepId` and `order.submissionMode`. The change adds
  four string constants and two small step predicates beside them. The existing
  `["R4.implement", "R6.revise"]` check becomes one of those predicates.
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
   - Update "states check ownership". Every action must say "owns any configured
     final checks", and none may say "hooks own mandatory commit/push checks".
     Implementation, revision and finalization must say that installed hooks run
     whatever the workspace configures. The others keep "not a manual product suite".
   - Add "limits test runs by action", run in local and coordinator mode. It renders
     every entry in the step definitions and requires exactly one of four rules in
     each: the implementation rule for R4.implement and R6.revise, the review rule
     for R5.compare, R5.compare-ballot and R6.ballot, the finalization rule for
     R7.finalize, and the current reviewer sentence for the other eight. Review
     actions must also allow the reviewer to write, run and cite small checks, and
     must report missing results as missing. No action may contain "pnpm" or "Run
     focused tests while developing".
2. `test/orderScaffold.test.ts`
   - The R5.compare case expects the new repro wording.
   - The build-discipline case expects no "every required check".
3. `test/verify-config.test.ts`
   - The existing alignment case compares whitespace-normalized text. In both
     `AGENTS.md` and the template it requires the implementation rule, the review rule
     including the reviewer's own work and the test runner, the narrow exception, the
     named-commands sentence and "owns any configured final checks". It rejects "every
     required check" and the old hook promise. The template must not contain "pnpm".

The implementer runs these three files in full, and not the full suite:

`pnpm exec vitest run --config vitest.config.ts test/action.test.ts test/orderScaffold.test.ts test/verify-config.test.ts`

I applied all of the edits above, docs included, in a scratch copy outside this
clone:

| Check | Result |
| --- | --- |
| The three files, new tests on the old wording | 12 failed, 113 passed |
| The three files, new tests on the new wording | 125 passed |
| Agent-language test file on the new wording | 16 passed |
| Source and test typecheck, and lint on the changed TypeScript files | Passed |

No test reads the edited docs passages. I did not run the full suite.

### Acceptance examples

| Example in the issue | Covered by |
| --- | --- |
| Implementation and revision rule, including empty hooks | Test 1 |
| Comparison and ballot rule, including no recorded results | Test 1 |
| Reviewers' own checks stay allowed and citable | Tests 1, 2 and 3 |
| No "run every required check" | Tests 2 and 3 |
| `AGENTS.md` no longer promises a hook command | Test 3 |
| Other evidence-only actions unchanged | Test 1 |

## Alternatives Rejected

- **Put the rule in the build note.** Planning actions carry that note too, so
  they would be told to run tests they do not have.
- **Remove or replace the reviewer sentence in every action.** The issue asks that
  other evidence-only actions keep their current instructions. See the disposition of
  `[ballot:antigravity#1]`.
- **Give the review rule to every ballot.** Plan and amendment ballots bind no
  implementation.
- **Let any approved plan widen the run.** Some ordinary plans tell the implementer to
  run a wide suite, which would bring back the behavior this issue removes. The
  exception applies only when the issue is about the tests themselves.
- **Ask for related tests as well.** The issue's data does not support it: no
  existing test failed because of a bug in the agent's code.
- **Enforce the limit in hooks or the shell guard.** Out of scope; the issue asks
  for wording only.

## Risks and Mitigations

- **A regression in an untouched test file surfaces only at the final checks.**
  The issue accepts this. Coord still runs any configured final checks on the
  approved commit, and hooks still run what the workspace configures.
- **A product with no hooks and no final checks gets less testing.** The text says
  "any configured final checks" everywhere, so it does not promise a run that will not
  happen. Changing that config is outside this issue.
- **The copies of the rule drift apart.** Tests 1 and 3 check the same key
  sentences in the rendered actions, the template and `AGENTS.md`.
- **An agent sees the current reviewer sentence in an earlier action.** It limits
  extra tests and does not ask for them. Each comparison and ballot action then states
  the stricter rule itself, and Test 1 checks that the two never appear together.
- **Manual work is read as limited too.** `AGENTS.md` excludes it explicitly; the
  template and rendered actions are used only for automated actions.
- **The index flag on `AGENTS.md`.** It is an ordinary tracked file in this clone,
  with no skip-worktree bit. If another clone has the bit set, the implementer
  must escalate and not change index flags.

## Conclusion

Select one short rule by action in the existing verification section, repeat the
rules in the template and `AGENTS.md`, and remove the phrases that led agents to run
full suites. That is eleven edited files, no new files and no change beyond the
wording. The trial shows the updated tests fail on the old text and pass on the new.

## Review Dispositions

### Ballot changes

| Change | Disposition |
| --- | --- |
| [ballot:antigravity#1] | **Partly incorporated, otherwise rejected.** Finalization drops the reviewer sentence, as do implementation and revision. The other eight actions keep it; the reason is below. |
| [ballot:antigravity#2] | Incorporated: FINALIZE_TESTS_RULE in the action text, and Test 1. |
| [ballot:antigravity#3] | Incorporated: action text, protocol template step 2, repository instructions step 3, Tests 1 and 3. |
| [ballot:antigravity#4] | Incorporated: protocol template step 4, repository instructions step 1, Test 3. |
| [ballot:antigravity#5] | Incorporated: "including your own" and the test runner appear in all three copies of the review rule. Tests 1 and 3. |
| [ballot:antigravity#6] | Incorporated: repository instructions step 4 describes both scripts before "Neither suite". |
| [ballot:claude#1] | Incorporated with [ballot:antigravity#4]. Test 3 asserts it. |
| [ballot:claude#2] | Incorporated with [ballot:antigravity#3]. |
| [ballot:claude#3] | Incorporated with [ballot:antigravity#2]. Test 1 also rejects the old finalization text and the implementation rule there. |
| [ballot:claude#4] | Incorporated with [ballot:antigravity#5]. |
| [ballot:claude#5] | Incorporated with [ballot:antigravity#5]. |
| [ballot:claude#6] | Incorporated with [ballot:antigravity#6]. |
| [ballot:codex#1] | Incorporated: named commands as in [ballot:antigravity#4]. The exception now says the approved plan must "explicitly" ask, and only for an issue about the tests themselves. Test 3. |
| [ballot:codex#2] | Incorporated: "any configured final checks" in all three places, protocol template step 3 for the coordinator-mode explanation, and the repo map text, which no longer calls the full check the coordinator's gate. |
| [ballot:codex#3] | Incorporated: the review rule covers the reviewer's own implementation and says "write, run and cite", with the test runner. Tests 1, 2 and 3. |
| [ballot:codex#4] | Incorporated with [ballot:antigravity#6]. |
| [ballot:codex#5] | Incorporated with [ballot:antigravity#2]. |

**Why the other eight actions keep the reviewer sentence** ([ballot:antigravity#1]):

- The issue's last acceptance example is "Other evidence-only actions keep their
  current instructions." The sentence is part of those instructions. Reading the
  example as covering only the responsibility line is possible, but the issue does not
  say so.
- The sentence limits extra tests to investigating a finding, and says missing results
  are not a pass. Removing it would leave those agents with less restriction, not more.
- It does not conflict within any action. The comparison, comparison ballot and
  consensus ballot actions replace it with the stricter rule.
- Codex's review also concludes that this action selection best preserves the
  evidence-only instructions.
- Boundary: "limits test runs by action" in Test 1 requires the sentence in exactly
  those eight actions and rejects it in the other six. If the owner prefers removal, it
  is one branch in the action text and one line in that test.

### Reviews

**Codex, `6f4aac58eb454fc590a5426f014615135cede00a`**

- Finding 5, on this plan (named commands): incorporated. See [ballot:codex#1].
- Findings 1-3 are about Antigravity's plan and finding 4 about the other two. This plan
  already avoids them: no run rule in the build note, one narrow exception for both
  roles, only the three changed test files, and the repo map in the file list.

**Claude, `a7578a46c6889160cd0907b397b1d5b90c7bee8a`**

- The three findings on this plan (named commands, final-check sentence, reviewer's own
  implementation): incorporated. See [ballot:claude#1], [ballot:claude#2] and
  [ballot:claude#4].
- That review said the finalization wording could stay. This revision replaces it,
  because Antigravity's review showed that it promises hook checks that may not exist.
- The other findings are about the Codex and Antigravity plans and need no change here.

**Antigravity, `df673fe72b6f6b3b2f7b2eb9c65d7df5088411ca`**

- Finding 1 on this plan (reviewer sentence in nine other actions): incorporated for
  finalization and rejected for the other eight, as explained above.
- Finding 2 (finalization text): incorporated. See [ballot:antigravity#2].
- Finding 3 (final checks, "Neither suite", test runner in `AGENTS.md`): all three parts
  incorporated. See [ballot:antigravity#3], [ballot:antigravity#6] and
  [ballot:antigravity#5].
- Its scope note says `docs/setup-workspace.md` and `docs/coord-driver.md` go slightly
  beyond the files the issue names. They stay, because both state the old rule and would
  contradict the new one. Each edit is limited to the passage quoted above.
- The other findings are about the Codex and Antigravity plans and need no change here.
