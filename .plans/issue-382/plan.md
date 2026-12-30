# Implementation Plan — Issue #382

Add test-iteration discipline guidance to owner instructions, the agent protocol template, and build-action prompts, remove the two obsolete `skip-worktree` references from `AGENTS.md` in favor of sibling `protocol.md` delivery, and extend `test/agentLanguage.test.ts` to cover the new rules and `R6.final-fix`.

## Exact File List to be changed or deleted

Changed files (no files deleted):

1. `AGENTS.md`
   - Under `## Automated and manual modes` (lines 25–26): remove `skip-worktree` from the shared-rules sentence while preserving identity, commit-prefix, verification, hook, no-main, no-peer, and no-force rules:
     > Identity, commit-prefix, verification, hook, no-main, no-peer,
     > and no-force rules apply in both modes.
   - Under `## Automated and manual modes` (immediately after the existing fixture paragraph on lines 28–30): insert the exact test-iteration guidance paragraph while leaving the existing fixture and realistic integration coverage paragraph intact:
     > Use the minimum number of loops, iterations, retries and simulated
     > events necessary to verify the behavior under test. Justify higher
     > counts with a specific failure mode or explicit stress-testing
     > requirement. When modifying an existing test, reassess whether its
     > iteration counts are still necessary.
   - Under `## Plans and reviews` (lines 41–44): replace the obsolete paragraph about `skip-worktree`, the hidden clone-local protocol block, and index flags with:
     > For automated actions, read the `protocol.md` that coord publishes beside `action.md`.
     Keep the preceding paragraph (lines 34–39), including the rule that `action.md` controls the response format (`If this file and \`action.md\` disagree on format, \`action.md\` wins.`).

2. `templates/product/AGENTS.protocol.md`
   - Under `## Implementation discipline` (immediately after the existing fixture paragraph on lines 208–210): insert the exact same test-iteration guidance paragraph while leaving the existing fixture and realistic integration coverage paragraph intact:
     > Use the minimum number of loops, iterations, retries and simulated
     > events necessary to verify the behavior under test. Justify higher
     > counts with a specific failure mode or explicit stress-testing
     > requirement. When modifying an existing test, reassess whether its
     > iteration counts are still necessary.

3. `src/steps.ts`
   - In `BUILD_DISCIPLINE_NOTE` (lines 62–70): append the exact same test-iteration guidance immediately after `"Preserve realistic integration coverage."` (separated by a space, before `"\n\n" + PRESERVATION_NOTE`):
     ```ts
       "Preserve realistic integration coverage. " +
       "Use the minimum number of loops, iterations, retries and simulated events necessary to verify the behavior under test. " +
       "Justify higher counts with a specific failure mode or explicit stress-testing requirement. " +
       "When modifying an existing test, reassess whether its iteration counts are still necessary.\n\n" +
       PRESERVATION_NOTE;
     ```
   - Leave `STEP_DEFINITIONS` unchanged so the existing 5 step assignments (`R2.plan`, `R3.plan-revise`, `R4.implement`, `R6.revise`, `R6.final-fix`) automatically carry the updated `BUILD_DISCIPLINE_NOTE`.

4. `test/agentLanguage.test.ts`
   - Extend the existing `"protects working architecture in design, review and build instructions"` test (lines 238–261) to:
     - Include `"R6.final-fix"` alongside `"R2.plan"`, `"R3.plan-revise"`, `"R4.implement"`, and `"R6.revise"` for both `PRESERVATION_NOTE` and the build-action guidance checks.
     - Generalize the existing whitespace-normalized `occurrences` helper to accept `(text: string, phrase: string)` and assert that:
       - the existing fixture guidance appears exactly once,
       - the new test-iteration guidance appears exactly once, and
       - the combined `<fixture guidance> <iteration guidance>` sequence appears exactly once (confirming immediate adjacency)
       in `ownerGuidance` (tracked `AGENTS.md`), `protocol` (`renderAgentsProtocolBlock(repoRoot)`), and each of the 5 rendered build actions (`R2.plan`, `R3.plan-revise`, `R4.implement`, `R6.revise`, `R6.final-fix`).
     - Assert on `ownerGuidance` that `AGENTS.md`:
       - no longer mentions `skip-worktree` (case-insensitive) or `clone-local protocol`,
       - instructs automated agents to read the sibling protocol (`For automated actions, read the \`protocol.md\` that coord publishes beside \`action.md\`.`),
       - retains the shared mode rules (`Identity, commit-prefix, verification, hook, no-main, no-peer, and no-force rules apply in both modes.`) and the format precedence rule (`If this file and \`action.md\` disagree on format, \`action.md\` wins.`).

