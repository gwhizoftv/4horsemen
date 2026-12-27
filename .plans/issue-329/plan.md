# Plan for Issue #329: Limit Agent Test Runs

## Exact File List to be changed or deleted

- `src/action.ts`
  - In `coordinatorVerificationNote` (lines 151-157), update the implementation and revision branch so it uses the same test-run rule as local mode instead of "Run focused tests while developing": instruct agents to run each test file this issue adds or changes, in full — not only the new tests in it (plus any wider run named in the approved plan) — and not to run the full suite themselves. Keep it a single paragraph with no internal newlines (preserving the local-vs-coordinator diff invariant) and without any product-specific command names.
  - In `verificationSection` (lines 171-183):
    - Split the implementation/revision branch (R4.implement and R6.revise) from finalization (R7.finalize):
      - For implementation and revision actions: replace "Run focused tests while developing. The hooks own mandatory commit/push checks; do not manually duplicate their full commands immediately before committing." with:
        > Run each test file this issue adds or changes, in full — not only the new tests in it (plus any wider run named in the approved plan). Do not run the full suite yourself, even if the hooks run no checks. Installed hooks still run whatever the workspace configures; do not manually duplicate their commands before committing. The coordinator runs any configured final checks before finalizing.
      - For finalization actions: state:
        > Finalization removes only current-issue coordination files and publishes finalization evidence; do not run the full suite yourself, even if the hooks run no checks. Installed hooks still run whatever the workspace configures; do not manually duplicate their commands before committing. The coordinator runs any configured final checks before publication.
      - Keep other evidence-only Git actions (join, plan, plan review, plan revision, comparison, and follow-up) on the unchanged sentence:
        > Publishing only coordination evidence requires artifact/format/evidence validation, not a manual product suite.
      - Keep response-mode ballot actions on the unchanged sentence:
        > Validate this response's format and bound inputs. Do not commit or push, and do not run a product suite merely to cast a ballot.
    - Replace the shared reviewer sentence (line 179, currently "Reviewers read existing verification results for unchanged implementations and run additional tests only to investigate a finding; missing results are not a pass.") with:
      > When reviewing, comparing, or balloting: do not run the implementations' test files or suites, even if no results are recorded. Judge them by reading the code and tests. You may write and run small checks of your own, including the same check against every implementation, and they may use the test runner. Report missing results as missing, not as a pass.
    - Update line 181 from "owns final checks at the approved pin" to "owns any configured final checks at the approved pin" so the wording stays accurate when a product declares no final checks. Keep all text free of product-specific command names and banned internal vocabulary.

- `src/orderScaffold.ts`
  - In `comparisonRubric` (lines 149-150), retain the source formats ("`<file>:<line>`", "`requirement <specific criterion>`", "`repro <command and observed result>`", "`check <name> exit <code>`", and "`recorded-check <name> exit <code>`"), and replace "and repro for your own focused run." with wording specifying that "`repro`" is for a small check the reviewer wrote (including the same check against every implementation, using the test runner if helpful) — not a run of the implementation's test files or suites.

- `src/steps.ts`
  - In `BUILD_DISCIPLINE_NOTE` (line 60), replace "Add the fewest focused tests needed, prefer extending an existing test file, and still run every required check." with:
    > Add the fewest focused tests needed, prefer extending an existing test file, and run each test file this issue adds or changes, in full — not only the new tests in it (plus any wider run named in the approved plan), not the full suite.
  - Keep the test-fixture guidance (lines 61-63) and `PRESERVATION_NOTE` verbatim.

