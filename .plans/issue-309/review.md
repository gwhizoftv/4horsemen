# Review of the issue 309 plans

Plans reviewed:

- claude: `69afaec4acf6693517f5b0541c0b1ffafce8b930`
- codex: `1c3a0f493a6f514d734af26fbcea2297037774a7`
- antigravity: `11bb818bb8a1805a729e19293567ed57364aec9f`

All three keep one markdown artifact, prefill one row per bound implementation, validate only new
submissions, and leave the ballot schema, tally and approvals alone. The findings cover where they
differ or would fail.

## Findings

### claude `69afaec4acf6693517f5b0541c0b1ffafce8b930`

**C1. The approved plan is never supplied (blocking).**
- Claim: Reuse and Scope says `src/runLoop.ts` is unchanged because it already binds what the step needs.
- Rule: a reviewer rating Requirements coverage must be able to read the issue and approved-plan
  requirements that the criterion names.
- Failure: `deriveBoundInputsBase` binds only implementations to the comparison
  (`src/runLoop.ts:719`), and `scopeInputsFor` returns nothing for it (`src/runLoop.ts:838`). A
  reviewer starting with fresh context gets no citation for the selected plan or approved
  amendments. They must either guess at 20% of the score or mark it unknown for every candidate.
- Correction: adopt codex's binding of `selectedPlanInputs` and the amendment documents for the
  comparison only, with `src/runLoop.ts` in the file map.

**C2. Ratings of 3 need no evidence (minor).**
- Claim: validation rule 7 requires evidence only for ratings 0 to 2, unknowns and critical failures.
- Rule: the issue requires evidence for decisive differences as well as material deductions.
- Failure: two candidates differ only by 4 versus 3 on correctness. That 8.75-point gap decides the
  ranking, yet the report passes with no evidence line for it. The scaffold asks for one, but the
  coordinator does not.
- Correction: require a line for every known rating below 4.

**C3. The integration fixture does not exercise a hard case (minor).**
- Claim: integration test 4 gives every candidate all 4s.
- Rule: the issue asks to demonstrate a higher-scoring candidate with a critical defect while
  preserving ballot privacy and feedback.
- Failure: a regression that let scores influence selection could pass, because every candidate ties
  at 100 and the vote alone explains the winner.
- Correction: in the same fixture, give a losing candidate the highest score and a critical failure.

### codex `1c3a0f493a6f514d734af26fbcea2297037774a7`

**X1. The note delimiter collides with shell and code text (should fix).**
- Claim: Evidence and judgment defines notes as `- agent/letter kind | source | explanation`, with a
  fourth field for critical repairs.
- Rule: a delimiter must not occur unescaped in the content it separates, or the plan must define
  how it is escaped.
- Failure: a reviewer cites `repro printf x | coord next`, or explains that `a || b` skips a check.
  Splitting on the pipe yields extra fields, so a truthful note is rejected or its text is read as
  the repair. No escaping rule or test covers this.
- Correction: use a colon after the kind and leave the rest as free text, or define escaping and test
  one shell pipeline.

**X2. Recorded-check citations are unusable without recorded results (should fix).**
- Claim: a `check <name> exit <code>` source must match `candidateResults`.
- Rule: validation must accept truthful evidence in every supported verification mode.
- Failure: `candidateResultsFor` (`src/runLoop.ts:1035`) returns entries only when results were stored
  on the accepted submission. When none were stored, the field is absent. A reviewer who ran a focused
  check and cites it in this form is rejected, although the evidence is real.
- Correction: match against recorded results only when that pin has some, or have the scaffold offer
  the check form only then and direct other runs to the repro form. Test the absent case.

**X3. Column codes are hard to read (minor).**
- Claim: the table uses F35, C20, R15, T15, M10 and S5, and notes use single letters.
- Rule: the owner should be able to inspect the trade-offs from the report itself.
- Failure: an owner opening a published comparison sees `codex/M` and a column M10 with no legend.
  The definitions are in the action and the docs, not in the submitted report.
- Correction: use short words in the headers and notes, such as Correctness 35 and Simplicity 10.

