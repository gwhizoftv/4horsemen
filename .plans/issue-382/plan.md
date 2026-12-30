# Issue 382 — Test iteration guidance and automated protocol delivery

## Exact File List to be changed or deleted

Change only these four files. Delete none. Use this exact paragraph in all three instruction sources below.

> Use the minimum number of loops, iterations, retries and simulated events necessary to verify the behavior under test. Justify higher counts with a specific failure mode or explicit stress-testing requirement. When modifying an existing test, reassess whether its iteration counts are still necessary.

- `AGENTS.md` — In Automated and manual modes, end the shared list with “no-main, no-peer, and no-force rules apply in both modes.” Keep identity, commit-prefix, verification, hook and branch ownership requirements. Insert the paragraph immediately after “Preserve realistic integration coverage.” before Plans and reviews. In Plans and reviews replace the entire paragraph starting “Do not clear” with “For automated actions, read the `protocol.md` that coord publishes beside `action.md`.” Preserve the precedence of the action’s response format.
- `templates/product/AGENTS.protocol.md` — Insert the same paragraph immediately after the fixture paragraph under Implementation discipline.
- `src/steps.ts` — Append the paragraph once after the fixture guidance in `BUILD_DISCIPLINE_NOTE`, with blank lines separating it from the fixture text and the following `PRESERVATION_NOTE`. Keep all step assignments unchanged.
- `test/agentLanguage.test.ts` — Extend the existing guidance assertions as described below.

## Exact file list to be created

None. Each instruction source and the regression test already exist.

## Reuse and Scope

Reuse the “protects working architecture in design, review and build instructions” test and its single `renderEveryStep(fixture())` result. This already exercises `buildOrder` and `renderAction` for the step definitions and returns a `Map<WorkflowStepId, string>`. Use its existing `renderAgentsProtocolBlock(repoRoot)` result and the owner text read with `readFileSync` and isolated by `removeManagedBlock` with `AGENTS_PROTOCOL_MARKERS`. No new fixtures, dependencies, runtime logic, Git index flag changes or edits to historical setup instructions are needed.

## Tests

Extend that one test in `test/agentLanguage.test.ts`. Keep the preservation checks. Define the expected iteration paragraph independently of the production constant. Parameterize the local `occurrences` helper by expected text, retaining whitespace normalization. For each of the owner instructions, rendered protocol and rendered actions for `R2.plan`, `R3.plan-revise`, `R4.implement`, `R6.revise` and `R6.final-fix`, assert separately that the full fixture paragraph and the full iteration paragraph each occur exactly once. Add final-fix to the existing fixture loop. Keep source labels and fail on missing renders.

Check the owner text for absence of the literal `skip-worktree` and the normalized sibling protocol sentence above. The baseline contains both obsolete mentions and lacks the new sentence and iteration guidance. Verify paragraph placement in review.

During implementation run the complete affected file with `pnpm exec vitest run --config vitest.config.ts test/agentLanguage.test.ts` and report the result.

## Alternatives Rejected

A fixed cap of 50 could prevent a test from reaching a retry boundary or reproducing a scale-dependent failure. Changing existing loop counts or timeouts would exceed the issue scope. Editing individual tasks would duplicate the shared note.

## Risks and Mitigations

A combined substring count could miss a duplicate isolated paragraph. Independent counts catch that case while whitespace normalization tolerates Markdown wrapping. Keeping the explicit reassessment sentence covers inherited counts when an existing test starts exercising a costlier path.

## Conclusion

Both work modes receive the same iteration guidance. Automated agents can locate the published protocol beside their action, and all five existing build-discipline actions inherit the wording through one shared edit.