- `templates/product/AGENTS.protocol.md`
  - Under Implementation discipline (lines 189-191), replace "and still run every required check." so the sentence matches `src/steps.ts`: during automated issue actions, run each test file the issue adds or changes in full — not only the new tests in it (plus any wider run named in the approved plan), not the full suite. Preserve the surrounding preservation and test-fixture paragraphs verbatim.
  - Under Checks that actually run (lines 216-228):
    - Keep the opening coordination-evidence sentence ending with "not a manual product suite."
    - Replace "For product commits the hook owns its mandatory check; do not manually duplicate it immediately before committing. Use focused tests while developing." with the automated-issue implementation/revision rule: run each test file this issue adds or changes, in full — not only the new tests in it (plus any wider run named in the approved plan); do not run the full suite yourself, even if the hooks run no checks; installed hooks still run whatever the workspace configures (which may be empty; do not manually duplicate their commands before committing); owner-driven manual work has no final coordinator check, so run the checks the task needs there.
    - Replace "Reviewers read existing verification results for unchanged implementations and run additional tests only to investigate a finding; missing results are not a pass." with the comparison/ballot rule: when comparing or balloting, do not run the implementations' test files or suites, even if no results are recorded; judge them by reading the code and tests; reviewers may write and run small checks of their own, including the same check against every implementation, and they may use the test runner; report missing results as missing, not as a pass.
    - Keep "Response-mode ballots still do not commit or push."
    - Update line 226 from "The coordinator owns final checks" to "The coordinator owns any configured final checks".
    - Keep the template product-agnostic (no pnpm commands) and preserve the coordinator-mode, ready-handshake, and containment-probe paragraphs unchanged.

- `AGENTS.md`
  - Under Checks that actually run (lines 126-139):
    - Remove the promise that product verify.precommit is pnpm check:fast and "The hook owns that mandatory check". State instead that the workspace config decides verify.precommit and verify.prepush, either list may be empty, and installed hooks run whatever the workspace configures (do not manually duplicate their commands before committing).
    - Add the automated-issue implementation/revision rule (run each test file this issue adds or changes, in full — not only the new tests in it — plus any wider run named in the approved plan; do not run the full suite yourself even when hooks run no checks) and explicitly note that owner-driven manual work has no final coordinator check, so run the checks the task needs there.
    - Keep the coordination-evidence sentence containing "not a manual product suite."
    - Replace "Reviewers read existing verification results for unchanged implementations and run additional tests only to investigate findings." with the comparison/ballot rule: when comparing or balloting, do not run the implementations' test files or suites, even when no results are recorded; judge them by reading the code and tests; reviewers may write and run small checks of their own, including the same check against every implementation, and they may use the test runner; report missing results as missing rather than as a pass.
    - Update "The coordinator owns final checks" to "The coordinator owns any configured final checks".
    - Describe pnpm check:fast (lint, typecheck, fast tests, and system tests — no build) and full pnpm check (build, check:fast, and e2e) strictly as repository scripts rather than guaranteed hook commands, and keep the remaining documentation-profile, coordinator-claim, response-ballot, and version-bump sentences intact.

- `test/action.test.ts`
  - Update the verification instructions suite (lines 51-85) to test the new implementation/revision, finalization, coordinator-mode, evidence-only, comparison, and response-ballot verification wording, plus negative checks ensuring old wording and pnpm command names are absent.

- `test/orderScaffold.test.ts`
  - Extend the comparison scaffold test (around line 212) and the build-discipline test (lines 290-296) to verify the updated `repro` explanation and the updated `BUILD_DISCIPLINE_NOTE` text (no "run every required check", whole-file rule present, no pnpm commands).

- `test/verify-config.test.ts`
  - Update the shipped-examples verification alignment test (lines 360-369) to replace the obsolete assertions for "hook owns (that|its) mandatory check" and "investigate (a finding|findings)" with assertions covering the new aligned verification rules in `AGENTS.md` and `templates/product/AGENTS.protocol.md`.

## Exact file list to be created

None. All changes fit in the existing source, template, instruction, and test files listed above.

## Reuse and Scope

- Reuses existing rendering and assembly functions without changing signatures or control flow outside the single finalization branch in `verificationSection`:
  - `renderAction`, `verificationSection`, and `coordinatorVerificationNote` in `src/action.ts`
  - `comparisonRubric` and `renderArtifactScaffold` in `src/orderScaffold.ts`
  - `BUILD_DISCIPLINE_NOTE`, `PRESERVATION_NOTE`, and `STEP_DEFINITIONS` in `src/steps.ts`
  - `renderAgentsProtocolBlock` in `src/agentsProtocol.ts` (read-only reuse; loads `templates/product/AGENTS.protocol.md`)
  - `findAgentLanguageViolations` and `AGENT_FACING_PROSE_FILES` in `src/agentLanguage.ts` (read-only reuse via `test/agentLanguage.test.ts`)
