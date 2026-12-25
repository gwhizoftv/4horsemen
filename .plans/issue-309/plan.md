# Issue 309 — Evidence for comparing implementations

Each reviewer assesses every implementation against the same six questions. The public comparison shows the evidence and uncertainty behind the scores. Each reviewer still casts one private vote.

## Exact File List to be changed or deleted

- `src/runLoop.ts` — Add the approved plan and approved amendment documents to comparison inputs only.
- `src/evidence.ts` — Share the criteria and header, reuse fence detection, and check new comparisons, including citations and arithmetic.
- `src/orderScaffold.ts` — Prefill the comparison and explain scoring, evidence and private ballot exceptions.
- `templates/product/AGENTS.protocol.md` — Preserve the heading, citation and finding rules. Explain uncertainty, blockers and ballot privacy, referring to the action for the exact format.
- `docs/coord-driver.md` — Document the rubric, worked examples, exceptions and pilot evaluation alongside implementation selection.
- `test/evidence.test.ts` — Exercise acceptance, rejection and correction messages.
- `test/orderScaffold.test.ts` — Extend the comparison and minimal private response cases.
- `test/integration.test.ts` — Extend the existing consensus canary from comparison through publication and revision.

No deletions.

## Exact file list to be created

None. Keep one comparison Markdown artifact per reviewer and the existing ballot JSON. No new dependency, test harness, configuration or state version is needed.

## Reuse and Scope

### Bound evidence

The current comparison action lacks the approved plan after a restart. In `deriveBoundInputsBase`, retain the active implementation inputs for both comparison actions. Only for `R5.compare`, append `selectedPlanInputs(cursors)` and `amendmentScopeInputs(cursors)` directly to that list. This gives the scaffold, exporter and validator the same documents once. Leave `scopeInputsFor` for implementation and revision. Preserve the check proposals appended by `deriveBoundInputs`. The existing `buildOrder`, `materializeBoundInputs` and `MATERIALIZED_MARKDOWN_KINDS` already support these inputs, including approved requests and approval ballots.

Refer to the repository issue by number from `ArtifactScaffoldContext.issue`. Use the issue through normal repository access. An independently available snapshot is optional read-only context. Never read or render an issue-root snapshot path in the comparison action or widen grants. If a requirement cannot be established from the available issue and bound documents, mark the affected criterion unknown and say what would resolve it.

Use the same `BoundInput` values in `InternalOrder.inputs` and the scaffold. Only `kind === "implementation"` gets a row, in input order, including the reviewer. Match the exact agent and full lowercase product SHA as a pair, even when two agents share a pin. Prefill separate citations for the selected plan, approved amendment requests, approvals and check proposals. Review proposals with their code. Require each bound SHA in visible text, allowing one citation for a shared approval commit. Keep “comparison does not cite implementation pin <SHA>” for implementations only. For other kinds identify the missing document kind and SHA and request a citation outside the table.

### Table and arithmetic

Export one ordered list of short names and weights and its derived header from the evidence module, which the scaffold already imports. In `markdownHeadingScaffold`, retain the exact `## Comparison` or `## Findings` instruction, code finding order, reuse guidance and `PRESERVATION_NOTE`. Supply an unfilled Markdown table with bound identities, a separator and this sole header. Note keys and critical flags use the same criterion names without weights.

    | Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |

| Criterion | Question for each implementation |
| --- | --- |
| Correctness | Does the behavior work for realistic inputs, boundaries and failure modes? |
| Coverage | Which explicit issue and approved-plan requirements are delivered, partial or missing? |
| Regression | What concrete interaction threatens existing behavior, interfaces, environments or recovery? Higher means safer. |
| Test quality | Would the tests catch the original failure and meaningful regressions at the real boundary? |
| Simplicity | Is the change maintainable, reusing working mechanisms without unnecessary complexity, dependencies or duplication? |
| Scope | Does it stay focused within the approved work without rewarding omissions? |

Apply identical anchors. **4** means fully supported, **3** a minor gap, **2** a material bounded gap, **1** a major gap and **0** a demonstrated failure. Use literal **unknown** for unavailable evidence.

