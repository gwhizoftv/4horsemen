## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `3bdacca8ead40277c2ae73482604abd0ec277af3` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |
| antigravity | `895698b8caac36066e3157dab95c17490db7b8fe` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |

- selected-plan from antigravity: `d4ed508f14758b51c8027561ce7aa5eff2c93e70`

- codex / Test quality / observed: test/agentLanguage.test.ts:256
  Finding: Each target must contain the two passages exactly once and in order. The local checkGuidance helper counts each separately and then counts the pair, so an extra standalone copy or a reversed pair fails.
- antigravity / Test quality / observed: test/agentLanguage.test.ts:274
  Finding: Each target must contain the two passages exactly once and in order. The labeled target loop checks each passage and the adjacent pair separately, so a duplicate or a misplaced passage fails with the target and assertion identified.
- codex / Correctness / observed: src/steps.ts:70
  Finding: All five build actions must cover inherited counts and justified stress runs. The shared note supplies the exact rule to all five without imposing a cap that would prevent reaching a retry boundary.
- antigravity / Correctness / observed: src/steps.ts:70
  Finding: All five build actions must cover inherited counts and justified stress runs. The same shared note supplies that wording once per action, including final-fix, without limiting boundary tests.

Both pins have byte-identical instruction documents. AGENTS.md:32 and templates/product/AGENTS.protocol.md:212 place the rule directly after the realistic integration guidance. Both remove the two obsolete root references, point to the sibling protocol and retain the shared rules and action format precedence. The only difference in steps.ts is the line break before PRESERVATION_NOTE, which leaves the generated text unchanged.

Both extend the existing language test using one fixture and the existing protocol and action renders. Codex normalizes the owner text before checking both obsolete phrases. Antigravity checks the original text for those phrases and normalizes the retained sentences. Both cover final-fix in both loops. Each pin limits product edits to the four planned files with no new dependencies, timeout changes, runtime refactors or additional fixtures.

The action lists no coordinator check results for either pin. These ratings assess the bound source and tests. No implementation tests were run during comparison.