- Reuses existing test files and fixtures with no new test files or Git fixtures:
  - `order` helper and `describe("verification instructions", ...)` in `test/action.test.ts`
  - `describe("orderScaffold", ...)` in `test/orderScaffold.test.ts`
  - `describe("shipped examples", ...)` in `test/verify-config.test.ts`
  - `test/agentLanguage.test.ts` (unmodified; already validates banned vocabulary across all 14 rendered actions, `templates/product/AGENTS.protocol.md`, `templates/product/AGENTS.md`, and `HEAD:AGENTS.md`, and is executed by `pnpm check:docs`)
- Scope boundary: wording and test updates only. No changes to `githooks/`, `src/hookPolicy.ts`, `src/evidence.ts`, `config.example.json`, `package.json`, `templates/product/AGENTS.md`, `docs/repo-map.md`, or `docs/coord-driver.md`. No new files, helpers, or dependencies are introduced.

## Tests

All new and updated cases extend existing fast in-memory / file-read unit tests (no Git repositories, remotes, or agent clones are created), fail before the wording changes, and pass after them:

1. `test/action.test.ts` (inside the existing verification instructions describe block so `pnpm check:docs` runs it too):
   - Implementation and revision actions assert whole-file test instructions ("Run each test file this issue adds or changes, in full"), mention of wider runs named in the approved plan, "Do not run the full suite yourself, even if the hooks run no checks", "Installed hooks still run whatever the workspace configures", and "coordinator runs any configured final checks"; assert absence of "Run focused tests while developing", "hooks own mandatory commit/push checks", and "pnpm".
   - Finalization actions assert no full-suite runs even when hooks run no checks, hooks run whatever the workspace configures, and absence of the per-file implementation test instruction ("Run each test file") and "hooks own mandatory commit/push checks".
   - Coordinator verification mode for implementation and revision actions asserts the same whole-file test rule and no full suite, absence of "Run focused tests while developing", and preserves the single-paragraph coordinator note invariant against local mode.
   - Evidence-only Git actions (join, plan, plan review, comparison) retain "not a manual product suite".
   - Comparison actions and response-mode ballot actions (comparison ballot and consensus ballot) assert "do not run the implementations' test files or suites, even if no results are recorded", "Judge them by reading the code and tests", allowance to "write and run small checks of your own", "same check against every implementation", "test runner", and "Report missing results as missing, not as a pass"; assert absence of "run additional tests only to investigate a finding" and "pnpm".

2. `test/orderScaffold.test.ts`:
   - Comparison scaffold test asserts "`repro`" is described as a small check the reviewer wrote (including the same check against every implementation, using the test runner) and not a run of the implementation's test files or suites, and asserts absence of "for your own focused run".
   - Build-discipline test asserts `BUILD_DISCIPLINE_NOTE` (and every `STEP_DEFINITIONS` task) does not contain "run every required check", asserts it specifies running each added or changed test file in full rather than the full suite, and asserts it names no pnpm commands.

3. `test/verify-config.test.ts` (inside the existing shipped examples describe block so `pnpm check:docs` runs it too):
   - Updated alignment test checks both `AGENTS.md` and `templates/product/AGENTS.protocol.md` for:
     - evidence exemption ("not a manual product suite") preserved;
     - absence of "Run `pnpm check:fast` before commits", "run every required check" (accounting for line wraps), and "run additional tests only to investigate";
     - presence of the whole-file implementation/revision rule, prohibition on running the full suite even when hooks run no checks, statement that workspace config decides hook checks and lists may be empty, explicit manual-mode boundary (no final coordinator check), comparison/ballot prohibition on running implementations' test files or suites even when no results are recorded, allowance for reviewer-written small checks (including the same check against every implementation using the test runner), and reporting missing results as missing rather than as a pass;
     - `AGENTS.md` specifically no longer promises that verify.precommit is pnpm check:fast;
     - `templates/product/AGENTS.protocol.md` specifically contains no pnpm command names.

Verification commands to run during implementation:
- Run each modified test file in full:
  `pnpm vitest run --config vitest.config.ts test/action.test.ts test/orderScaffold.test.ts test/verify-config.test.ts`
- Run the repository docs/language verification script (which also runs the unmodified language suite across rendered actions and prose files):
  `pnpm check:docs`
