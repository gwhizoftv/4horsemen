## Comparison

Bound implementation pins reviewed:

- claude: `9b7c0fb2b1c37c172744829f16b2a321f1f49584`
- antigravity: `4cfd7dcd863c72863f1d8cfcf204bb971d868e54`
- codex: `2e7693d5358a8d04c2b0a76f20dee70f38f119f0`

All three implementations touch only the exact eight approved product files (`docs/coord-driver.md`, `src/evidence.ts`, `src/orderScaffold.ts`, `src/runLoop.ts`, `templates/product/AGENTS.protocol.md`, `test/evidence.test.ts`, `test/integration.test.ts`, `test/orderScaffold.test.ts`), create no new files, preserve ballot schemas, privacy, tie-breaking, approval gates, and historical evidence readability, and bind `selectedPlanInputs` and `amendmentScopeInputs` to `R5.compare` only (leaving `R5.compare-ballot` implementation-only).

### Rubric Summary

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `9b7c0fb2b1c37c172744829f16b2a321f1f49584` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| codex | `2e7693d5358a8d04c2b0a76f20dee70f38f119f0` | 2 | 4 | 3 | 3 | 4 | 4 | 75 | 0 | 75 | none |
| antigravity | `4cfd7dcd863c72863f1d8cfcf204bb971d868e54` | 2 | 4 | 3 | 3 | 3 | 4 | 72.5 | 0 | 72.5 | none |

Checks actually run: static code inspection of all eight changed files in every bound worktree; local verification on `4cfd7dcd863c72863f1d8cfcf204bb971d868e54` during implementation (`pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm check:docs`, `pnpm test:e2e`, and `pnpm test:fast` with `test/doctor.test.ts` re-run individually after one parallel timeout). No test suites were executed inside the read-only `claude` or `codex` worktrees.

### Findings — Claude (`9b7c0fb2b1c37c172744829f16b2a321f1f49584`)

