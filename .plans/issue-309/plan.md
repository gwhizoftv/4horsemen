# Issue 309 — Evidence for comparing implementations

Give the owner a side-by-side assessment of every candidate and give the reviser concrete repairs. Each reviewer still casts one private vote. Scores describe the trade-offs and never enter the tally.

## Exact File List to be changed or deleted

- `src/runLoop.ts` — Supply the approved requirements to comparison readers only.
- `src/evidence.ts` — Define the ordered criteria and table columns once. Validate new comparison submissions in the existing Markdown evidence branch.
- `src/orderScaffold.ts` — Render the comparison table, scoring and evidence instructions, and separate private ballot guidance.
- `templates/product/AGENTS.protocol.md` — Refer reviewers to the action's exact table and evidence rules. Preserve the heading, citation and finding contracts and explain when to disclose the choice.
- `docs/coord-driver.md` — Document the rubric, examples, ballot exceptions and pilot evaluation alongside implementation selection.
- `test/evidence.test.ts` — Exercise acceptance and targeted rejection through the evidence reader.
- `test/orderScaffold.test.ts` — Extend the comparison and private response cases.
- `test/integration.test.ts` — Update the existing consensus canary's comparison submissions and verify feedback through publication.

No deletions.

## Exact file list to be created

None. The existing comparison Markdown file holds the whole assessment. No new artifact, dependency, configuration, persisted score or schema version is needed.

## Reuse and Scope

### Bound evidence

Today `deriveBoundInputsBase` gives both comparison actions the implementations, and `deriveBoundInputs` can append check proposals. The approved plan from implementation is missing on a fresh comparison read. Append `selectedPlanInputs(cursors)` only for `R5.compare`, include that action in `scopeInputsFor` for approved amendments, and point readers to the JSON-encoded `paths.issueSnapshot` in `buildOrder`. Reuse `materializeBoundInputs`, the existing scope and candidate result sections, and the normal missing-input fallback. Preserve the product pins, proposal bindings, ballot inputs and hashes. If evidence remains unavailable, identify the affected criterion as unknown.

Use `InternalOrder.inputs` and the same `BoundInput` list in `ArtifactScaffoldContext`. Prefill one row per `kind === "implementation"` in bound order, including the reviewer. Match on the exact pair of agent and full lowercase product SHA, even if two agents share a commit. Keep the existing SHA citation checks and missing-pin diagnostic. Prefill separate citations for non-candidate inputs such as the plan and proposal commits and review proposals with their code. Scope documents grant no additional candidate rows.

### One readable contract

Share a readonly ordered criterion list and derived column names from the existing evidence module, already imported by the scaffold. In `markdownHeadingScaffold` retain the exact `## Comparison` or `## Findings` heading, existing actionable finding order and `PRESERVATION_NOTE`. Show the pipe table with a Markdown separator, bound identities and unfilled assessment cells. Use the following column order.

    | Agent | Pin | F35 | C20 | R15 | T15 | M10 | S5 | Earned | Unknown | Max | Critical |

Apply the same anchors to everyone. **4** means fully supported, **3** a minor gap, **2** a material bounded gap, **1** a major gap and **0** a demonstrated failure. Use literal **unknown** for unavailable evidence. Higher always means better.

| Column | Question |
| --- | --- |
| F35 · Functional correctness | Does the behavior work for realistic inputs, boundaries and failures? |
| C20 · Requirements coverage | Which issue and approved-plan requirements are delivered, partial or missing? |
| R15 · Regression risk | What concrete interaction threatens existing behavior, interfaces, environments or recovery? A well-protected change scores high. |
| T15 · Test quality | Would the tests fail on the original bug or a meaningful regression at the real boundary? |
| M10 · Simplicity and maintainability | Does the change reuse working mechanisms and avoid needless complexity, dependencies and duplication? |
| S5 · Scope discipline | Is the work focused within the approved scope, without rewarding omissions? |

Call a local comparison check from `evaluateEvidence` for `comparison-published` only. Retain `markdownSection` and reuse the fence-aware section handling in `stripSections` to read the table and notes under the required heading. Require one contiguous table with the specified header, separator and cell count. Trim padding, handle CRLF, and reject duplicate tables, stray candidate rows, missing, extra, duplicate or mismatched pairs, even if a SHA appears elsewhere in prose. Reject empty cells, placeholders, non-integer or out-of-range ratings and unrecognized tokens. Return actionable `outstanding` errors naming the row and field via `rejected` or use `satisfied` as today.

Compute integer quarter-points by summing weight times rating for known cells. Earned is that sum divided by four. Unknown is the sum of unavailable weights. Max is Earned plus Unknown. Require all three plain decimal values to match exactly, without rounding, partial parses or renormalization. Complete rows have zero unknown and Max equal to Earned. Report incomplete rows as the Earned–Max interval, with neither endpoint assumed to be the actual score.

### Evidence and judgment

Key notes directly to the agent and criterion, using `- agent/letter kind | source | explanation` and a fourth field for critical repairs. For example, `- codex/R observed | src/recovery.ts:42 | Restore must retain the prior file. A failed write deletes it.` Require a matching note for every deduction, unknown and critical flag, and at least one note per candidate. Cite decisive strengths too. Allow additional findings in prose. Validate the following shapes with nonblank parts.

