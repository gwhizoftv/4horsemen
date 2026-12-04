## Comparison

All three implementations admit bracketed, parenthesized and dollar-prefixed route segments through both plan extraction and amendment validation. Direct checks against the bound worktrees confirmed that all three retain `app/docs/[[...slug]]/page.tsx` and `app/routes/$id.tsx`, and drop `items[0]` and `fn(x)` from plan prose. They differ on three inputs.

1. **Claude `src/evidence.ts:98` and Codex `src/evidence.ts:90`.** A shell example in plan prose should not add a path to the approved scope. Both extractors recorded `$(pwd)/scripts/setup.sh` and `$HOME/.config/tool.json` verbatim in approvedPaths. Those entries describe different paths from the repository files the author meant. Antigravity rejects both examples while retaining `app/routes/$id.tsx`.
2. **Antigravity `src/evidence.ts:100`.** The selected grammar permits a dollar-prefixed segment in a multi-segment route, including the first segment. A repository whose routes start at its root can list `$id/route.tsx` in its plan and have that entry silently dropped. The same pin accepts that exact path as an amendment. I confirmed both results, and both other pins retain the original plan entry. A regression case should pair that route with a shell example and specify which the extractor keeps.
3. **Antigravity `src/evidence.ts:97` and `src/protocol.ts:177`.** The selected plan explicitly reserves coordination roots case-insensitively. This pin admits `.PLANS/readme.md` through both entry points. Claude and Codex reject it. Antigravity preserves the baseline behavior for a distinct Git directory with that spelling, so choosing exact-case matching would require reconciling that compatibility decision with the selected rule.

| Implementation pin | Scope, reuse and coverage |
| --- | --- |
| Codex `1e0d4163747e0a89ded5a7490a52f19e85b41baf` | Shares one whole-path predicate between both callers, including the reserved-root check. Extends existing plan, amendment and implementation fixtures. Its literal-match test exercises both a single-character glob match and a numeric directory. |
| Claude `8603708cf366e5330705859ebfa94b71da479775` | Shares the segment predicate and reserved-root set. Both callers implement the root comparison. Adds a test that passes the scope extracted from a plan into implementation validation, plus separate schema, extraction and amendment fixtures. |
| Antigravity `b413a49d3cf13f3429805d6e44ab11ad71f5bda6` | Shares the segment predicate and root set and confines the shell-text heuristic to plan extraction. Includes focused tests for shell examples, brace expansion and literal matching. Its leading-dollar filter causes finding 2. |

I recommend the Codex pin as the revision base. It implements the selected root rules in one place, covers the original failure within the four approved files and needs a focused decision on shell prose. All three candidates reuse the two existing test suites and add no dependencies or product files.

The issue journal records successful product-hook runs of check:fast and test:e2e for all three submissions. The first Codex precommit attempt was interrupted, and the retry passed on the same staged tree. For this comparison I exercised only the disputed path examples against the bound sources.
