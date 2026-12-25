# Issue 309 plan review

## Findings

### Antigravity — `11bb818bb8a1805a729e19293567ed57364aec9f`

1. **Tests, valid partial fixture (line 69).** A positive fixture must be attainable under the same scoring rule that rejects incorrect arithmetic. Every weight is divisible by five, so each known contribution is a multiple of 1.25. The proposed 68 earned with 15 unknown requires 272 quarter-points, which cannot be a sum of multiples of five. A correct validator will fail this test. Reuse the integration example with ratings 4, 4, 3, unknown, 4, 4 for 81.25 earned, 15 unknown and a maximum of 96.25. Keep 68 as a rejection case if needed.

2. **Evidence validation (lines 36–39).** Each material deduction and demonstrated blocker needs supporting evidence, and each unknown needs a way to resolve it. One reference for the whole row cannot establish those links. A row with correctness 0, test quality unknown and a critical data-loss claim can pass with “lint exit 0, needs: replay the regression test on macOS” in Evidence and “yes: upgrade loses records, preserve them” in Critical failure. The resolution addresses test quality, but a successful lint check supplies no evidence of data loss. Key short findings to the candidate and affected criterion, distinguish observations from risks and test that an unrelated reference leaves the deduction unsupported.

### Claude — `69afaec4acf6693517f5b0541c0b1ffafce8b930`

3. **Validation rules 6–7 (lines 55–62).** Required evidence must include a usable reference, uncertainty must say what would resolve it, and a critical finding must identify impact and repair. Replacing the example details with `- claude, Test quality, observed: TBD`, `- codex, Test quality, unknown: ?` and `- cursor, Critical failure, observed: yes` satisfies the stated nonblank checks. Those entries give the reviser no test location, resolution or repair. Require the corresponding source, resolution and repair fields, reject placeholders, and mutate the existing acceptance fixture to cover these omissions. Leave persuasiveness to the reviewer.

4. **Integration coverage (lines 164–166).** A test claiming to demonstrate privacy must observe the period before all responses arrive. The current canary at `test/integration.test.ts:430–450` submits all three votes before the next tick. It would still pass if the first ballot were published early and the complete batch appeared later. Process one response first and assert the evidence tip remains unchanged and no comparison batch is published. Then finish the same canary and check that the published explanation and applicable changes reach the reviser.

### Claude and Antigravity — comparison inputs

5. **Both Reuse and Scope sections leave comparison inputs unchanged.** A reviewer assessing requirements after a restart needs the exact approved plan and applicable amendments. The existing comparison order binds implementation pins and possible check proposals (`src/runLoop.ts:718–721,779–793`). It supplies amendment documents only during implementation and revision (`src/runLoop.ts:838–839`). In the existing canary, the second plan revision adds a file and an amendment authorizes a test. A reviewer resuming at comparison cannot tell from the action which draft was approved or whether the test was authorized. Supply the approved plan and scope references for comparison only, using the existing materializer. Exclude these documents from assessment rows and leave private ballot inputs unchanged.

### Codex — `1c3a0f493a6f514d734af26fbcea2297037774a7`

6. **Evidence and judgment (lines 53–57).** Field boundaries must preserve literal pipes in cited commands and distinguish a missing repair from a supplied one. In `- codex/F critical | repro producer | consumer | Recovery loses records`, the pipeline creates four apparent fields even though the reviewer supplied no repair. A correct report with the repair appended would have five. Specify how to escape a literal delimiter in the scaffold and parser, or put the repair on a separately labeled line. Cover the same reproduction with and without its repair in the existing evidence test.

7. **Bound evidence (lines 26–28) retains the missing-pin diagnostic for all inputs.** Correction messages must distinguish candidate pins from supporting documents. The current loop at `src/evidence.ts:374–375` labels every missing SHA an implementation pin. With the newly bound plan, omitting its citation would direct a reviewer to cite another implementation pin even though every candidate is already present. Adding that row would violate the exact candidate set. Keep the existing diagnostic for implementations and name the document kind and SHA for missing auxiliary citations. Test omission of a plan or proposal with all candidate rows intact.

## Conclusion

All three plans preserve the private vote, plurality and tie handling, revision feedback and approval checks. They reuse the existing evidence, scaffold and integration suites. The highest-priority corrections are the impossible positive fixture and the evidence checks that accept unsupported claims. The worked 80-point and critical 88.75-point examples are attainable.

Claude and Codex reuse the existing import from the evidence module into the scaffold. Antigravity gives its new module a coherent purpose, but the existing import already supports sharing weights without a cycle. A single prefilled header and score format would avoid the proposed alias parser and most of its formatting tests. Keep the focused mutations and one existing canary. No new test harness, ballot schema or election change is necessary.