1. **`src/evidence.ts:285`** (`sourceError` file:line check):
   - **Rule**: A file-and-line source must name a valid non-placeholder file path with a positive line number (and non-reversed range), rejecting placeholders such as `<path>:1` and non-path tokens with trailing prose.
   - **Failure**: `isFilled("<path>:1")` returns `true` because `:1` sits outside `>`, and `[^\s:`]+:[1-9]\d*(?:-[1-9]\d*)?(?=$|[\s,;.)])` matches `<path>:1`, `foo:1 trailing prose`, and reversed ranges like `src/a.ts:30-10`, so unfilled placeholders and invalid line ranges pass validation.
   - **Illustrative test**: In `test/evidence.test.ts`, mutate `src/parse.ts:12` to `<path>:1`, `foo:1 anything`, and `src/parse.ts:20-10`, and assert `evaluateEvidence` rejects all three.

2. **`src/evidence.ts:368-371`** (`checkComparison` handling of `rating === "unknown"`):
   - **Rule**: An `unknown` table rating must have only `unknown` evidence notes and reject conflicting `observed` or `risk` notes on the same `(agent, criterion)` pair.
   - **Failure**: When `rating === "unknown"`, line 371 executes `continue` right after checking `kinds.includes("unknown")` without checking `kinds.some((kind) => kind !== "unknown")`. A row rating `Test quality = unknown` with both an `unknown` note and a contradictory `observed` or `risk` note for `Test quality` is accepted.
   - **Illustrative test**: Append `- claude / Test quality / observed: test/a.test.ts:1\n  Finding: Passed locally.` to the valid report where `claude / Test quality` is `unknown` and assert `evaluateEvidence` rejects it.

3. **`src/evidence.ts:261-269` and `src/evidence.ts:340-346`** (`comparisonNotes` extra/unrecognized indented labels):
   - **Rule**: Only `Finding:`, `Resolve:`, and `Repair:` matching the note's `kind` should be accepted; mismatched labels (such as `Resolve:` on an `observed` note or `Repair:` on an `unknown` note) and typo labels (such as `Fix:`) should be rejected rather than silently ignored or concatenated into the previous field.
   - **Failure**: Lines 340–346 check only required labels for each `kind`, so `Resolve:` under an `observed` note and `Repair:` under an `unknown` note pass silently, and an unrecognized label such as `  Fix: ...` under an `observed` note is folded into `Finding` by the `else if (label !== null)` branch at line 266.
   - **Illustrative test**: Add `  Resolve: Run tests.` under an `observed` note and `  Repair: Fix it.` under an `unknown` note, and assert both are rejected.

4. **Strengths and trade-offs**: Cleanest and most balanced implementation (`src/evidence.ts` +231 lines), reuses `scanFences` cleanly in `stripSections`, handles backticked pins and paths, multi-line wrapped findings, detached candidate rows, unrelated `| Agent | Pin | Finding |` tables, ordinary `- src / test / docs: ...` bullets, deduplicated auxiliary citations, and 40+ targeted mutation tests checking specific messages and `findAgentLanguageViolations`.

### Findings — Codex (`2e7693d5358a8d04c2b0a76f20dee70f38f119f0`)

1. **`src/evidence.ts:204`** (`validSource` file:line regex):
   - **Rule**: Reviewers must be able to cite backticked file paths and multi-line ranges (`src/a.ts:10-20`, `` `src/a.ts:10` ``), while non-path tokens without a path separator or extension (`foo:1`) should not pass as file citations.
   - **Failure**: `/^([^\s:]+):[1-9]\d*$/` rejects both backticked paths (`` `src/save.ts:45` ``) and line ranges (`src/save.ts:45-52`), causing false rejections on standard code-review citations, while accepting non-path tokens such as `foo:1`.
   - **Illustrative test**: Replace `src/save.ts:45` with `` `src/save.ts:45` `` and `src/save.ts:45-52` in `test/evidence.test.ts` and assert both are satisfied; replace with `foo:1` and assert rejection.

2. **`src/evidence.ts:302`** (`checkComparison` pin matching):
   - **Rule**: Backticked 40-character commit SHAs in the `Pin` table cell (`` `1111...` ``) should match the bound candidate's `commitSha`, consistent with Markdown pin formatting across actions and reviews.
   - **Failure**: Line 302 compares `input.commitSha === pin` without stripping inline code backticks, so a valid table using `` `1111...` `` in the `Pin` column fails with `must have 12 cells and a unique bound agent with its exact implementation pin`.
   - **Illustrative test**: Wrap `sha("1")` in backticks inside the `Pin` column in `test/evidence.test.ts` and assert `evaluateEvidence` returns `satisfied`.

3. **`src/evidence.ts:226`** (`comparisonNotes` fixed line-offset field parsing):
   - **Rule**: Indented labeled fields under a note should tolerate multi-line wrapped `Finding:` text before `Repair:` and reject unexpected extra labeled lines.
   - **Failure**: Line 226 reads only `lines[index + offset + 1]` in rigid order (`Finding` at `+1`, `Repair` at `+2`). Wrapping a long `Finding:` onto a second indented line before `Repair:` causes `lines[index + 2]` not to match `Repair:`, falsely rejecting a complete critical note; extra mismatched labels at `+2` on an `observed` or `unknown` note are never inspected.
   - **Illustrative test**: Wrap `Finding:` across two indented lines before `Repair:` on the critical note in `test/evidence.test.ts` and assert `evaluateEvidence` returns `satisfied`.

4. **`src/evidence.ts:276-280` and `src/orderScaffold.ts:102-103`** (duplicate auxiliary citations when multiple approvals share a commit):
   - **Rule**: When multiple `amendment-approval` inputs share one evidence commit SHA, omitting it should report one clear error and the scaffold should not repeat the same commit line unnecessarily.
   - **Failure**: `src/evidence.ts:276-280` pushes one error per `BoundInput` entry without deduplicating `(kind, commitSha)`, emitting N duplicate errors for a single omitted approval commit SHA; `src/orderScaffold.ts:102-103` repeats the same SHA once per approver.
   - **Illustrative test**: Bind two `amendment-approval` inputs sharing `sha("5")`, omit `sha("5")`, and assert `outstanding` has length 1.

5. **`src/evidence.ts:251-254`** (`checkAssessment` early return on first invalid rating):
   - **Rule**: Validation should report all invalid ratings and missing notes on a row in one pass so a reviewer can fix them in a single reissue.
   - **Failure**: Returning immediately on the first invalid rating skips validation of the remaining criteria on that row.
   - **Illustrative test**: Set both `Correctness` and `Coverage` to `5` on one row and assert both criteria appear in `outstanding`.

6. **`test/evidence.test.ts:832-846`** (assertion specificity):
   - **Rule**: Negative tests should verify that each mutation fails for the intended rule rather than an unrelated error.
   - **Failure**: The mutation loop asserts only `expect(result.status).toBe("rejected")` without matching the diagnostic message, so a regression that rejects for the wrong reason still passes.
   - **Illustrative test**: Pair each mutation tuple in `test/evidence.test.ts:825-840` with an expected error substring/pattern.

### Findings — Antigravity (`4cfd7dcd863c72863f1d8cfcf204bb971d868e54`)

1. **`src/evidence.ts:530`** (`checkComparison` note-header regex collides with ordinary multi-segment path bullets):
   - **Rule**: Ordinary findings prose bullets starting with a nested repository path and line number (such as `- src/lib/foo.ts:12 — fails on empty input` or `- templates/product/AGENTS.protocol.md:160: ...`) must remain prose and must not be parsed as malformed evidence notes.
   - **Failure**: `/^- ([^/:\n]+?)\s*\/\s*([^/:\n]+?)\s*\/\s*([^/:\n]+?):(.*)$/` requires neither spaces around `/` nor any recognized key (agent, criterion, or kind), so any top-level bullet with two slashes before a colon (every 3-segment file path with `:line`, or `- src / test / docs: updated`) is parsed as a note and rejected with three errors (`names an unbound candidate`, `names an unknown criterion`, `has an invalid kind`).
   - **Illustrative test**: Append `- templates/product/AGENTS.protocol.md:160 — verified wording` or `- src / test / docs: all updated` to the valid report in `test/evidence.test.ts` and assert `evaluateEvidence` returns `satisfied`.

2. **`src/evidence.ts:269`** (`isRubricLikeHeader` false positive on unrelated findings tables):
   - **Rule**: An unrelated Markdown table in findings (such as `| Agent | Pin | Finding |`) must not be treated as a second rubric table.
   - **Failure**: Line 269 returns `true` whenever a table header contains both `agent` and `pin`, causing a valid comparison with a rubric table plus a `| Agent | Pin | Finding |` summary table to be rejected with `comparison must contain exactly one rubric table`.
   - **Illustrative test**: Append `| Agent | Pin | Finding |\n| --- | --- | --- |\n| claude | <pin> | Note |` to the valid report in `test/evidence.test.ts` and assert `evaluateEvidence` returns `satisfied`.

3. **`src/evidence.ts:404-418`** (detached candidate rows not rejected):
   - **Rule**: All candidate rows must be contiguous directly beneath the rubric header and separator; stray detached candidate rows elsewhere in the document must be rejected.
   - **Failure**: Because the table scanner stops at blank lines and only inspects tables that have a separator row, a valid rubric table followed after a blank line by a stray candidate pipe row `| claude | <pin> | 4 | ... |` is silently ignored and accepted.
   - **Illustrative test**: Append a blank line and a duplicate `claude` candidate pipe row below the rubric table in `test/evidence.test.ts` and assert `evaluateEvidence` rejects it as non-contiguous/detached.

4. **`src/evidence.ts:563`** (indented wrapped continuation line starting with `Word:`):
   - **Rule**: Wrapped multi-line `Finding:`/`Resolve:`/`Repair:` continuations should not fail if a wrapped line begins with a word followed by a colon (such as `Note: ...` or `Example: ...`).
   - **Failure**: `/^([A-Za-z]+):(.*)$/` matches any alphabetic word before `:` at the start of an indented line and emits `uses an unrecognized label`.
   - **Illustrative test**: Wrap a `Finding:` line so the second indented line begins with `Note: empty input` and assert either explicit handling or acceptance.

5. **Complexity and reuse**: `src/evidence.ts` adds 543 net lines (more than 2× Claude's and 3× Codex's additions) with two unused parsed fields (`ParsedEvidenceNote.lineNumber`, `ParsedComparisonRow.pin`), though its integer quarter-point parsing, `isValidFileLineSource` (supporting ranges and `#L`), exact per-mutation error-pattern assertions, and `docs/coord-driver.md` documentation are thorough.