## Exact file list to be created

None. No new source, template, documentation, or test files are needed.

## Reuse and Scope

- **Reused production code and assignments:**
  - `BUILD_DISCIPLINE_NOTE`, `PRESERVATION_NOTE`, and `STEP_DEFINITIONS` in `src/steps.ts`. `STEP_DEFINITIONS` already attaches `BUILD_DISCIPLINE_NOTE` to `R2.plan`, `R3.plan-revise`, `R4.implement`, `R6.revise`, and `R6.final-fix`, so updating `BUILD_DISCIPLINE_NOTE` once propagates to all 5 actions with no runtime logic changes.
  - `renderAgentsProtocolBlock` in `src/agentsProtocol.ts` (untouched) already reads `templates/product/AGENTS.protocol.md` directly.
- **Reused tests and fixtures:**
  - Existing `fixture()`, `renderEveryStep()`, `renderAgentsProtocolBlock(repoRoot)`, `removeManagedBlock()`, `AGENTS_PROTOCOL_MARKERS`, `PRESERVATION_NOTE`, and the `"protects working architecture in design, review and build instructions"` test block in `test/agentLanguage.test.ts`.
  - Existing agent-language violation tests in `test/agentLanguage.test.ts` (`keeps internal vocabulary out of every generated action type`, `keeps internal vocabulary out of every agent-facing prose file`, `keeps internal vocabulary out of the installed agent guidance`) automatically validate that the added text introduces no banned terms.
  - No new fixtures, Git repositories, remotes, or agent clones are created.
- **Strict scope boundaries:**
  - No new files, no repository-wide test rewrites, no universal iteration cap, no timeout changes, no Git index changes, and no coordinator runtime behavior changes.
  - Historical `skip-worktree` migration notes in `docs/setup-workspace.md` (and `docs/analytics.md`) remain untouched.

## Tests

Extend `test/agentLanguage.test.ts` in the existing `"protects working architecture in design, review and build instructions"` test (no new test file):

1. **Test-iteration guidance presence and adjacency (fails before change, passes after):**
   - Normalize whitespace (`text.replace(/\s+/g, " ")`) and verify `occurrences(target, iterationGuidance) === 1`, `occurrences(target, guidance) === 1`, and `occurrences(target, `${guidance} ${iterationGuidance}`) === 1` for:
     - `ownerGuidance` (`AGENTS.md` with any managed block stripped),
     - `protocol` (`renderAgentsProtocolBlock(repoRoot)`),
     - each rendered action for `R2.plan`, `R3.plan-revise`, `R4.implement`, `R6.revise`, and `R6.final-fix`.
2. **`R6.final-fix` coverage in existing preservation check (already passes and prevents regressions):**
   - Add `"R6.final-fix"` to the `PRESERVATION_NOTE` check list in the same test.
3. **Obsolete `skip-worktree` removal and sibling `protocol.md` reference in `AGENTS.md` (fails before change, passes after):**
   - Verify `ownerGuidance.toLowerCase()` does not contain `"skip-worktree"` and `ownerGuidance` does not contain `"clone-local protocol"`.
   - Verify whitespace-normalized `ownerGuidance` contains:
     - `"For automated actions, read the \`protocol.md\` that coord publishes beside \`action.md\`."`
     - `"Identity, commit-prefix, verification, hook, no-main, no-peer, and no-force rules apply in both modes."`
     - `"If this file and \`action.md\` disagree on format, \`action.md\` wins."`
4. **Agent-facing vocabulary checks (existing cases in `test/agentLanguage.test.ts`):**
   - Confirm no banned terms from `AGENT_FACING_BANNED_TERMS` appear in the edited `AGENTS.md`, `templates/product/AGENTS.protocol.md`, or any of the 16 rendered actions.

Run command for implementation verification:

```sh
pnpm exec vitest run --config vitest.config.ts test/agentLanguage.test.ts
```

## Alternatives Rejected

