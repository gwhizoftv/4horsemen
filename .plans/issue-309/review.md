# Plan Review — Issue 309

Reviewed bound plans:
- Claude: `69afaec4acf6693517f5b0541c0b1ffafce8b930` (`.plans/issue-309/plan.md`)
- Codex: `1c3a0f493a6f514d734af26fbcea2297037774a7` (`.plans/issue-309/plan.md`)
- Antigravity: `11bb818bb8a1805a729e19293567ed57364aec9f` (`.plans/issue-309/plan.md`)

## Findings

### Claude (`69afaec4acf6693517f5b0541c0b1ffafce8b930`)

1. **`### Validation rules` item 1 (using `stripSections` on `Comparison` and `Findings` to extract the table and `### Evidence`)**
   - **Rule**: Any comparison document accepted by the existing `markdownSection(raw, ["Comparison", "Findings"])` heading rule (including depth-1 `# Comparison` or a sibling `## Evidence`) must have its rubric table and evidence bullets extracted reliably.
   - **Concrete failure**: `stripSections` in `src/evidence.ts:155` checks `skippedDepth > 1 && depth > skippedDepth` and intentionally ends a depth-1 section at the very next heading (`src/evidence.ts:127-129`). When a reviewer writes `# Comparison` (explicitly accepted by `markdownSection` and used by existing fixtures at `test/evidence.test.ts:776` and `test/integration.test.ts:426`) followed by `### Evidence`, `stripSections(raw, ["Comparison", "Findings"])` terminates `# Comparison` at `### Evidence`, moves every evidence bullet into `kept` instead of `removed`, and falsely rejects a valid comparison for missing every evidence entry. A sibling `## Evidence` heading after `## Comparison` is dropped the same way.
   - **Smallest correction**: Parse outside fenced code blocks across the document (or slice from the matched heading without `stripSections`'s depth-1 cutoff) while keeping `markdownSection` for the heading check.

2. **`### Artifact format` and `### Validation rules` item 5 (no `Max` or `Range` column/validation for incomplete assessments)**
   - **Rule**: Issue #309 requires incomplete assessments to display earned points, unknown weight, and the resulting possible score range (e.g., `67.5–82.5`), and Acceptance Criterion 1 requires verifying unknowns and arithmetic.
   - **Concrete failure**: Although `### Action text` asks reviewers to "show incomplete work as a range from Earned to Earned plus Unknown", the table schema in `### Artifact format` has only `Earned` and `Unknown` columns and Rule 5 checks only those two numbers. A comparison that omits the possible range entirely—or prints an incorrect upper bound in prose—passes validation, and the side-by-side table does not show the interval.
   - **Smallest correction**: Add a `Max` (or `Range`) column validated against `Earned + Unknown` (or require an explicit `Earned–Max` interval in the score cell when `Unknown > 0`).

3. **`### Validation rules` items 6–7 (non-blank-only `detail` check and duplicate-line requirement for `0` plus `Critical failure = yes`)**
   - **Rule**: Material deductions and critical failures must cite concrete evidence (such as file and line, unmet requirement, reproduction, or recorded verification result), while counting each defect once.
   - **Concrete failure**: First, Rule 6 checks only that `detail` is non-blank, so a vacuous bullet such as `- claude, Test quality, observed: weak tests` passes with no concrete evidence reference. Second, Rule 7 requires separate `observed` lines for every rating of `0` and for `Critical failure = yes`, so a candidate rated `0` on Functional correctness because of a demonstrated critical defect cannot be documented once without being rejected unless the reviewer duplicates the defect into two separate bullets.
   - **Smallest correction**: Require at least one concrete reference in `detail` (file:line, verification result, requirement/issue tag, or reproduction), and allow an `observed` critical-failure entry (or criterion-tagged critical note) to satisfy the corresponding criterion's `0`-rating evidence requirement.

4. **`## Tests` item 4 (integration fixture uses all-4s / `Earned 100` instead of exercising the three acceptance scenarios end to end)**
   - **Rule**: Acceptance Criterion 2 requires demonstrating a complete assessment, a partially observed candidate, and a higher-scoring candidate with a critical defect while preserving ballot privacy, review feedback, and existing approval gates.
   - **Concrete failure**: Exercising the three scenarios only in unit tests while giving every candidate all 4s (`Earned 100`) in `test/integration.test.ts` never tests a critical-defect override or partially observed candidate across `R5.compare` -> `R5.compare-ballot` -> `R6.revise` feedback materialization and `R6.ballot` approval.
   - **Smallest correction**: In `test/integration.test.ts`, assign the three active candidates (`claude`, `codex`, `cursor`) one complete assessment, one partially observed assessment, and one higher-scoring candidate with a critical failure, and cast `R5.compare-ballot` votes explaining the departure.

- **Scope, reuse, new files, tests, preservation**: Stays tightly within Issue #309, creates no new files, preserves `src/runLoop.ts`, `src/state.ts`, `src/protocol.ts`, ballot privacy, tie resolution, and approval gates, and reuses existing test suites cleanly. Correctly identifies that `1.25` is the minimum score step (making `68` unattainable).

---

### Codex (`1c3a0f493a6f514d734af26fbcea2297037774a7`)

1. **`## Exact File List to be changed or deleted` (`src/runLoop.ts`) and `## Reuse and Scope` ("Bound evidence" — pointing `R5.compare` readers to `paths.issueSnapshot` in `buildOrder`)**
   - **Rule**: Every external runtime path rendered into `action.md` must stay inside the per-issue directories granted to harnesses by `scripts/lib/launcher.sh` and `src/grokSandbox.ts` (the clone, `completes/` drop, agent `responses/`, `inputs/`, and `worktrees/`), never pointing into `<issue-root>/` alongside `cursors.json`, `journal.jsonl`, and `accepted-responses/`.
   - **Concrete failure**: `paths.issueSnapshot` resolves to `<issue-root>/github-issue.json` (`src/paths.ts:310`), which is outside all four `--add-dir` grants (`scripts/lib/launcher.sh:641-689`) and outside Grok's sandbox profile (`src/grokSandbox.ts`). Sandboxed harnesses cannot read `github-issue.json` at that path, and existing `buildOrder` test fixtures (`test/agentLanguage.test.ts:40-67`, `test/runLoop.test.ts:4298`) do not create `github-issue.json` at all. The file map also omits `scripts/lib/launcher.sh`, `src/grokSandbox.ts`, `src/materializedInputs.ts`, and `src/action.ts`.
   - **Smallest correction**: Do not reference `paths.issueSnapshot` in `R5.compare` `buildOrder` (it is outside Issue #309's scope and crosses the harness grant boundary).

2. **`## Reuse and Scope` ("Evidence and judgment" — matching `check <name> exit <code>` against `order.candidateResults`)**
   - **Rule**: Reviewers must be able to cite existing verification results in both local and coordinator verification modes, and to cite focused checks run during `R5.compare` to investigate a finding.
   - **Concrete failure**: `order.candidateResults` (`src/runLoop.ts:1035-1040`) is populated only in coordinator verification mode (`src/runLoop.ts:3093`) and only for accepted (passing, exit-0) `R4.implement` pins. In local verification mode (the default and the mode used by `test/integration.test.ts`), `order.candidateResults` is `undefined`, so every `check <name> exit <code>` citation is rejected. Even in coordinator mode, any failing focused check (`exit 1`) run by a reviewer to investigate a finding has no entry in `candidateResults` and is falsely rejected.
   - **Smallest correction**: Validate `check <name> exit <code>` syntactically, and cross-check against `order.candidateResults` only when `candidateResults` actually records that `(agent, pin, name)` entry and the cited exit code contradicts it (or restrict strict matching to an explicit `recorded-check` form).

3. **`## Reuse and Scope` ("One readable contract" — reusing `stripSections` to extract the table and notes under `Comparison` / `Findings`)**
   - **Rule**: Comparisons using any heading accepted by `markdownSection(raw, ["Comparison", "Findings"])` (including depth-1 `# Comparison` with subheadings) must have their table and evidence notes parsed reliably.
   - **Concrete failure**: `stripSections` (`src/evidence.ts:155`) ends a depth-1 section at the very next heading (`skippedDepth > 1 && depth > skippedDepth`). A comparison headed `# Comparison` with a nested `## Evidence` or `### Notes` subheading loses all notes below that subheading into `kept` and is falsely rejected for missing required evidence notes.
   - **Smallest correction**: Parse non-fenced Markdown across the document (or slice from the matched heading without depth-1 truncation) while retaining `markdownSection` for the heading check.

4. **`## Reuse and Scope` ("Bound evidence" — appending `selectedPlanInputs(cursors)` to `deriveBoundInputsBase` for `R5.compare` while keeping the existing SHA citation check)**
   - **Rule**: Bound-input changes must not mislabel non-implementation inputs in diagnostics or expand `R5.compare` beyond what Issue #309 requires.
   - **Concrete failure**: `src/evidence.ts:374` iterates over every `order.inputs` entry and reports `"comparison does not cite implementation pin ${input.commitSha}"`. Appending `selected-plan` to `R5.compare` causes a missing plan SHA to be misreported as a missing implementation pin unless the diagnostic branches on `input.kind`, and forces `R5.compare` changes into `src/runLoop.ts` that Issue #309 does not request.
   - **Smallest correction**: Leave `src/runLoop.ts` unchanged for `R5.compare` (removing the unnecessary `selectedPlanInputs` / `scopeInputsFor` / `paths.issueSnapshot` expansion), or if kept, branch the missing-citation diagnostic by `input.kind`.

- **Scope, reuse, new files, tests, preservation**: Creates no new files and preserves ballot schemas, privacy, tie-breaking, and approval gates, with strong table arithmetic (`Earned`, `Unknown`, `Max`), single-note critical-letter linking, and integration-test coverage; however, modifying `src/runLoop.ts` to bind plans, amendments, and `paths.issueSnapshot` exceeds Issue #309's scope and introduces the grant-boundary and `candidateResults` failures above.

---

### Antigravity (`11bb818bb8a1805a729e19293567ed57364aec9f`)

1. **`## Tests` item 1 (fixture expecting `68 earned, 15 unknown, range 68–83`)**
   - **Rule**: Because all six pilot weights (`35, 20, 15, 15, 10, 5`) are multiples of 5 and ratings are integers `0`–`4`, every criterion contribution `weight * rating / 4` is a multiple of `1.25`, so every valid earned total is a multiple of `1.25`.
   - **Concrete failure**: `68` is not divisible by `1.25` (`68 / 1.25 = 54.4`), so no valid set of ratings with `15` unknown weight can ever total `68` earned points. Following the test plan literally will fail exact quarter-point validation on its own positive fixture.
   - **Smallest correction**: Use an attainable partial score in both tests and docs (such as `3, 4, 3, unknown, 2, 4` -> `67.5 earned, 15 unknown, range 67.5–82.5` or `3, 4, 3, unknown, 4, 4` -> `72.5 earned, 15 unknown, range 72.5–87.5`) and note in `docs/coord-driver.md` that totals move in `1.25`-point increments.

2. **`## Exact file list to be created` item 7 (single concrete reference in the `Evidence` cell does not distinguish `observed` vs `inferred` or prevent a passing `exit 0` check from masking a `0` rating / critical defect)**
   - **Rule**: Issue #309 requires distinguishing observed failures from inferred risks, backing material deductions (`0`–`2`) with concrete evidence, and demonstrating critical failures and `0` ratings with observed failure evidence rather than merely an unrelated passing check.
   - **Concrete failure**: Checking only that at least one concrete reference appears anywhere in the row's `Evidence` cell lets a candidate with `Functional correctness = 0`, `Critical failure: yes: breaks lookup`, and `Evidence: check:fast exit 0` pass validation without citing any failure evidence or distinguishing observed failures from inferred risks; similarly, one file:line citation covers multiple unrelated `<= 2` deductions on the same row.
   - **Smallest correction**: Pair each material deduction (`<= 2`), `unknown`, and critical failure with an explicit criterion-keyed evidence entry carrying an `observed` / `inferred` / `unknown` basis (requiring `observed` with concrete failure evidence for `0` and critical failures), rather than relying on a single unkeyed `Evidence` cell.

3. **`## Exact file list to be created` (`src/comparisonRubric.ts`) and `## Exact File List to be changed or deleted` (`docs/repo-map.md`, `src/steps.ts`)**
   - **Rule**: Keep the change minimal and avoid adding a new module when an existing module already owns the boundary and has no circular dependency with its only other consumer.
   - **Concrete failure**: Creating `src/comparisonRubric.ts` adds a new file (and a `docs/repo-map.md` touch) even though `src/orderScaffold.ts` already imports directly from `src/evidence.ts`, so keeping the rubric criteria and `checkComparison` inside `src/evidence.ts` avoids unnecessary file proliferation while keeping a single source of truth.
   - **Smallest correction**: Place the rubric constants and comparison validator directly in `src/evidence.ts` (avoiding `src/comparisonRubric.ts` and `docs/repo-map.md`).

- **Scope, reuse, new files, tests, preservation**: Stays within Issue #309, avoids touching `src/runLoop.ts`, `src/state.ts`, `src/protocol.ts`, or ballot schemas, parses outside fenced code blocks without `stripSections`'s depth-1 bug, enforces the incomplete score range in the table, and tests all three acceptance scenarios in `test/integration.test.ts`; the unattainable `68` fixture, unkeyed `Evidence` cell weakness, and unnecessary new module should be corrected before implementation.

## Conclusion

All three plans preserve one-vote-per-reviewer selection, tie-breaking, ballot privacy, approval gates, and historical evidence readability, and all three have concrete defects that should be fixed in plan revision before implementation:

- **Claude (`69afaec4acf6693517f5b0541c0b1ffafce8b930`)** has the smallest, cleanest file footprint (7 existing files, no new module, no `src/runLoop.ts` churn) and correctly catches the `1.25` score increment, but must fix the `stripSections` depth-1 heading truncation bug, add a validated `Max`/`Range` column for incomplete assessments, enforce concrete evidence references without forcing duplicate bullets for `0` + critical failure, and exercise all three acceptance scenarios in `test/integration.test.ts`.
- **Codex (`1c3a0f493a6f514d734af26fbcea2297037774a7`)** has strong table arithmetic (`Earned`, `Unknown`, `Max`), single-note critical-letter linking, and integration test design, but overreaches into `src/runLoop.ts` with a `paths.issueSnapshot` grant-boundary failure, breaks local-mode and reviewer-run `check` citations via strict `candidateResults` matching, and shares the `stripSections` depth-1 bug.
- **Antigravity (`11bb818bb8a1805a729e19293567ed57364aec9f`)** avoids `src/runLoop.ts` churn and `stripSections` truncation and exercises all three scenarios end to end, but must replace the unattainable `68` fixture with an attainable multiple of `1.25`, strengthen evidence keying (`observed` vs `inferred` per material deduction / critical failure), and drop the unnecessary new `src/comparisonRubric.ts` module.