- Note: installed hooks run whatever the workspace configures on commit/push, and the coordinator owns any configured final checks at the approved pin. Do not run the full suite (`pnpm check` or `pnpm check:fast`) manually if hooks are empty or already own precommit checks.

## Alternatives Rejected

- **Keeping finalization grouped with implementation and revision in `src/action.ts`**: Rejected because finalization only deletes current-issue coordination files and publishes finalization evidence. Keeping them together would tell a finalizing agent to re-run the issue's test files and refer to checks running "before finalizing" during finalization itself. Splitting finalization into its own branch aligns `verificationSection` with `coordinatorVerificationNote`, which already distinguishes implementation and revision from finalization.
- **Editing operator documentation or evidence parser diagnostics (repo-map, coord-driver, evidence validation errors, or the opt-in product starter template)**: Rejected to keep the change strictly within the agent-facing instruction surfaces named by issue #329. The opt-in product starter already defers to workspace config without contradicting the new rules, evidence parser messages only enforce citation syntax, and operator docs are outside the automated-action prompts.
- **Creating a new test file for the new wording rules**: Rejected because `test/action.test.ts`, `test/orderScaffold.test.ts`, and `test/verify-config.test.ts` already own these exact surfaces and are wired directly into `pnpm check:docs`.
- **Enforcing test-run limits in hooks, git guards, or coordinator config**: Rejected because issue #329 explicitly restricts this change to wording without altering hooks, workspace configuration, or coordinator-run checks.

## Risks and Mitigations

- **Existing test failures in `test/verify-config.test.ts` and `pnpm check:docs`**: `test/verify-config.test.ts` currently asserts the old phrases "hook owns (that|its) mandatory check" and "investigate (a finding|findings)" on both `AGENTS.md` and `templates/product/AGENTS.protocol.md`. Mitigation: update those assertions in `test/verify-config.test.ts` alongside the prose changes and keep the existing test suite names matched by `pnpm check:docs`.
- **Banned internal vocabulary in rendered actions or prose**: The agent-facing language checks reject internal step IDs, gate/phase terms, "this/every step", "final cleanup step", and evidence IDs, and the language test reads `AGENTS.md` from committed HEAD rather than the working tree. Mitigation: audit all new prose against the banned term list before committing, run `pnpm check:docs` before committing (checking rendered actions and `templates/product/AGENTS.protocol.md`), and re-run `pnpm check:docs` after committing so the committed `AGENTS.md` is verified too.
- **Breaking coordinator-mode action comparison invariant**: `test/action.test.ts` verifies that stripping the single-line coordinator verification paragraph yields the exact local-mode rendered action. Mitigation: keep the updated coordinator note in `coordinatorVerificationNote` as one paragraph without internal newlines.
- **Over-broad wording for manual mode, zero-check products, or test-focused issues**: Blanket phrasing could mislead agents in owner-driven manual mode, imply final checks always exist, name pnpm in product-agnostic templates, or block test-focused issues whose plan requires wider runs. Mitigation: explicitly scope the limits to automated issue actions (noting manual work has no final coordinator check), say "any configured final checks", omit pnpm from `src/action.ts`, `src/orderScaffold.ts`, `src/steps.ts`, and `templates/product/AGENTS.protocol.md`, and explicitly permit wider runs named in the approved plan.

## Conclusion

This plan updates the five agent-facing instruction sources (`src/action.ts`, `src/orderScaffold.ts`, `src/steps.ts`, `templates/product/AGENTS.protocol.md`, and `AGENTS.md`) and their three corresponding unit test suites (`test/action.test.ts`, `test/orderScaffold.test.ts`, and `test/verify-config.test.ts`) with no new files and no behavioral changes to hooks, workspace configuration, or coordinator checks. After the change, automated implementation and revision actions require running each added or changed test file in full (plus any wider run named in the approved plan) without running the full suite even when hooks are empty, comparison and ballot actions prohibit rerunning implementations' test files or suites while permitting reviewer-written small checks (including via the test runner) and reporting missing results as missing, no agent instruction says to "run every required check", `AGENTS.md` no longer promises that verify.precommit runs pnpm check:fast, and other evidence-only actions keep their current instructions.