In the `comparison-published` branch of `evaluateEvidence`, check the visible document with a local comparison helper. Factor only the existing backtick and tilde fence recognition from `stripSections` into a shared line scanner, preserving its inline-backtick guard and closing rules. Leave plan section boundaries, disposition handling and file-map extraction unchanged. For comparisons mask fenced lines with blank lines. Apply `markdownSection` to visible text with its existing heading alternatives and depths. Scan visible lines across the document for the table and keyed notes so nested or sibling evidence headings never cut off feedback.

Require one contiguous rubric table, exact trimmed columns in order, Markdown separator and matching cell counts. Handle CRLF and cell padding. Reject altered headers, extra columns, a second rubric, stray candidate rows and missing, extra, duplicated or mismatched pairs even if cited elsewhere. A separate findings table with unrelated columns does not count. Reject unfilled fields and any rating outside the six literal tokens.

Sum weight times integer rating for known cells in quarter-points. Divide by four for Earned, sum unavailable weights for Unknown and add Earned and Unknown for Max. Validate all three as exact plain decimals without partial parses, rounding or renormalization. Complete rows have zero unknown weight and Max equal to Earned. For incomplete rows show Earned through Max and never rank either endpoint as the actual score.

### Evidence notes

Put keyed bullets below the table. Parse the prefix `- agent / criterion / kind:` once and keep the rest of that line as the source. Read adjacent indented, labeled lines for the explanation and any repair. Colons in paths, shell pipelines and logical OR inside a field are literal text. Only a separate repair line can supply a repair. Show this format and the literal-pipe rule in the scaffold.

    - codex / Regression / critical: repro producer | consumer
      Finding: Recovery must retain the last good record. A failed write deletes it.
      Repair: Keep the previous record until the replacement succeeds.

Require nonblank, non-placeholder fields, a note for each deduction including 3, each unknown and each blocker, and at least one note per candidate. Cite decisive strengths too. Reject unbound or mismatched keys and malformed notes. Allow additional prose. Preserve file and line, rule, failure, then optional illustrative test or fix for code findings.

- **observed** and **risk** distinguish direct evidence from inference. Both need a source and a `Finding:` line. A zero requires an observation or a critical note. Accept file and positive line number, `requirement <specific criterion>`, `repro <specific reproduction>` or a check as described below.
- **unknown** names the missing evidence in place of the source and requires a `Resolve:` line explaining how to settle it. Match only unknown cells. All six may be unknown.
- **critical** records an observed failure, with impact in `Finding:` and a required `Repair:` line. Critical in the table is `none` or a comma-separated set of names matching exactly the critical notes on deducted numeric cells. One critical note also satisfies the deduction, including a zero. Require no second deduction or duplicate finding.

Explain check citations in the scaffold. Validate against `order.candidateResults` when available. For `check <name> exit <code>` require a nonblank name and integer exit code. Cross-check only results with the same agent, pin and check name. Reject a contradictory exit. If that triple is absent, accept a well-formed local citation without attributing it to the coordinator. Reserve `recorded-check <name> exit <code>` for exact matches including exit. Cite an independent focused run as `repro <command and observed result>`, even when a recorded run of that name differs. Read existing results first, run focused checks only to investigate a finding, and never infer success from missing evidence.

Count a defect once. Missing functionality affects coverage, incorrect behavior affects correctness, and an independently demonstrated ineffective test can justify a test deduction. A green suite alone cannot establish test quality. Reviewers judge truth, independence and severity. Return specific row, criterion and expected-value corrections through `rejected` and `outstanding`, without echoing arbitrary submitted text. Keep `satisfied` and the existing reissue flow.

### Private decisions and feedback

Keep choices out of public comparisons. In `renderArtifactScaffold` add comparison-ballot guidance only for `R5.compare-ballot`. Consult the reviewer's own comparison, explain departures from the highest complete score and consequential uncertainty in `rationale`, and list applicable repairs in `requiredChanges`. A demonstrated blocker takes precedence over points. If every candidate has one, retain the blockers in the reviews and applicable changes and explain privately which starting point is safest to repair and why.

