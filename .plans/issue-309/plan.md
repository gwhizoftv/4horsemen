# Plan: weighted, evidence-based rubric for implementation comparisons (issue 309)

## Approach

Keep the comparison step, its single markdown artifact, its headings and its pin citations. Add two
things inside the existing Comparison section: one rating table and one evidence list. The
coordinator renders both as a scaffold with the bound candidates already filled in, then checks the
submitted copy mechanically. Judgment stays with reviewers; the coordinator checks completeness,
format, arithmetic and that each material rating has an evidence entry.

No cursor field, JSON schema, ballot field, step, gate or tally changes. Scores never reach the
election code.

### Artifact format

```markdown
## Comparison

| Candidate | Correctness 35 | Coverage 20 | Regression risk 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Critical failure |
|---|---|---|---|---|---|---|---|---|---|
| claude `<full pin>` | 3 | 4 | 3 | 2 | 4 | 4 | 80 | 0 | no |
| codex `<full pin>` | 3 | 4 | 3 | unknown | 2 | 4 | 67.5 | 15 | no |
| cursor `<full pin>` | 4 | 4 | 1 | 4 | 4 | 4 | 88.75 | 0 | yes |

### Evidence

- claude, Test quality, observed: `test/a.test.ts:12` passes for both the right and the wrong value.
- codex, Test quality, unknown: no recorded result at this pin; running the named suite would settle it.
- codex, Simplicity, inferred: `src/b.ts:40` duplicates the existing parser.
- cursor, Regression risk, observed: the upgrade reproduction deletes existing records.
- cursor, Critical failure, observed: existing records are lost on upgrade; preserve them before migrating.
```

A higher rating is always better, so 4 for Regression risk means no supported regression concern.
One row per candidate keeps rows short with full SHAs and allows side-by-side reading by column.

### Validation rules

Add a `checkComparison` helper beside `checkPlan` and `checkReview`, called from the existing
comparison branch of `evaluateEvidence`. The current heading and pin-citation errors stay word for
word. Then:

1. Take the text of the Comparison and Findings sections through the existing `stripSections`
   helper. Its removed bodies already omit fenced blocks, so a quoted example cannot count.
2. Require exactly one table with the canonical header. Cells are trimmed; backticks around the pin
   are optional.
3. Candidates are the bound inputs of kind implementation only. Check-proposal inputs can also be
   bound to this step; they must still be cited as today, but are not candidates. Require each
   candidate's agent and full pin exactly once. Name missing, duplicate and unbound rows.
4. A rating is exactly 0, 1, 2, 3, 4 or unknown. Critical failure is exactly yes or no.
5. Earned equals the sum of weight times rating over 4 for known ratings. Unknown equals the summed
   weight of unknown ratings. Every product is a multiple of 1.25, so numeric equality is exact and
   needs no tolerance. On mismatch, state the expected number. Skip arithmetic for a row that has an
   invalid rating, to avoid a misleading second error.
6. An evidence line is `- agent, criterion, basis: detail`, where basis is observed, inferred or
   unknown and detail is not blank. Lines starting with a dash that do not match this form remain
   ordinary findings prose. A line that does match must name a bound candidate and a table criterion
   (or Critical failure).
7. Every rating of 0, 1 or 2, every unknown and every critical failure of yes needs at least one
   evidence line. The basis must be unknown for an unknown rating, and observed or inferred for a
   known one. A rating of 0 and a critical failure need an observed line, because the issue defines
   both as demonstrated. A Critical failure line for a row marked no is an error.

All errors go through the existing rejection path, which reissues the action with the errors listed.

### Action text

In the comparison scaffold, render the header and one row per candidate with placeholder ratings,
followed by the evidence form and compact guidance:

- the question for each criterion, and the 4 to 0 anchors, applied equally to the reviewer's own work;
- missing evidence is unknown, with what would resolve it, and is neither zero nor full credit;
- show incomplete work as a range from Earned to Earned plus Unknown;
- count one defect once unless independent evidence shows a second problem;
- cite a file and line, unmet requirement, reproduction or recorded check, including for a decisive
  difference rated 3; keep observed failures separate from inferred risks;