- **Creating a separate constant (e.g., `TEST_ITERATION_NOTE`) and appending it to individual `STEP_DEFINITIONS` entries:** Rejected because `BUILD_DISCIPLINE_NOTE` already owns the exact 5 build/planning/revision actions (`R2.plan`, `R3.plan-revise`, `R4.implement`, `R6.revise`, `R6.final-fix`) and is already verified as a single unit in `test/orderScaffold.test.ts`.
- **Adding a hard numeric iteration cap (e.g., 50) or adjusting Vitest timeouts:** Rejected because issue #382 explicitly prohibits fixed iteration caps and timeout changes so justified boundary and stress tests remain allowed.
- **Updating `docs/setup-workspace.md` or `templates/product/AGENTS.md`:** Rejected because `docs/setup-workspace.md` retains intentional historical migration instructions for older clones, and `templates/product/AGENTS.md` already points to sibling `protocol.md` without mentioning `skip-worktree`.
- **Adding a new test file for these assertions:** Rejected because `test/agentLanguage.test.ts` already renders all 16 actions and tests the exact fixture-guidance wording across `AGENTS.md`, `templates/product/AGENTS.protocol.md`, and rendered actions.

## Risks and Mitigations

- **Risk: Accidental agent-facing banned vocabulary in new prose.**
  - *Mitigation:* Checked all added sentences against `AGENT_FACING_BANNED_TERMS` in `src/agentLanguage.ts`; running `test/agentLanguage.test.ts` enforces `findAgentLanguageViolations` on `AGENTS.md`, `templates/product/AGENTS.protocol.md`, and every rendered action.
- **Risk: Accidentally removing required shared rules or format-precedence rules while editing `AGENTS.md`, or missing one of the two `skip-worktree` occurrences.**
  - *Mitigation:* Restrict edits in `AGENTS.md` to the two exact locations (lines 25–26 and lines 41–44) plus inserting the test-iteration paragraph after lines 28–30, and assert both the removal of `skip-worktree` and the preservation of the shared rules and `action.md` format-precedence rule in `test/agentLanguage.test.ts`.
- **Risk: Line-wrapping differences causing brittle assertions across markdown and TypeScript string literals.**
  - *Mitigation:* Reuse whitespace normalization (`text.replace(/\s+/g, " ")`) in `test/agentLanguage.test.ts` so line wrapping in markdown files and single-space joins in `BUILD_DISCIPLINE_NOTE` match identically while still checking exact wording and adjacency.
- **Risk: Breaking existing assertions in other tests referencing `BUILD_DISCIPLINE_NOTE` or `templates/product/AGENTS.protocol.md`.**
  - *Mitigation:* Checked all references across `test/`; `test/orderScaffold.test.ts` checks only the 5 step IDs carrying `BUILD_DISCIPLINE_NOTE` and absence of `"every required check"`, and `test/action.test.ts` asserts equality with `templates/product/AGENTS.protocol.md` and absence of `"skip-worktree"`. None conflict with these edits.

## Conclusion

This plan updates the exact four files specified by issue #382 (`AGENTS.md`, `templates/product/AGENTS.protocol.md`, `src/steps.ts`, and `test/agentLanguage.test.ts`) with no new files and no runtime behavior changes. It removes both obsolete `skip-worktree` references from `AGENTS.md`, aligns automated protocol guidance with sibling `protocol.md` delivery, adds the exact test-iteration discipline wording immediately after the existing fixture guidance across all required surfaces, and extends `test/agentLanguage.test.ts` to cover the new rules and `R6.final-fix`.

## Review Dispositions

Revised from selected plan `215b5c36998fdc644f3f9b7e094f8aa4b4483f70` with bound ballots at `c7ba91174f4cdb369e79ec2dcb348b24889d5eb4`.

- **Bound required changes (`c7ba91174f4cdb369e79ec2dcb348b24889d5eb4`):** None (`requiredChanges: []` on both the codex and antigravity ballots).
- **Review from codex (`d0154616ab67dc0821a776d221a5caa4eeaefe45`):** Reported no findings against this plan (`215b5c36998fdc644f3f9b7e094f8aa4b4483f70`) and approved it. Disposition: **no changes required**; verified that all four files, exact wording, adjacency/occurrence assertions, `R6.final-fix` coverage, and the test command remain intact.
- **Review from antigravity (`807d90d9a9e23b33b2495759fa06cfd809294c23`):** Contained no findings against this plan (both non-blocking findings targeted the peer codex plan). Disposition: **already satisfied** — whitespace-normalized adjacency checks alongside independent occurrence counts, `R6.final-fix` inclusion in both loops, and `AGENTS.md` shared-rule and format-precedence retention assertions are already specified in `## Exact File List to be changed or deleted` and `## Tests`.