Leave ballot inputs, hashes, `artifactScaffoldValue`, `parseBallotResponse`, publication, `computeImplementationSelectionDerived`, plurality and tie resolution unchanged. Round one still receives published ballots and reviews as feedback with one product parent via `revisionProductInputs`. Reuse the evidence suite's `order`, `mirror` and `sha` fixtures, the heading and minimal ballot tests, and the four-agent canary's `currentOrder`, `submit`, `respond` and revision manifest checks.

## Tests

1. In `test/evidence.test.ts` pass a multi-candidate report through `evaluateEvidence` and mutate one property per rejection. Keep SHAs in prose when removing rows so today's substring check would accept the broken report. Include self, two agents sharing a pin, supporting documents and the three scores below. Cover missing, duplicate, extra or swapped identities, malformed or repeated tables, invalid ratings, wrong Earned, Unknown or Max, missing or mismatched notes, placeholders, unresolved uncertainty and unsupported critical flags. Omit plan, amendment and proposal citations individually with all rows intact and check the specific diagnostics. Pass every new rejection through `findAgentLanguageViolations`.
   - Accept `# Comparison` with nested notes and `## Findings` with sibling `## Evidence`. Reject fenced-only tables or notes. Keep the existing plan disposition and file-map tests passing.
   - Accept a critical pipeline reproduction containing `|` and `||` with its repair and reject the same note without that line. Exercise absent results, unrelated checks, matching and contradictory exits, unsupported recorded claims and an independent reproduction.
2. In `test/orderScaffold.test.ts` extend the comparison and private response tests. Assert readable names and weights, prefilled candidate rows, separate document citations, issue number without a snapshot path, anchors, evidence syntax, blocker and privacy instructions. Check exception guidance, unchanged JSON keys and unaffected plan ballots.
3. In `test/integration.test.ts` use `activeAfterDrop` and actual pins. Verify the approved revision and amendment exports during comparison and their absence from ballot inputs. Give Cursor the complete 80, Codex the partial 72.5–87.5 and Claude the blocked 88.75. Process one private vote and assert an unchanged evidence tip and no published comparison batch. Finish the votes for Cursor explaining the blocker and uncertainty, with an applicable repair. Check the published rationale and changes, intact comparison bytes, existing winner, single product parent and onward revision approval.

Run `pnpm test:fast test/evidence.test.ts test/orderScaffold.test.ts test/agentLanguage.test.ts` and `pnpm test:e2e` for these boundaries. Retain configured hook and coordinator checks and the full `pnpm check` acceptance profile. The plan itself requires only evidence validation.

## Alternatives Rejected

Prompt-only scoring lets a pin list or incorrect arithmetic pass. A second report or multiple header dialects would complicate validation and side-by-side reading. Aggregating scores or blocking a vote based on prose would change the election and give uncertainty an implicit rank.

## Risks and Mitigations

Validate new submissions only. A pending older report can receive a corrected action. Accepted Markdown remains readable feedback without revalidation, migration or invented scores. All scope, verification and revision approval requirements remain in force.

Document why 55 points reward delivery, 30 protect existing behavior and detect failures, and 15 reward maintainability and focus. The pilot weights express priorities. All are multiples of five, so scores advance in increments of 1.25. The issue's 68 is illustrative and unattainable. Show these examples in table order, plus a separate private explanation of the exception.

| Ratings | Earned | Unknown | Max | Interpretation |
| --- | ---: | ---: | ---: | --- |
| 3, 4, 3, 2, 4, 4 | 80 | 0 | 80 | Improving test quality to 4 adds 7.5. Fixing correctness to 4 adds 8.75. |
| 3, 4, 3, unknown, 4, 4 | 72.5 | 15 | 87.5 | The interval overlaps 80. Explain what would settle test quality. |
| 4, 4, 1, 4, 4, 4 | 88.75 | 0 | 88.75 | A demonstrated recovery failure takes precedence over the total. |