- a critical failure outranks the total; state its impact and repair. If all candidates have one,
  identify the blockers and the repair each needs;
- do not reveal or hint at the ballot choice in the comparison.

In the comparison-ballot guidance only, ask the voter to explain in the rationale any departure from
the highest complete score, or uncertainty that affected the choice. If every candidate is blocked,
explain why the choice is the safest starting point and put its blockers in requiredChanges. State
that scores do not elect a winner. Change that step's rationale placeholder from one sentence to a
short reason so it does not contradict this; other ballots keep theirs. The coordinator does not
compare votes with scores: an override is legitimate and its explanation is a judgment.

## Exact File List to be changed or deleted

- `src/evidence.ts`: export the criteria (label, weight) and derived table header; add
  `checkComparison`; call it from the comparison branch.
- `src/orderScaffold.ts`: render the prefilled table, evidence form, anchors and ballot guidance from
  those exported criteria.
- `templates/product/AGENTS.protocol.md`: extend the comparison paragraph with the durable rules:
  one row per bound implementation, unknown handling, evidence, critical failures and vote privacy.
  Point to the action for the exact table.
- `docs/coord-driver.md`: add a "Comparing implementations" subsection under Profiles.
- `test/evidence.test.ts`: validator cases.
- `test/orderScaffold.test.ts`: scaffold and ballot guidance cases.
- `test/integration.test.ts`: make the one comparison fixture publish a valid table.

Nothing is deleted.

### Documentation content

The new subsection holds the weights with a one-line reason each, the anchors, the evidence form and
these examples:

- Complete: 3, 4, 3, 2, 4, 4 earns 80. Raising test quality from 2 to 4 adds 7.5; raising
  correctness from 3 to 4 adds 8.75.
- Incomplete: 67.5 earned with 15 unknown gives 67.5 to 82.5. The issue's illustrative 68 cannot
  occur, because totals move in steps of 1.25; the docs use an attainable number.
- Critical: 88.75 with a demonstrated data-loss failure does not outrank a sound 80.
- The Terminal lookup case from issue 299, showing correctness and test-quality evidence as separate
  findings while the option's existence still counts toward coverage.

It also says how to assess the pilot by hand from published comparisons, ballots, revisions and
existing analytics timing: the spread of ratings per candidate and criterion, votes that depart from
the voter's highest complete score and their reasons, blockers fixed in revision, confirmed
follow-up defects, and comparison-step time. Revisit weights if small changes routinely flip close
comparisons or reviewers repeatedly miss one failure mode. Never tune them toward a vendor or a
historical winner. Say plainly that the weights are priorities, not values estimated from history.

## Exact file list to be created

None. The rules belong beside the other markdown validators and the guidance beside the other
scaffolds.

## Reuse and Scope

- `src/evidence.ts`: `stripSections` for fence-aware section text, `markdownSection` for the
  unchanged heading rule, and the existing `rejected` and `satisfied` results.
- `src/orderScaffold.ts`: `markdownHeadingScaffold` and the shared ballot preamble. This file already
  imports from the evidence module, so sharing the criteria adds no dependency direction.
- `src/runLoop.ts`: unchanged. It already binds every implementation to the step, reissues rejected
  actions with corrections, and gives comparisons and ballots to the reviser.
- `src/ballotResponse.ts`, `src/ballotPublication.ts` and `src/protocol.ts`: unchanged, preserving
  private ballots, requiredChanges and one vote per reviewer.
- Tests reuse the `order`, `mirror` and `sha` helpers in the evidence suite and the existing
  comparison loop in the integration suite.

Out of scope: score aggregation or reporting in analytics (issue 307 covers election reporting and
is still open), tie resolution (issue 308), and editing the root agent instructions file, whose
clone-local protocol bits must not be disturbed. Its comparison text stays true, and the action
takes precedence on format.