- **observed** or **risk** identifies a demonstrated result or an inference. Require observed or critical evidence for a zero. Accept a file with positive line number, `requirement <specific criterion>`, `repro <specific reproduction>` or a recorded check. For `check <name> exit <code>` match the agent, pin, name and exit against `candidateResults`. Use recorded verification first and run focused checks only to investigate a finding. A green suite alone cannot establish test quality.
- **unknown** gives the missing evidence and what would resolve it. Match only an unknown cell.
- **critical** gives observed evidence, the rule and concrete impact, then a required repair. In Critical use `none` or a comma-separated set of criterion letters matching exactly those critical notes on deducted numeric cells. Reject dangling, mismatched or malformed references. Keep path and line, rule, failure, then optional test or fix in code findings.

Charge a defect once. A missing option affects coverage, a wrong result affects correctness, and a test that independently passes for both results can justify a test deduction. Reviewers assess source truth, independence and severity. The parser checks structure, bindings and arithmetic.

Keep the public report free of choices. In `renderArtifactScaffold` add instructions only for `R5.compare-ballot` to consult the reviewer's own comparison, explain departures from the highest complete score and any consequential uncertainty in `rationale`, and list applicable repairs separately in `requiredChanges`. A demonstrated blocker takes precedence over points. When all candidates are blocked, retain all blockers in the reviews and explain privately which starting point is safest to repair and why. Keep `artifactScaffoldValue`, `parseBallotResponse`, batch publication, `computeImplementationSelectionDerived`, plurality, tie resolution and revision approval unchanged. Round one still gets the published ballots and reviews as feedback with one product parent via `revisionProductInputs`.

Reuse the existing `order` and `mirror` evidence fixtures, comparison heading and minimal ballot tests, and four-agent coordinator canary. They cover submission, rendering and publication without another harness. Keep the existing tests for strict responses, roster draws and round-one feedback from earlier accepted submissions unchanged.

## Tests

1. In `test/evidence.test.ts` use `order`, `sha`, `mirror` and `evaluateEvidence` for one valid multi-candidate report and table-driven mutations. Include self, a non-scored proposal, a recorded check and both heading alternatives. Demonstrate 3/4/3/2/4/4 earning 80, the same ratings with T unknown earning 72.5 with 15 unknown and Max 87.5, and 4/4/1/4/4/4 earning 88.75 with a critical recovery failure. Also accept a variant with two agents sharing a pin. Keep every SHA in the negative fixtures where possible so today's substring check would accept them. Cover a bare pin list, omitted self, duplicate/extra/swapped identities, malformed or repeated table, invalid ratings, wrong earned/unknown/maximum, missing resolution, wrong note key, unsupported check and critical flag without evidence or repair.
2. In `test/orderScaffold.test.ts` extend the existing heading and minimal JSON tests. Assert the exact weights, pin rows, auxiliary citations, anchors, privacy, evidence and blocker instructions. Verify private exception guidance and unchanged response keys, without changing plan ballots.
3. In `test/integration.test.ts` reuse `activeAfterDrop`, `currentOrder`, `submit`, `respond` and the revision manifest assertions. Check the approved revision and amendment are available during comparison. Replace pin-only submissions with filled reports using actual product pins. Give a blocked candidate the highest complete score. Cast explained votes for the safer lower-scoring Cursor candidate with an applicable repair. After a partial response assert no comparison batch is published. After all votes assert the existing winner, published rationale and changes, intact review bytes, single product parent and onward approval checks.

Run `pnpm test:fast test/evidence.test.ts test/orderScaffold.test.ts test/agentLanguage.test.ts` and `pnpm test:e2e` for the changed boundaries. Retain configured hook and coordinator checks, including the full `pnpm check` acceptance profile. This plan submission needs only evidence validation.

## Alternatives Rejected

Prompt-only scoring lets a list of pins or incorrect arithmetic pass. A parallel JSON report would duplicate the table and risk conflicting values. Summing reviewer scores would change the voting rule and give incomplete assessments an implicit rank. Parsing free-form ballot reasoning to enforce a winner would also undermine reviewer judgment.

## Risks and Mitigations

Keep validation at new submission time. An older pending pin-only submission can receive a corrected action. Already accepted Markdown remains readable and passes through as review feedback without revalidation, migration or invented ratings. Keep agent-facing prose and diagnostics free of internal workflow identifiers. Preserve scope enforcement, mandatory verification and revision approval regardless of scores.

Document the 55/30/15 priority split and the worked 80-point example, including the 7.5-point test improvement and 8.75-point correctness improvement. Show the partial interval, the higher-scoring blocker, and a separate private rationale. For the pilot compare reviewers' per-criterion spread and unknowns on identical pins, log explained overrides from published ballots, trace defects caught in revision and confirmed follow-up defects, and measure review time from existing action records. Recompute close comparisons with small weight shifts totaling 100. Revisit weights or anchors if rankings often flip or reviewers repeatedly miss a failure mode. Keep vendor identity and historical winners out of calibration.

## Conclusion

Owners can audit every score against the submitted evidence and see why a reviewer departed from it once ballots publish. The reviser receives the same feedback channels and must still satisfy every existing approval and verification requirement.