Compare reviewers' per-criterion spread and unknowns on identical pins, examine explained overrides in published ballots, trace defects caught in revision and confirmed follow-up defects, and measure review time from existing action records. Recompute close comparisons with small weight shifts totaling 100. Revisit weights or anchors for frequent reversals or repeated missed failure modes. Exclude vendor identity and historical winners from calibration.

## Conclusion

Owners can audit the evidence, uncertainty and trade-offs behind each assessment. The reviser receives the findings and published reasons through the existing feedback path. Selection still depends on one private vote per active reviewer.

## Review Dispositions

This revision builds on selected plan `1c3a0f493a6f514d734af26fbcea2297037774a7` and the published ballots at `caad8754aedd950c247408908ba2dae31f169572`. The finding numbers below refer to the cited reviews.

- **Claude** `f82379c5db31162b50335afbcadbd15c6168af2c` — X1, X2 and X3 are incorporated below. The scope and canary recommendations are retained.
- **Codex** `25b44412134fa3b4489ba8ac5542c7da36b2aebc` — Findings 6 and 7 are incorporated below. Finding 5 supports retaining approved requirements for comparison.
- **Antigravity** `a8bc543fd5d3b09b8c67fbc1bea3f54e57e33192` — Findings 1–4 about Codex are incorporated below. For 4, use the proposed kind-specific diagnostic. Dropping the plan and amendments would leave a returning reviewer unable to establish approved scope, as the amended canary demonstrates.

| Required changes | Disposition and verification |
| --- | --- |
| [ballot:claude#1] [ballot:codex#4] [ballot:antigravity#1] | Incorporated Antigravity 1 and the scope part of 4 in Bound evidence. Use the issue number, omit the runtime snapshot path and keep any existing read-only context optional. Tests 2 and 3 check the action and comparison-only exports. |
| [ballot:claude#2] [ballot:codex#1] [ballot:antigravity#4] | Incorporated Claude X1 and Codex 6 in Evidence notes. Labeled lines isolate literal pipes from the mandatory repair. Test 1 varies just that repair. |
| [ballot:claude#3] [ballot:codex#2] [ballot:antigravity#3] | Incorporated Claude X2 and Antigravity 2 in Evidence notes. Ordinary checks compare only when recorded, explicit coordinator claims require an exact match, and focused reproductions stand independently. Tests 1 and 2 cover these forms. |
| [ballot:claude#4] [ballot:codex#5] [ballot:antigravity#2] | Incorporated Antigravity 3 in Table and arithmetic. Test 1 covers nested and sibling headings and fenced examples without changing plan extraction. |
| [ballot:claude#5] [ballot:codex#3] [ballot:antigravity#6] [ballot:claude#8] | Incorporated Codex 7 and Antigravity 4 in Bound evidence and Evidence notes. Test 1 checks auxiliary omission messages and language compliance for all new errors. |
| [ballot:claude#6] [ballot:codex#6] [ballot:antigravity#5] | Incorporated Claude X3 in Table and arithmetic. Tests 1 and 2 use one descriptive header and matching note keys without aliases. |
| [ballot:claude#7] | Incorporated in Risks and Mitigations and tests 1 and 3. The partial example uses the attainable interval 72.5–87.5. |

The following dispositions cover findings on the other proposals where they apply to the selected design.

- Claude C1 and A5 and Codex 5 are incorporated through Bound evidence and test 3. Claude C3, Codex 4 and Antigravity on Claude 4 are covered by the mixed scores and partial ballot in that canary.
- Claude C2 and A2, Codex 2–3, Antigravity on Claude 3 and on Antigravity 2 are incorporated in Evidence notes and test 1. Every deduction needs a keyed source. One critical note can establish a zero and its repair.
- Claude A1, Codex 1 and Antigravity on Antigravity 1 are covered by the attainable worked examples. Antigravity on Claude 1–2 and Claude A3 are covered by the visible-document scan, exact table header and validated Max in Table and arithmetic.
- Claude A4 and Antigravity on Antigravity 3 are incorporated in the eight-file map. The existing import shares the header and weights without a new module, aliases, a repository map update or a second task summary.