### Side-by-Side Assessment

- **Scope, reuse, and preservation**: All three stay strictly within the 8 approved files, preserve existing `stripSections` behavior for plans via shared fence scanning, keep `R5.compare-ballot` inputs/schemas/tally/tie-breaking/approval gates unchanged, and update `test/integration.test.ts` with pre-quorum ballot privacy checks and all three rubric scenarios (`80`, `72.5–87.5`, and blocked `88.75`).
- **Key differentiators**: Claude avoids false rejections on normal Markdown inputs (backticked pins/paths, line ranges, multi-line findings, unrelated `Agent | Pin` tables, and nested-path prose bullets) while keeping `src/evidence.ts` compact and testing specific error messages; its three remaining gaps (`<path>:1`/range validation, `unknown` + `observed` conflict, and extra `Resolve:`/`Repair:` labels) are small, localized fixes in `src/evidence.ts`. Codex is even smaller but rejects common valid agent formatting (backticked pins, backticked paths, `file:start-end` ranges, wrapped multi-line findings) and emits duplicate missing-approval errors. Antigravity has strict source/arithmetic checks and thorough docs/tests, but its prose-bullet regex (`- src/dir/file.ts:12`), `Agent | Pin` table check, and missing detached-row check create false rejections and one missed edge case in a noticeably larger implementation.
