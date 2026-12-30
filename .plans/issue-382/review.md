# Plan Review — Issue #382

Reviewed bound plans:
- codex: `d855e709e567d022352ddeb7aebd019815e5133c` (`.plans/issue-382/plan.md`)
- antigravity: `215b5c36998fdc644f3f9b7e094f8aa4b4483f70` (`.plans/issue-382/plan.md`)

## Findings

### Codex plan (`d855e709e567d022352ddeb7aebd019815e5133c`)

1. **Minor (non-blocking) — Placement check deferred to manual review**
   - **Plan claim / section:** `## Tests` — asserts the fixture paragraph and the new iteration paragraph only as independent occurrence counts (`occurrences` checked separately for each) and states "Verify paragraph placement in review."
   - **Rule that must hold:** Issue #382 requires the test-iteration guidance to appear immediately after the existing fixture paragraph in `AGENTS.md`, `templates/product/AGENTS.protocol.md`, and `BUILD_DISCIPLINE_NOTE`, and the regression test in `test/agentLanguage.test.ts` should guard against placement regressions as well as missing or duplicated text.
   - **Concrete failure if followed as written:** If an edit places the iteration paragraph before the fixture paragraph or in another section of `AGENTS.md` or `templates/product/AGENTS.protocol.md`, both independent occurrence checks still pass (`1` each) even though the required adjacency is broken.
   - **Smallest correction:** Keep both independent occurrence checks (which catch duplicate isolated paragraphs) and also assert that the whitespace-normalized combined sequence `<fixture guidance> <iteration guidance>` occurs once in each target (`AGENTS.md`, rendered protocol, and all five build actions).

2. **Minor (non-blocking) — `R6.final-fix` omitted from existing `PRESERVATION_NOTE` loop and `AGENTS.md` retention assertions**
   - **Plan claim / section:** `## Tests` — adds `R6.final-fix` only to the fixture/iteration guidance loop ("Keep the preservation checks... Add final-fix to the existing fixture loop") and checks `AGENTS.md` only for absence of literal `skip-worktree` and presence of the sibling-protocol sentence.
   - **Rule that must hold:** `AGENTS.md` must remove both obsolete `skip-worktree` references while preserving the shared mode rules and the rule that `action.md` controls response format, and `R6.final-fix` already carries `BUILD_DISCIPLINE_NOTE` (which includes `PRESERVATION_NOTE`).
   - **Concrete failure if followed as written:** A mis-edit in `AGENTS.md` that deletes the `action.md` format-precedence sentence or drops one of the shared mode rules (or leaves behind the stale `clone-local protocol` wording without the literal token `skip-worktree`) would not be caught by the test assertions, and a future regression dropping `PRESERVATION_NOTE` from `R6.final-fix` would go undetected in the preservation loop.
   - **Smallest correction:** Include `R6.final-fix` in the existing `PRESERVATION_NOTE` step loop in `test/agentLanguage.test.ts` and assert on `ownerGuidance` that the shared mode rules and format-precedence sentence remain intact (and `clone-local protocol` is absent).

### Scope, reuse, and mechanism preservation assessment (`d855e709e567d022352ddeb7aebd019815e5133c`)

- **Stays within the issue:** Yes. Modifies only the four files specified by issue #382 (`AGENTS.md`, `templates/product/AGENTS.protocol.md`, `src/steps.ts`, `test/agentLanguage.test.ts`), deletes no files, keeps `docs/setup-workspace.md` intact, and avoids fixed iteration caps, timeout changes, or runtime changes.
- **Reuses existing code and test support:** Yes. Updates `BUILD_DISCIPLINE_NOTE` once to inherit existing `STEP_DEFINITIONS` assignments (`R2.plan`, `R3.plan-revise`, `R4.implement`, `R6.revise`, `R6.final-fix`) and reuses `fixture()`, `renderEveryStep()`, `renderAgentsProtocolBlock()`, `removeManagedBlock()`, and `AGENTS_PROTOCOL_MARKERS` in `test/agentLanguage.test.ts`.
- **Justifies every new file:** Yes — creates no new files.
- **Proposes only focused tests:** Yes — extends a single existing test in `test/agentLanguage.test.ts` and runs only `pnpm exec vitest run --config vitest.config.ts test/agentLanguage.test.ts`.
- **Preserves existing working mechanisms:** Yes — makes no architectural or coordinator-runtime changes.

## Conclusion

No blocking findings on codex's plan (`d855e709e567d022352ddeb7aebd019815e5133c`). Followed as written, it satisfies every acceptance criterion and scope constraint of issue #382 while reusing existing code and test infrastructure. The two minor test-coverage suggestions above (asserting whitespace-normalized adjacency alongside independent counts, and checking `R6.final-fix` in the preservation loop plus `AGENTS.md` rule retention) are straightforward improvements that strengthen regression coverage without adding scope.
