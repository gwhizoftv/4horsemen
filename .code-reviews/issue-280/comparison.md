## Comparison

Compared bound implementation pins:
- Claude: `8603708cf366e5330705859ebfa94b71da479775`
- Antigravity: `b413a49d3cf13f3429805d6e44ab11ad71f5bda6`
- Codex: `1e0d4163747e0a89ded5a7490a52f19e85b41baf`

All three implementations stay strictly within Issue 280 and touch only the four approved product files (`src/protocol.ts`, `src/evidence.ts`, `test/protocol.test.ts`, `test/evidence.test.ts`), creating no new files, adding no dependencies, reusing `repositoryPathSchema`, `expandFileMapBraces`, `extractApprovedPaths`, `matchesApprovedPath`, and existing test suites. I inspected all three bound worktrees directly and ran no additional test suites for this comparison (my own pin `b413a49d3cf13f3429805d6e44ab11ad71f5bda6` passed focused `vitest`, hook `pnpm check:fast`, and hook `pnpm test:e2e` during implementation).

### Findings

1. **Claude (`8603708cf366e5330705859ebfa94b71da479775`) — `src/evidence.ts:98` and Codex (`1e0d4163747e0a89ded5a7490a52f19e85b41baf`) — `src/evidence.ts:90`: shell variables and `$`-prefixed virtual imports leak into `approvedPaths`**
   - **File and line:** Claude `src/evidence.ts:98` (`if (segments.length >= 2) return true;`); Codex `src/evidence.ts:90` (`return body.includes("/") || ...`).
   - **Rule:** `isFileMapPath` / `extractApprovedPaths` must not misclassify backticked shell expressions (`$HOME/.config/tool.json`, `$(pwd)/scripts/setup.sh`, `scripts/$(pwd)/setup.sh`) or SvelteKit virtual import aliases (`$lib/server/db.ts`, `$app/stores`) in plan prose as approved repository paths.
   - **Concrete failure:** Both implementations accept `$` unconditionally in any multi-segment token, so backticked shell paths and SvelteKit aliases in plan prose enter `approvedPaths` as phantom scope entries (and must then be echoed verbatim in `implementation-ready` artifacts). Both Claude and Codex flagged this defect during plan review, yet neither guarded against it in `src/evidence.ts`.
   - **Smallest illustrative test:**
     ```ts
     expect(isFileMapPath("$HOME/.config/tool.json")).toBe(false);
     expect(isFileMapPath("$lib/server/db.ts")).toBe(false);
     expect(isFileMapPath("$(pwd)/scripts/setup.sh")).toBe(false);
     expect(isFileMapPath("scripts/$(pwd)/setup.sh")).toBe(false);
     expect(isFileMapPath("app/routes/$id.tsx")).toBe(true);
     expect(isFileMapPath("app/routes/($lang)._index.tsx")).toBe(true);
     ```

2. **Claude (`8603708cf366e5330705859ebfa94b71da479775`) — `src/protocol.ts:175`, `src/evidence.ts:96` and Codex (`1e0d4163747e0a89ded5a7490a52f19e85b41baf`) — `src/protocol.ts:164`: case-insensitive coordination-root check rejects distinct case-sensitive paths**
   - **File and line:** Claude `src/protocol.ts:175` and `src/evidence.ts:96`; Codex `src/protocol.ts:164` (`COORDINATION_ROOT_SEGMENTS.has((segments[0] ?? "").toLowerCase())`).
   - **Rule:** Only exact lowercase `.plans`, `.signals`, and `.code-reviews` are reserved coordination roots (matching `isCurrentIssueCoordinationPath`, `isCoordinationEvidencePath`, and baseline `amendmentPathSchema`), while `.git` remains case-insensitive.
   - **Concrete failure:** On a case-sensitive Git tree, a valid product path such as `.PLANS/readme.md` or `.Signals/state.ts` is silently dropped from plan extraction and rejected by `amendmentPathSchema`. (Both followed the selected plan's `.toLowerCase()` wording verbatim, despite Codex's own plan review identifying this regression.)
   - **Smallest illustrative test:**
     ```ts
     expect(isFileMapPath(".PLANS/readme.md")).toBe(true);
     expect(amendmentPathSchema.safeParse(".PLANS/readme.md").success).toBe(true);
     expect(isFileMapPath(".plans/issue-1/plan.md")).toBe(false);
     ```

