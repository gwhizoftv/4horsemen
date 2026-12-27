# Issue #329 — Test runs during automated issue work

Change the instructions agents read. Implementers run the issue's changed test files in full. Reviewers read the code and tests and can write small checks of their own. The workspace still decides what the installed hooks and coordinator run.

## Exact File List to be changed or deleted

- `src/action.ts` — separate implementation and revision guidance from finalization, and replace the blanket reviewer sentence with guidance for comparisons and ballots.
- `src/steps.ts` — remove the instruction to run every required check from the shared build note. Retain its guidance on test design, fixtures and preserving working mechanisms.
- `src/orderScaffold.ts` — clarify the source of a reviewer's `repro` in the comparison rubric.
- `templates/product/AGENTS.protocol.md` — align both Implementation discipline and Checks that actually run with the automated actions.
- `AGENTS.md` — correct the fixed precommit claim and scope the test rules and coordinator responsibilities to automated issues.
- `docs/setup-workspace.md` — update only the paragraph immediately before Coordinator verification mode. It repeats the old restriction on reviewer checks and could direct readers to rerun existing tests.
- `test/action.test.ts` — update the verification instructions cases for both modes, review actions and unaffected responsibilities.
- `test/orderScaffold.test.ts` — extend the existing build note and comparison rubric assertions.
- `test/verify-config.test.ts` — replace assertions that require the obsolete wording in the tracked instructions and the published protocol.

No deletions.

## Exact file list to be created

None. The existing action renderer, Markdown sources and test fixtures cover the change.

## Reuse and Scope

Use the existing `InternalOrder` fields in `verificationSection`, shared by `renderGitAction` and `renderResponseAction`. Select the instruction by task and submission mode, independently of whether results exist. Keep `candidateResultsSection` intact. Leave only mode-specific details in `coordinatorVerificationNote`.

**Implementation and revision.** Give `R4.implement` and `R6.revise` the same instruction once in either mode. In your own clone, run each test file the issue adds or changes in full, including pre-existing cases. Count changes across the issue, even if the latest revision edits only product code. Skip unrelated files. Do not run the full suite yourself, even if hooks run no checks. No changed test files means no substitute run. Keep the amendment-request exemption and leave `R7.finalize` with its existing cleanup and hook responsibilities.

**Comparison and ballots.** Replace the blanket reviewer sentence. In `R5.compare` and response ballots, apply this guidance when judging implementations or revisions. Read the code and tests. Do not run any implementation's test files or suites, including your own, even to investigate a finding or fill a gap in results. Cite available results for each pin. Report missing results as missing and never infer a pass. You may write, run and cite small checks of your own, use a test runner and apply the same check to every implementation. In `comparisonRubric`, describe `repro` as the command and observation for a check written by the reviewer for this review. Reserve `recorded-check` for a result listed by the coordinator for that pin. Keep the evidence grammar and rating table.

**Limits.** Only an approved plan for an issue about the tests themselves can explicitly authorize wider runs. State this exception for both roles. The comparison and consensus ballots (`R5.compare-ballot` and `R6.ballot`) judge product pins. Keep plan, plan verification and amendment ballots limited to their documents, with no duty to seek product results. Retain response validation, no Git writes for ballots and the existing evidence-only instructions for other actions.

**Check ownership.** Installed hooks run the checks configured for the workspace and change type. The `verify.precommit` and `verify.prepush` lists can be empty. Before finalizing, the coordinator runs any configured final checks at the approved pin against the frozen issue baseline. Preserve documentation classification, coordinator-mode candidate checks, failure commands and logs, coordinated hook checks and correct result attribution. Remove the duplicate focused-test direction in the mode note.

**Consistency.** Trim `BUILD_DISCIPLINE_NOTE` and its template counterpart without changing where `STEP_DEFINITIONS` uses the note. Mirror the rules in the protocol read by `renderAgentsProtocolBlock` and the tracked root instructions. Qualify the direction to follow named commands so listing a hook or coordinator command in a plan does not assign it to an agent. Keep generated instructions free of pnpm commands and internal workflow labels. Preserve manual verification under the owner's instructions, with no coordinator final check. Leave version guidance and index flags alone.

Reuse the verification instructions tests and their `order("/runtime")` fixture with `renderAction`, the existing two-candidate `renderArtifactScaffold` case, and the shipped-examples comparison of tracked text with the rendered protocol.

## Tests

Extend existing cases using their current fixtures. No new repositories, clones or remotes are needed.

- In `test/action.test.ts`, split the current three-way hook assertion. Use `renderAction` with the in-memory order fixture for implementation and revision in local and coordinator modes. Assert whole files in the agent's clone, no full suite even with empty hooks, the narrow plan exception and conditional final checks. Retain the mode-note comparison. Check that finalization and ordinary evidence actions do not inherit the assignment. Today's shared focused-test sentence omits these limits.
- In the same file, extend the comparison and response cases using valid response paths. Cover comparison, comparison ballot and revision ballot without results, plus the existing recorded-results example. Assert reading without reruns, reporting missing results without pass credit and permission to write, run and cite the same small check across implementations with a test runner. Reject the old invitation to run additional tests. Keep recorded-result, no-Git and evidence-only assertions. Verify document ballots still require only response and input validation.
- In `test/orderScaffold.test.ts`, extend the build note placement test to reject the blanket check demand. In the two-implementation comparison fixture, check that `renderArtifactScaffold` distinguishes reviewer-written checks from implementation tests. The current “own focused run” wording leaves that distinction open.
- In `test/verify-config.test.ts`, replace the shipped-examples assertions requiring the old mandatory-hook and investigation wording. Normalize whitespace and check the tracked instructions and rendered protocol independently for both roles, the exception, configurable hooks and optional final checks. Reject the fixed precommit promise in the root instructions, pnpm commands in the template and blanket check demands in either. Keep evidence exemptions.

During implementation and revision run `pnpm exec vitest run --config vitest.config.ts test/action.test.ts test/orderScaffold.test.ts test/verify-config.test.ts` in the agent's clone, without a test-name filter. Read the revised workspace paragraph against the two instruction sources. Leave configured hook and coordinator checks to their owners.

## Alternatives Rejected

Changing hooks or adding a test selector would alter execution policy. Filtering to new test names would miss regressions in older cases in the same file. Keep this change to wording and its regression tests.

## Risks and Mitigations

- Generic advice could override a specific limit. Keep one instruction per role in the renderer and check both modes and both Markdown sources.
- A reviewer could relabel an existing test as a reproduction. Tie permission to checks written for the review, regardless of runner.
- A workspace may configure no checks. Use conditional wording and keep missing coordinator evidence distinct from reviewer observations.

## Conclusion

The plan changes how automated agents select and report tests. It preserves hook behavior, workspace settings, coordinator verification and manual work.