**Scope and reuse.** Seven of its eight files match the claude plan. The eighth, `src/runLoop.ts`, is
justified by the coverage criterion. It creates no files. The added inputs go through the existing
export path, which already handles `selected-plan` documents. Its integration test, where the blocked
candidate scores highest and a safer one wins, is the best of the three.

### antigravity `11bb818bb8a1805a729e19293567ed57364aec9f`

**A1. A required valid fixture is mathematically impossible (blocking).**
- Claim: Tests, valid fixtures, requires acceptance of 68 earned with 15 unknown, range 68–83.
- Rule: a fixture described as valid must satisfy the plan's own exact arithmetic rule.
- Failure: all weights are multiples of 5, so every total is a multiple of 1.25. I enumerated every
  combination of ratings and unknowns, and 68 with 15 unknown never occurs. The specified validator
  must reject the fixture, so the implementer has to weaken the arithmetic or depart from the plan.
- Correction: use 67.5 with 15 unknown, range 67.5–82.5. The issue's figure is only an illustration.

**A2. One evidence cell cannot support six ratings (blocking).**
- Claim: validation step 7 requires at least one concrete reference per candidate row, and accepts an
  issue tag such as `#<n>`.
- Rule: evidence must back each material deduction, and observed failures must be distinguishable
  from inferred risks.
- Failure: a row rated 1 on all six criteria with the Evidence cell `#309` passes. The reader cannot
  tell which deduction it supports, or whether anything was observed. The plan declines to check the
  observed or inferred label, so a zero or a critical failure can also rest on conjecture. Honest rows
  have the opposite problem: several findings in one table cell are hard to read side by side.
- Correction: key evidence lines below the table by candidate and criterion, with a structured
  observed, inferred or unknown label. That checks a field, not prose.

**A3. Table detection can reject legitimate findings (should fix).**
- Claim: step 1 treats any table that begins with `Candidate` as a rubric table and requires exactly one.
- Rule: actionable findings must be preserved, and unrelated tables must not count as the rubric.
- Failure: a reviewer adds a findings table headed Candidate, File, Rule, Failure. It counts as a
  second rubric table, so a complete and correct comparison is rejected.
- Correction: identify the rubric by its full canonical header.

**A4. The new module and its aliases exceed the need (should fix).**
- Claim: `src/comparisonRubric.ts` is justified by avoiding circular imports and duplication.
- Rule: every new file must be justified, and the smallest complete change is preferred.
- Failure: no cycle exists to avoid. `src/orderScaffold.ts:2` already imports from the evidence
  module, which does not import back. The module also adds a second fence scanner beside
  `stripSections`, an escape-aware cell splitter, and many alternate spellings for headers, scores,
  critical flags and uncertainty. The action supplies a prefilled header, so these spellings mostly
  add parser behavior and tests to maintain, and they let reports differ in form when the aim is
  side-by-side reading.
- Correction: put one validator beside the existing markdown checks, reuse `stripSections`, and accept
  one format. The `docs/repo-map.md` edit is then unnecessary.

**A5. The approved plan is never supplied (blocking).**
- Claim: `src/runLoop.ts` is reused unchanged.
- Rule and failure: the same as C1. Requirements coverage names approved-plan requirements that the
  action does not bind.
- Correction: the same as C1.

**Tests.** The rejection list is thorough, but much of it covers optional spellings that A4 would
remove. Checking rejection messages against the agent-language rules is worthwhile, and the other
plans should adopt it. Its mixed integration scenario, with a critical failure on the top scorer, is
also sound.

## Conclusion

The codex plan is the strongest base. It alone supplies the approved plan needed to judge coverage,
keys evidence to each criterion, creates no files, and tests a higher-scoring blocked candidate from
comparison through selection. It should resolve X1 and X2 before implementation; X3 is a readability
improvement.

The claude plan is close in design and has the clearer evidence syntax and headers, but C1 must be
fixed. The antigravity plan needs A1, A2 and A5 fixed and should drop the separate module.

Checks run for this review: I read the baseline code cited above, ran the repository's path extractor
on all three plans and found no unintended paths, and enumerated the attainable scores. I ran no
product test suites.