## Tests

Extend the three existing suites; no new test file.

1. Evidence suite, acceptance: one document with the three candidates shown above (complete 80,
   incomplete 67.5 with 15 unknown, and critical 88.75) is satisfied. Include a bound check-proposal
   input that is cited but has no row. This guards against over-rejection; it also passes today.
2. Evidence suite, a table-driven rejection test that mutates that document once per case and asserts
   the specific error: missing candidate row with the pin still cited in prose; duplicate row;
   unbound row; rating 5; blank rating; wrong Earned; wrong Unknown; low rating without evidence;
   unknown without evidence; evidence naming an unbound agent; evidence naming an unknown criterion;
   rating 0 with only inferred evidence; critical yes without observed evidence; table present only
   inside a code fence. Each is accepted by today's validator, so each fails before the change.
3. Scaffold suite: extend the existing comparison case with two implementations and a check-proposal.
   Assert one prefilled row per implementation, none for the proposal, the anchors and the privacy
   rule. Add a comparison-ballot assertion for the override guidance and that the JSON keys are
   unchanged.
4. Integration suite: replace the single comparison fixture with a table built from the exported
   header, all ratings 4, Earned 100. This also checks that the weights total 100, and the existing
   assertions keep covering ballot privacy, feedback to the reviser and approval.

The existing omitted-pin and malformed-markdown cases must still pass unchanged. The existing
agent-language suite checks the new wording in every rendered action.

While developing: `pnpm vitest run test/evidence.test.ts test/orderScaffold.test.ts test/agentLanguage.test.ts`
and `pnpm test:e2e`. The commit hook runs `pnpm check:fast`; the coordinator owns the final
`pnpm check`.

## Alternatives Rejected

- A separate JSON score file: adds a second artifact, schema and path to bind for the reviser, and
  splits the scores from the findings that justify them.
- Guidance without validation: cannot meet the acceptance criterion on missing candidates, invalid
  ratings and arithmetic.
- The coordinator computing the totals: the owner and reviser would read a submitted document that
  lacks them. Checking the reviewer's total costs little and catches transcription errors.
- Scores in the ballot, or electing the highest total: the issue keeps one vote per reviewer and
  says totals do not elect.
- Rejecting a vote that departs from the top score: overrides are allowed, and blocking them would
  turn the rubric into the election.
- Resolving cited files at the pin: evidence may be a requirement, a reproduction or a deleted file,
  so this would reject valid citations without showing that the citation supports the claim.
- A markdown table dependency: one fixed table needs only cell splitting.
- A new module: it would have one validator and one constant, both used only by the two files above.

## Risks and Mitigations

- **Issue already comparing during an upgrade.** An old-format submission is rejected and the
  reissued action carries the new table and the specific errors. Accepted comparisons are not
  re-evaluated, so historical evidence stays readable.
- **Rejection loops over formatting.** Rows are prefilled, the scaffold and validator share one
  header, and errors name the row, criterion and expected value together in one response.
- **False precision.** The scaffold and docs call the totals a reading aid. Unknown weight stays
  visible as a range, and critical failures have their own column.
- **Validity mistaken for quality.** The validator cannot tell whether evidence is persuasive or a
  defect was counted twice. The docs say so; reviewers and the owner judge that.
- **Pipes in evidence.** Evidence uses bullets rather than table cells, so code containing pipes
  cannot break row parsing.
- **Vote leaks.** The format has no recommendation field and the action forbids revealing the
  choice. Prose is not scanned, since a reliable check is not possible.
- **Longer comparison step.** It is already among the costliest steps. The table is fixed in size,
  evidence is mandatory only for material ratings, unknowns and critical failures, and the pilot
  measures review time.

## Conclusion

Seven existing files change and none are created. Reviewers get the same six questions for every
bound implementation, the coordinator rejects incomplete or miscalculated assessments, and voting,
privacy, revision feedback and approval work as they do today.