3. **Claude (`8603708cf366e5330705859ebfa94b71da479775`) — `test/protocol.test.ts:27-64`: moved nonblank-reason assertions out of the test named for them**
   - **File and line:** Claude `test/protocol.test.ts:27-35` and `test/protocol.test.ts:58-63`.
   - **Rule:** Existing tests should keep the assertions their titles describe rather than relocating unrelated validation patches into a newly added framework-route test.
   - **Concrete failure:** Moving the `explanation` / `rationale` / `additionalPaths` patch loop (lines 58–63) into `"accepts literal framework route paths and still rejects patterns and malformed delimiters"` leaves `"accepts only bounded exact additive request paths with nonblank reasons"` (lines 27–35) no longer testing blank reasons or duplicate paths.
   - **Smallest correction:** Keep the patch loop in the original test at lines 27–35.

4. **Claude (`8603708cf366e5330705859ebfa94b71da479775`) and Codex (`1e0d4163747e0a89ded5a7490a52f19e85b41baf`) — `test/evidence.test.ts`: no literal-vs-glob regression check on `evaluateEvidence`**
   - **File and line:** Claude `test/evidence.test.ts` (no literal-matching case added); Codex `test/evidence.test.ts` (plan extraction and amendment admission tested, no `matchesApprovedPath` literal check).
   - **Rule:** Regression tests for bracketed approved paths should verify that `matchesApprovedPath` treats `[id]` literally rather than as a POSIX character class matching `"i"` or `"d"`.
   - **Concrete failure:** If a future refactor replaced `matchesApprovedPath` with a glob matcher, neither Claude's nor Codex's test additions would fail.
   - **Smallest illustrative test:** Approve `app/api/exceptions/[id]/resolve/route.ts` and assert `evaluateEvidence` accepts changed path `app/api/exceptions/[id]/resolve/route.ts` and rejects `app/api/exceptions/i/resolve/route.ts` (as in Antigravity `test/evidence.test.ts:361-395`).

5. **Antigravity (`b413a49d3cf13f3429805d6e44ab11ad71f5bda6`) — `src/protocol.ts:137-178`, `src/evidence.ts:90-104`: slightly more verbose export surface and pre-checks than Codex**
   - **File and line:** Antigravity `src/protocol.ts:137,146,167` and `src/evidence.ts:91,95`.
   - **Rule:** Prefer the minimal shared abstraction and avoid redundant checks once the shared predicate enforces them.
   - **Concrete failure:** Non-functional only (no behavioral defect): `isFileMapPath` checks `candidate.includes(" ")`, `candidate.startsWith("/")`, and `body === "" || body.startsWith("/") || body.endsWith("/") || body.includes("//")` before `segments.every(isProductPathSegment)`, which already rejects empty segments and spaces, and exports three identifiers instead of two (`isLiteralProductPath` + `BASE_PATH_SEGMENT_PATTERN` in Codex).

### Scope, Reuse, and Coverage Summary

- **Antigravity (`b413a49d3cf13f3429805d6e44ab11ad71f5bda6`)** has the strongest behavior and coverage: it satisfies all acceptance criteria, avoids both the `$HOME` / `$lib` / `$(pwd)` prose leak (Finding 1) and the case-sensitive `.PLANS` regression (Finding 2), preserves the existing test structure in `test/protocol.test.ts`, and includes the literal-vs-glob `"i"` regression test in `test/evidence.test.ts`.
- **Codex (`1e0d4163747e0a89ded5a7490a52f19e85b41baf`)** has the cleanest shared abstraction (`isLiteralProductPath` in `src/protocol.ts:162-165` reducing `isFileMapPath` to 6 lines) and compact table-driven tests, but carries Findings 1, 2, and 4.
- **Claude (`8603708cf366e5330705859ebfa94b71da479775`)** is functionally solid on the core acceptance criteria, but carries Findings 1, 2, 3, and 4.

## Verdict

Recommend **Antigravity (`b413a49d3cf13f3429805d6e44ab11ad71f5bda6`)** as the implementation baseline: it is the only pin without the `$HOME`/`$lib`/`$(pwd)` prose-extraction leak and case-sensitive coordination-root regression while including full literal-matching and amendment test coverage; optionally simplify its `isFileMapPath` helper along the lines of Codex's `isLiteralProductPath` if a revision round is requested.
